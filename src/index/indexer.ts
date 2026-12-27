/**
 * Jambavan Index — orchestrates full and incremental indexing.
 *
 * Index once. Remember forever. Update only what changed.
 *
 * Architecture:
 *   1. Scan project for source files (respecting .gitignore + jambavan ignore list)
 *   2. For each file: check hash cache → skip if unchanged
 *   3. Parse changed files with ASTParser → extract symbols (tree-sitter backed)
 *   4. Store symbols in SQLite
 *   5. Mark file as indexed in FileCache
 *
 * The watcher calls indexFile / deleteFile directly so a single-file edit
 * costs O(1) rather than re-scanning the whole project.
 */

import * as fs from 'fs';
import { identifierWords, terms as queryTerms } from '../context/terms';
import * as path from 'path';
import { projectFiles, projectIgnore } from './project-files';
import { PortableIndex, portableDir } from './portable';
import { SQLite } from './sqlite';
import type { DatabaseSync } from 'node:sqlite';
import { FileCache } from './file-cache';
import { ASTParser, type Symbol, type ParsedFile } from './ast-parser';
import { ensureGeneratedStateDir, type JambavanConfig } from '../config/jambavan.config';

export interface IndexStats {
  totalFiles: number;
  indexedFiles: number;
  skippedFiles: number;
  failedFiles: number;
  indexedSymbols: number;
  totalSymbols: number;
  durationMs: number;
}

export interface IndexFailure {
  filePath: string;
  error: string;
  failedAt: number;
}

type SymbolRow = {
  name: string; type: string; content: string; file_path: string;
  start_line: number; end_line: number; refs: string;
};

export interface SymbolSearchResult {
  symbol: Symbol;
  score: number;
}

export interface ReExportRow {
  filePath: string;
  specifier: string;
  imported: string;
  exported: string;
}

export class JambavanIndex {
  private cache: FileCache | PortableIndex;
  private parser: ASTParser;
  private db!: DatabaseSync;
  private failures = new Map<string, IndexFailure>();

  static exists(indexDir: string) {
    return fs.existsSync(path.join(indexDir, SQLite ? 'symbols.db' : portableDir));
  }

  constructor(private config: JambavanConfig) {
    ensureGeneratedStateDir(config.indexDir);
    this.parser = new ASTParser();
    if (!SQLite) {
      this.cache = new PortableIndex(config.indexDir);
      return;
    }
    this.cache = new FileCache(config.indexDir, SQLite);
    this.db = new SQLite(path.join(config.indexDir, 'symbols.db'));
    // Faster, safe-enough durability for a rebuildable index (WAL + relaxed fsync).
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL');
    this.initSymbolDB();
  }

  private transaction(write: () => void): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      write();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private initSymbolDB(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS symbols (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        file_path  TEXT NOT NULL,
        name       TEXT NOT NULL,
        words      TEXT NOT NULL DEFAULT '',
        type       TEXT NOT NULL,
        start_line INTEGER,
        end_line   INTEGER,
        content    TEXT NOT NULL,
        refs       TEXT NOT NULL DEFAULT '[]'
      );
      CREATE INDEX IF NOT EXISTS idx_symbols_name      ON symbols(name);
      CREATE INDEX IF NOT EXISTS idx_symbols_file_path ON symbols(file_path);

      CREATE TABLE IF NOT EXISTS reexports (
        file_path TEXT NOT NULL,
        specifier TEXT NOT NULL,
        imported  TEXT NOT NULL,
        exported  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reexports_file_path ON reexports(file_path);
    `);
    this.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(symbols)').all().map(row => row.name);
      if (!columns.includes('refs')) this.db.exec(`ALTER TABLE symbols ADD COLUMN refs TEXT NOT NULL DEFAULT '[]'`);
      // Upgrade warm caches without reparsing every source file.
      if (!columns.includes('words')) {
        this.db.exec(`ALTER TABLE symbols ADD COLUMN words TEXT NOT NULL DEFAULT '';
          DROP TRIGGER IF EXISTS symbols_ai;
          DROP TRIGGER IF EXISTS symbols_ad;
          DROP TRIGGER IF EXISTS symbols_au;
          DROP TABLE IF EXISTS symbols_fts;`);
        this.db.function('identifier_words', value => identifierWords(String(value)));
        this.db.exec('UPDATE symbols SET words = identifier_words(name)');
      }
      this.initFts();
    });
  }

  /**
   * FTS5 external-content index over symbols(name, words, content), kept in sync via
   * triggers so every existing write path (storeSymbols, indexFile, deleteFile)
   * needs zero changes. search() catches any FTS5 query failure and falls back
   * to the LIKE path, so a tokenizer edge case here degrades, not breaks.
   */
  private initFts(): void {
    // Detect "did this table already exist" via sqlite_master rather than
    // COUNT(*) on symbols_fts after creation: for an external-content FTS5
    // table (content='symbols'), COUNT(*) with no MATCH clause can be
    // satisfied by the query planner straight from the content table's
    // rowids, silently returning a non-zero count even when the FTS
    // inverted index itself is still empty — making a "ftsCount === 0"
    // backfill gate unreliable.
    const ftsTableExisted = !!this.db
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'symbols_fts'`)
      .get();

    const statements = [
      `CREATE VIRTUAL TABLE IF NOT EXISTS symbols_fts USING fts5(name, words, content, content='symbols', content_rowid='id')`,
      `CREATE TRIGGER IF NOT EXISTS symbols_ai AFTER INSERT ON symbols BEGIN
         INSERT INTO symbols_fts(rowid, name, words, content) VALUES (new.id, new.name, new.words, new.content);
       END`,
      `CREATE TRIGGER IF NOT EXISTS symbols_ad AFTER DELETE ON symbols BEGIN
         INSERT INTO symbols_fts(symbols_fts, rowid, name, words, content) VALUES('delete', old.id, old.name, old.words, old.content);
       END`,
      `CREATE TRIGGER IF NOT EXISTS symbols_au AFTER UPDATE ON symbols BEGIN
         INSERT INTO symbols_fts(symbols_fts, rowid, name, words, content) VALUES('delete', old.id, old.name, old.words, old.content);
         INSERT INTO symbols_fts(rowid, name, words, content) VALUES (new.id, new.name, new.words, new.content);
       END`,
    ];
    for (const sql of statements) this.db.prepare(sql).run();

    // First-run migration: back-fill symbols_fts for a DB that predates FTS5
    // (triggers only fire on writes after creation, not on pre-existing rows).
    // Uses FTS5's own 'rebuild' command rather than a manual INSERT...SELECT,
    // which is the documented, safe way to (re)populate an external-content
    // FTS5 table's inverted index from its content table — cheap no-op when
    // there are zero rows.
    if (!ftsTableExisted) {
      this.db.prepare(`INSERT INTO symbols_fts(symbols_fts) VALUES('rebuild')`).run();
    }
  }

