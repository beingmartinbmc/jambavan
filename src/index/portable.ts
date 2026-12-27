import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { terms } from '../context/terms';
import type { ParsedFile } from './ast-parser';
import { FileCache } from './file-cache';

type Entry = ParsedFile & { indexedAt: number; contentHash: string; size: number; mtimeMs: number };
export const portableDir = 'portable-v1';

// rin: without SQLite FTS5, keep the per-file cache in memory and scan it at
// query time. Use a Node build with FTS5 for large repositories.
export class PortableIndex {
  private files = new Map<string, Entry>();
  private dir: string;

  constructor(indexDir: string) {
    this.dir = path.join(indexDir, portableDir);
    fs.mkdirSync(this.dir, { recursive: true });
    if (fs.lstatSync(this.dir).isSymbolicLink()) throw new Error('Invalid portable index directory');
    for (const file of fs.readdirSync(this.dir, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith('.json')) continue;
      try {
        const entry: Entry = JSON.parse(fs.readFileSync(path.join(this.dir, file.name), 'utf8'));
        if (path.basename(this.filename(entry.filePath)) === file.name &&
            entry.symbols.every(s => typeof s.content === 'string' && s.filePath === entry.filePath) &&
            Array.isArray(entry.reExports)) this.files.set(entry.filePath, entry);
      } catch { /* Incomplete entries are rebuilt on the next scan. */ }
    }
  }

  private filename(file: string) {
    return path.join(this.dir, createHash('sha256').update(file).digest('hex') + '.json');
  }

  isStale(file: string) {
    const entry = this.files.get(file);
    if (!entry) return true;
    const stat = fs.statSync(file);
    if (entry.size === stat.size && entry.mtimeMs === Math.floor(stat.mtimeMs)) return false;
    return entry.contentHash !== FileCache.hashFile(file);
  }

  replace(parsed: ParsedFile) {
    const { filePath, symbols } = parsed;
    if (symbols.some(s => typeof s.content !== 'string')) throw new Error('Invalid symbol content');
    const stat = fs.statSync(filePath);
    const entry = { ...parsed, contentHash: FileCache.hashFile(filePath), indexedAt: Date.now(),
      size: stat.size, mtimeMs: Math.floor(stat.mtimeMs) };
    const target = this.filename(filePath);
    const temp = target + '.' + randomUUID();
    try {
      fs.writeFileSync(temp, JSON.stringify(entry), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, target);
    } finally { fs.rmSync(temp, { force: true }); }
    this.files.set(filePath, entry);
  }

  markDeleted(file: string) {
    fs.rmSync(this.filename(file), { force: true });
    this.files.delete(file);
  }

  getAll() { return [...this.files.values()]; }
  symbols(file: string) { return this.files.get(file)?.symbols ?? []; }

  stats() {
    let lastIndexed = 0;
    for (const entry of this.files.values()) lastIndexed = Math.max(lastIndexed, entry.indexedAt);
    return { totalFiles: this.files.size, lastIndexed };
  }

  search(words: string[], limit: number, nameScore: (name: string) => number) {
    const hits = [];
    for (const { symbols } of this.files.values()) {
      for (const symbol of symbols) {
        const tokens = terms(symbol.name + ' ' + symbol.content);
        const count = words.filter(word => tokens.some(t => t.startsWith(word))).length;
        if (count) hits.push({ symbol, score: nameScore(symbol.name) + count / words.length });
      }
    }
    return hits.sort((a, b) => b.score - a.score || a.symbol.content.length - b.symbol.content.length).slice(0, limit);
  }
}