  /** Escape a raw term into an FTS5 double-quoted prefix token: `"term"*`. */
  private static ftsToken(term: string): string {
    return `"${term.replace(/"/g, '""')}"*`;
  }

  // ── Full / incremental scan ─────────────────────────────────────────────────

  /**
   * Run incremental index across the whole project.
   * First run: indexes everything.
   * Subsequent runs: only processes changed / new files; removes deleted ones.
   */
  async index(): Promise<IndexStats> {
    const start = Date.now();
    const files = projectFiles(this.config).filter(file => ASTParser.canParse(file));
    const stale: string[] = [];
    let indexedSymbols = 0;
    let indexedFiles = 0;
    let staleCheckFailures = 0;

    for (const filePath of files) {
      try {
        if (this.cache.isStale(filePath)) stale.push(filePath);
        else this.failures.delete(filePath);
      } catch (err) {
        staleCheckFailures++;
        this.recordFailure(filePath, err);
      }
    }

    for (const filePath of stale) {
      indexedSymbols += this.indexFile(filePath);
      if (!this.failures.has(filePath)) indexedFiles++;
    }

    // Purge deleted files
    const currentFiles = new Set(files);
    for (const cached of this.cache.getAll()) {
      if (!currentFiles.has(cached.filePath)) {
        this.deleteFile(cached.filePath);
      }
    }
    for (const failedPath of this.failures.keys()) {
      if (!currentFiles.has(failedPath)) this.failures.delete(failedPath);
    }

    return {
      totalFiles:   files.length,
      indexedFiles,
      skippedFiles: files.length - stale.length - staleCheckFailures,
      failedFiles:  this.failures.size,
      indexedSymbols,
      totalSymbols: this.stats().symbols,
      durationMs:   Date.now() - start,
    };
  }

  // ── Per-file operations (used by FileWatcher) ───────────────────────────────

  /**
   * (Re-)index a single file. Skips if the file hash hasn't changed.
   * Returns the number of symbols extracted (0 for unchanged or unparseable files).
   */
  indexFile(filePath: string, force = false): number {
    try {
      if (!force && !this.cache.isStale(filePath)) {
        this.failures.delete(filePath);
        return 0;
      }
      if (!fs.existsSync(filePath)) return 0;
      if (!ASTParser.canParse(filePath)) {
        if (this.cache instanceof FileCache) this.cache.markIndexed(filePath, 0);
        this.failures.delete(filePath);
        return 0;
      }

      const parsed = this.parser.parseFile(filePath);
      if (this.cache instanceof PortableIndex) this.cache.replace(parsed);
      else {
        this.replaceFile(parsed);
        this.cache.markIndexed(filePath, parsed.symbols.length);
      }
      this.failures.delete(filePath);
      return parsed.symbols.length;
    } catch (err) {
      // Keep the last valid rows and cache hash. Explicit indexing will retry
      // because a failed file is never marked as indexed.
      this.recordFailure(filePath, err);
      return 0;
    }
  }

  /**
   * Remove all symbols, re-exports, and cache entry for a deleted file.
   */
  deleteFile(filePath: string): void {
    if (this.cache instanceof FileCache) {
      this.db.prepare('DELETE FROM symbols WHERE file_path = ?').run(filePath);
      this.db.prepare('DELETE FROM reexports WHERE file_path = ?').run(filePath);
    }
    this.cache.markDeleted(filePath);
    this.failures.delete(filePath);
  }

  // ── Search ──────────────────────────────────────────────────────────────────

  private static nameScore(name: string, exactQuery: string, terms: string[]): number {
    if (name.toLowerCase() === exactQuery) return 100;
    const words = identifierWords(name).split(' ');
    const matches = terms.filter(term => words.some(word => word.startsWith(term)));
    return matches.length / terms.length * 50;
  }

  private static toResult(row: SymbolRow, nameScore: number): SymbolSearchResult {
    return {
      symbol: {
        name:       row.name,
        type:       row.type as Symbol['type'],
        startLine:  row.start_line,
        endLine:    row.end_line,
        content:    row.content,
        filePath:   row.file_path,
        references: JSON.parse(row.refs ?? '[]'),
      },
      score: nameScore + 1,
    };
  }

  /**
   * Search symbols by name or content.
   * Scores exact name match highest, prefix match second, substring last.
   * Ranks via FTS5 bm25() first (fast, relevance-aware); falls back to a plain
   * LIKE scan for queries FTS5 can't tokenize well (e.g. pure-punctuation terms)
   * or on any other FTS5 error, so a tokenizer edge case degrades, not breaks.
   */
  search(query: string, limit = 20): SymbolSearchResult[] {
    const exactQuery = query.trim().toLowerCase();
    const terms = /^[\p{L}_$][\p{L}\p{M}\p{N}_$]*$/u.test(query.trim())
      ? [exactQuery] : queryTerms(query, true);
    if (terms.length === 0) return [];
    if (this.cache instanceof PortableIndex) {
      return this.cache.search(terms, limit, name => JambavanIndex.nameScore(name, exactQuery, terms));
    }

    try {
      const exact = this.searchFts(terms, limit, exactQuery, 'AND');
      if (!/\s/.test(exactQuery) || terms.length === 1 || exact.length >= limit) return exact;

      const seen = new Set(exact.map(r => `${r.symbol.filePath}:${r.symbol.startLine}:${r.symbol.name}`));
      const fallback = this.searchFts(terms, limit, exactQuery, 'OR')
        .filter(r => !seen.has(`${r.symbol.filePath}:${r.symbol.startLine}:${r.symbol.name}`));
      return [...exact, ...fallback].slice(0, limit);
    } catch {
      return this.searchLike(terms, limit, exactQuery);
    }
  }

  private searchFts(terms: string[], limit: number, exactQuery: string, operator: 'AND' | 'OR'): SymbolSearchResult[] {
    const matchQuery = terms.map(t => JambavanIndex.ftsToken(t)).join(` ${operator} `);
    // Over-fetch from FTS5's bm25 order, then re-rank by exact/prefix name
    // match (matching the old LIKE path's priority) while keeping bm25 order
    // as the stable secondary sort among equal name scores.
    const overFetch = Math.min(Math.max(limit * 5, 50), 500);
    const rows = this.db.prepare(`
      SELECT symbols.*
      FROM symbols_fts
      JOIN symbols ON symbols.id = symbols_fts.rowid
      WHERE symbols_fts MATCH ?
      ORDER BY bm25(symbols_fts, 10, 5, 1)
      LIMIT ?
    `).all(matchQuery, overFetch) as SymbolRow[];

    return rows
      .map(row => ({ row, nameScore: JambavanIndex.nameScore(row.name, exactQuery, terms) }))
      .sort((a, b) => b.nameScore - a.nameScore)
      .slice(0, limit)
      .map(({ row, nameScore }) => JambavanIndex.toResult(row, nameScore));
  }

  private searchLike(terms: string[], limit: number, exactQuery: string): SymbolSearchResult[] {
    const rows = this.db.prepare(`
      SELECT *,
        (CASE WHEN LOWER(name) = ?        THEN 100
              WHEN LOWER(name) LIKE ?     THEN 50
              ELSE 0 END) AS name_score
      FROM symbols
      WHERE ${terms.map(() => '(LOWER(name) LIKE ? OR words LIKE ? OR LOWER(content) LIKE ?)').join(' OR ')}
      ORDER BY name_score DESC, LENGTH(content) ASC
      LIMIT ?
    `).all(
      exactQuery,
      `%${terms[0]}%`,
      ...terms.flatMap(t => [`%${t}%`, `%${t}%`, `%${t}%`]),
      limit,
    ) as (SymbolRow & { name_score: number })[];

    return rows.map(row => JambavanIndex.toResult(row, row.name_score));
  }

  /** All re-export directives across the project (for cross-file graph resolution). */
  getAllReExports(limit = 20000): ReExportRow[] {
    if (this.cache instanceof PortableIndex) {
      return this.cache.getAll().flatMap(f => f.reExports.map(e => ({ ...e, filePath: f.filePath }))).slice(0, limit);
    }
    return (this.db.prepare('SELECT * FROM reexports LIMIT ?').all(limit) as {
      file_path: string; specifier: string; imported: string; exported: string;
    }[]).map(row => ({
      filePath:  row.file_path,
      specifier: row.specifier,
      imported:  row.imported,
      exported:  row.exported,
    }));
  }

  /** All indexed symbols */
  getAllSymbols(limit = 5000): Symbol[] {
    if (this.cache instanceof PortableIndex) {
      return this.cache.getAll().sort((a, b) => a.filePath.localeCompare(b.filePath)).flatMap(f => f.symbols).slice(0, limit);
    }
    return (this.db.prepare('SELECT * FROM symbols ORDER BY file_path, start_line LIMIT ?').all(limit) as any[])
      .map(row => ({
        name:       row.name       as string,
        type:       row.type       as Symbol['type'],
        startLine:  row.start_line as number,
        endLine:    row.end_line   as number,
        content:    row.content    as string,
        filePath:   row.file_path  as string,
        references: JSON.parse((row.refs as string | undefined) ?? '[]'),
      }));
  }

  /** All symbols in a file */
  getFileSymbols(filePath: string): Symbol[] {
    if (this.cache instanceof PortableIndex) return this.cache.symbols(filePath);
    return (this.db.prepare('SELECT * FROM symbols WHERE file_path = ?').all(filePath) as any[])
      .map(row => ({
        name:       row.name      as string,
        type:       row.type      as Symbol['type'],
        startLine:  row.start_line as number,
        endLine:    row.end_line   as number,
        content:    row.content   as string,
        filePath:   row.file_path  as string,
        references: JSON.parse((row.refs as string | undefined) ?? '[]'),
      }));
  }

  stats(): { files: ReturnType<FileCache['stats']>; symbols: number; failures: IndexFailure[] } {
    if (this.cache instanceof PortableIndex) {
      const symbols = this.cache.getAll().reduce((n, file) => n + file.symbols.length, 0);
      return { files: this.cache.stats(), symbols, failures: [...this.failures.values()] };
    }
    const row = this.db
      .prepare('SELECT COUNT(*) as count FROM symbols')
      .get() as { count: number };
    return { files: this.cache.stats(), symbols: row.count, failures: [...this.failures.values()] };
  }

  // ── Internals ───────────────────────────────────────────────────────────────

  private replaceFile(parsed: ParsedFile): void {
    const insert = this.db.prepare(`
      INSERT INTO symbols (file_path, name, words, type, start_line, end_line, content, refs)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertReExport = this.db.prepare(`
      INSERT INTO reexports (file_path, specifier, imported, exported)
      VALUES (?, ?, ?, ?)
    `);
    this.transaction(() => {
      this.db.prepare('DELETE FROM symbols WHERE file_path = ?').run(parsed.filePath);
      this.db.prepare('DELETE FROM reexports WHERE file_path = ?').run(parsed.filePath);
      for (const s of parsed.symbols) {
        insert.run(s.filePath, s.name, identifierWords(s.name), s.type, s.startLine, s.endLine, s.content, JSON.stringify(s.references ?? []));
      }
      for (const e of parsed.reExports) {
        insertReExport.run(parsed.filePath, e.specifier, e.imported, e.exported);
      }
    });
  }

  private recordFailure(filePath: string, err: unknown): void {
    this.failures.set(filePath, {
      filePath,
      error: err instanceof Error ? err.message : String(err),
      failedAt: Date.now(),
    });
  }

  /**
   * Whether a path should be indexed — same gate the full scan uses, so the
   * watcher can't sneak in files the full index deliberately excludes.
   * Rejects unsupported extensions, paths outside the root, and anything
   * matched by .gitignore or config.ignore.
   */
  shouldIndex(filePath: string): boolean {
    if (!ASTParser.canParse(filePath)) return false;
    const rel = path.relative(this.config.projectRoot, filePath);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    return !rel.split(path.sep).some(part => part.startsWith('.')) && !projectIgnore(this.config).ignores(rel);
  }

  close(): void {
    if (this.cache instanceof PortableIndex) return;
    this.cache.close();
    this.db.close();
  }
}
