/**
 * Jambavan Memory Store
 *
 * Persistent agent memory as an Open Knowledge Format (OKF) bundle.
 * Each memory is a markdown file with Jambavan-written YAML frontmatter —
 * human-readable and portable; git-diffable when deliberately unignored.
 *
 * OKF spec: https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md
 *
 * Bundle layout (inside the configured archive, ~/.jambavan/memory by default):
 *   <scope>/             ← scope is a slug (project name, "general", etc.)
 *     <id>.md            ← one OKF concept document per memory
 *   index.md             ← auto-generated bundle directory
 *   log.md               ← chronological update history
 *
 * Search: BM25 and offline semantic reranking over filtered documents.
 */

import * as fs   from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { forgetVectors, rerank } from './semantic';
import { terms } from '../context/terms';
import { ensureGeneratedStateDir } from '../config/jambavan.config';

// ── OKF document shape ────────────────────────────────────────────────────────

export interface MemoryFrontmatter {
  type:        string;           // OKF required
  title:       string;
  description: string;
  tags:        string[];
  scope:       string;           // maps to bundle subdirectory
  collection:  string;           // logical room within a scope
  timestamp:   string;           // ISO 8601
  source?:     string;           // optional: which file/session this came from
  supersedes?: string;           // optional: older OKF concept ID this memory replaces
  invalidated?: boolean;         // true when superseded/obsolete
}

export interface MemoryInput {
  title:       string;
  body:        string;
  type?:       string;
  description?: string;
  tags?:       string[];
  scope?:      string;
  collection?: string;
  source?:     string;
  supersedes?: string;
  timestamp?: string;
}

export interface MemoryDoc {
  id:          string;           // derived from file path: scope/name
  frontmatter: MemoryFrontmatter;
  body:        string;
  filePath:    string;
}

// ── Serialisation ─────────────────────────────────────────────────────────────

export function serializeFrontmatter(fm: MemoryFrontmatter): string {
  const tags = fm.tags.length > 0
    ? `[${fm.tags.map(t => JSON.stringify(t)).join(', ')}]`
    : '[]';
  const lines = [
    '---',
    `type: ${fm.type}`,
    `title: ${JSON.stringify(fm.title)}`,
    `description: ${JSON.stringify(fm.description)}`,
    `tags: ${tags}`,
    `scope: ${fm.scope}`,
    `collection: ${fm.collection}`,
    `timestamp: ${fm.timestamp}`,
  ];
  if (fm.source) lines.push(`source: ${JSON.stringify(fm.source)}`);
  if (fm.supersedes) lines.push(`supersedes: ${JSON.stringify(fm.supersedes)}`);
  if (fm.invalidated) lines.push('invalidated: true');
  lines.push('---');
  return lines.join('\n');
}

export function parseFrontmatter(raw: string): { frontmatter: MemoryFrontmatter; body: string } | null {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return null;

  const yaml = match[1];
  const body = match[2].trimStart();

  // Minimal reader — only the fields we write. Values were produced by
  // JSON.stringify, so decode them the same way (handles embedded quotes,
  // backslashes, and colons) and fall back to raw text if the value is unquoted.
  const get = (key: string): string | undefined => {
    const line = yaml.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'))?.[1]?.trim();
    if (line === undefined) return undefined;
    if (line.startsWith('"')) {
      try { return JSON.parse(line) as string; } catch { /* fall through */ }
    }
    return line;
  };

  const rawTags = yaml.match(/^tags:\s*(\[.*\])$/m)?.[1] ?? '[]';
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(rawTags);
    if (Array.isArray(parsed)) tags = parsed.map(String);
  } catch { /* leave tags empty on malformed input */ }

  const type        = get('type');
  const title       = get('title') ?? '';
  const description = get('description') ?? '';
  const scope       = get('scope') ?? 'general';
  const collection  = slugify(get('collection') ?? '', collectionForType(type ?? 'Memory'));
  const timestamp   = get('timestamp') ?? new Date().toISOString();
  const source      = get('source');
  const supersedes  = get('supersedes');
  const invalidated = get('invalidated') === 'true';

  if (!type) return null;

  return {
    frontmatter: {
      type, title, description, tags, scope, collection, timestamp,
      ...(source ? { source } : {}),
      ...(supersedes ? { supersedes } : {}),
      ...(invalidated ? { invalidated } : {}),
    },
    body,
  };
}

// ── BM25 search ───────────────────────────────────────────────────────────────
// rin: in-process BM25 over loaded docs; fine for <10k memories, add SQLite FTS5 if slower.

function bm25Score(
  query: string[],
  docTokens: string[],
  avgDocLen: number,
  dfMap: Map<string, number>,
  n: number,
  k1 = 1.5,
  b  = 0.75,
): number {
  const dl = docTokens.length;
  let score = 0;
  const freq = new Map<string, number>();
  for (const t of docTokens) freq.set(t, (freq.get(t) ?? 0) + 1);

  for (const term of query) {
    const df = dfMap.get(term) ?? 0;
    if (df === 0) continue;
    const idf = Math.log((n - df + 0.5) / (df + 0.5) + 1);
    const tf  = freq.get(term) ?? 0;
    score += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * dl / avgDocLen));
  }
  return score;
}

export function collectionForType(type: string): string {
  if (type === 'Decision') return 'decisions';
  if (type === 'FailureRecord') return 'failures';
  return 'general';
}

export function searchMemoryDocs<T extends MemoryDoc>(
  query: string,
  docs: T[],
  limit = 10,
  home?: string,
  contextual?: Map<T, number>,
): Array<{ doc: T; score: number }> {
  if (docs.length === 0) return [];
  const qTerms = terms(query, true);
  if (qTerms.length === 0) return docs.slice(0, limit).map(doc => ({ doc, score: 0 }));

  return rerank(query, docs, keywordScores(qTerms, docs), limit, home, contextual);
}

export function keywordScores(qTerms: string[], docs: MemoryDoc[]): number[] {
  const corpus = docs.map(doc => {
    const { frontmatter: fm, body } = doc;
    return terms([
      ...Array(3).fill(fm.title),
      ...Array(2).fill(fm.tags.join(' ')),
      ...Array(2).fill(fm.description),
      ...Array(2).fill(fm.collection),
      fm.source ?? '',
      body,
    ].join(' '));
  });
  const n = corpus.length;
  const avgL = corpus.reduce((sum, tokens) => sum + tokens.length, 0) / n || 1;
  const df = new Map<string, number>();
  for (const tokens of corpus) {
    for (const term of new Set(tokens)) df.set(term, (df.get(term) ?? 0) + 1);
  }

  return corpus.map(tokens => bm25Score(qTerms, tokens, avgL, df, n));
}

// ── Store ─────────────────────────────────────────────────────────────────────

export class MemoryStore {
  private bundleRoot: string;
  private readonly readOnly: boolean;

  constructor(memoryDir: string, opts: { readOnly?: boolean } = {}) {
    this.bundleRoot = memoryDir;
    this.readOnly = opts.readOnly === true;
    if (!opts.readOnly && path.basename(memoryDir) === 'memory' && path.basename(path.dirname(memoryDir)) === '.jambavan') {
      ensureGeneratedStateDir(path.dirname(memoryDir));
    }
    if (!opts.readOnly) fs.mkdirSync(this.bundleRoot, { recursive: true });
  }

  // ── Write ───────────────────────────────────────────────────────────────────

  /**
   * Store a memory. Returns the OKF concept ID (scope/filename-slug).
   * Deduplicates by title within scope — overwrites an existing doc with the same title.
   * If a different title produces a colliding slug, disambiguates with a numeric suffix.
   */
  store(opts: MemoryInput): string {
    return this.storeMany([opts])[0];
  }

  /** Rebuild the derived Markdown index once per affected scope, even for a long session. */
  storeMany(inputs: MemoryInput[]): string[] {
    const scopes = new Set<string>();
    try {
      return inputs.map(input => {
        const id = this.save(input);
        scopes.add(id.split('/')[0]);
        return id;
      });
    } finally {
      for (const scope of scopes) this.rebuildScopeIndex(scope);
    }
  }

  private save(opts: MemoryInput): string {
    this.assertWritable();
    const scope = slugify(opts.scope ?? 'general');
    let slug = slugify(opts.title);
    if (slug === 'index') slug = 'index-1';
    if (opts.scope === '*') throw new Error('Choose a single scope for writes.');
    if (opts.type && /[\r\n]/.test(opts.type)) throw new Error('Memory type must be a single line.');

    const scopeDir = this.scopeDir(scope);
    fs.mkdirSync(scopeDir, { recursive: true });

    // Collision check: if file exists with a different title, disambiguate
    let filePath = path.join(scopeDir, `${slug}.md`);
    if (fs.existsSync(filePath)) {
      const existing = this.readDoc(filePath);
      if (existing && existing.frontmatter.title !== opts.title) {
        // Different title produced the same slug — add suffix
        let n = 2;
        while (true) {
          const candidate = `${slug}-${n}`;
          const candidatePath = path.join(scopeDir, `${candidate}.md`);
          if (!fs.existsSync(candidatePath)) { slug = candidate; filePath = candidatePath; break; }
          const cDoc = this.readDoc(candidatePath);
          if (cDoc && cDoc.frontmatter.title === opts.title) { slug = candidate; filePath = candidatePath; break; }
          n++;
        }
      }
    }

    const id = `${scope}/${slug}`;

    if (opts.supersedes) {
      if (!opts.supersedes.startsWith(`${scope}/`) || !validId(opts.supersedes)) {
        throw new Error('A replacement must reference a valid ID in the same scope.');
      }
      if (opts.supersedes === id) throw new Error('A memory cannot supersede itself.');
    }

    const fm: MemoryFrontmatter = {
      type:        opts.type        ?? 'Memory',
      title:       opts.title,
      description: opts.description ?? opts.title,
      tags:        opts.tags        ?? [],
      scope,
      collection:  slugify(opts.collection ?? '', collectionForType(opts.type ?? 'Memory')),
      timestamp:   opts.timestamp ?? new Date().toISOString(),
      ...(opts.source ? { source: opts.source } : {}),
      ...(opts.supersedes ? { supersedes: opts.supersedes } : {}),
    };

    writeDoc(filePath, fm, opts.body);
    if (opts.supersedes) this.invalidate(opts.supersedes);

    this.appendLog({ action: 'store', id, title: opts.title });
    return id;
  }

  /** Import an already-parsed document without losing temporal metadata. */
  importDoc(doc: MemoryDoc, targetScope = doc.frontmatter.scope): string {
    this.assertWritable();
    const scope = slugify(targetScope);
    const sourceSlug = doc.id.slice(doc.id.lastIndexOf('/') + 1);
    const slug = slugify(sourceSlug);
    if (slug === 'index') throw new Error('The index ID is reserved for the scope directory.');
    const scopeDir = this.scopeDir(scope);
    fs.mkdirSync(scopeDir, { recursive: true });

    const filePath = path.join(scopeDir, `${slug}.md`);
    if (fs.existsSync(filePath)) {
      const existing = this.readDoc(filePath);
      if (existing && existing.frontmatter.title !== doc.frontmatter.title) {
        throw new Error(`Cannot import ${scope}/${slug}: target ID belongs to a different title.`);
      }
    }

    const id = `${scope}/${slug}`;
    const frontmatter: MemoryFrontmatter = {
      ...doc.frontmatter,
      scope,
      collection: slugify(doc.frontmatter.collection, collectionForType(doc.frontmatter.type)),
    };
    writeDoc(filePath, frontmatter, doc.body.trimEnd());
    this.appendLog({ action: 'migrate', id, title: frontmatter.title });
    this.rebuildScopeIndex(scope);
    return id;
  }

  findByTitle(scope: string, title: string): MemoryDoc | undefined {
    return this.list(scope, { includeInvalidated: true }).find(doc => doc.frontmatter.title === title);
  }

  // ── Read ────────────────────────────────────────────────────────────────────

  get(id: string): MemoryDoc | null {
    if (!validId(id)) return null;
    const [scope, slug] = id.split('/');
    const filePath = path.join(this.scopeDir(scope), `${slug}.md`);
    return this.readDoc(filePath);
  }

  list(scope?: string, opts: { includeInvalidated?: boolean; collection?: string } = {}): MemoryDoc[] {
    if (scope) {
      const scopeDir = this.scopeDir(slugify(scope));
      if (!fs.existsSync(scopeDir)) return [];
      return this.docsInDir(scopeDir, opts);
    }
    // All scopes
    const docs: MemoryDoc[] = [];
    if (!fs.existsSync(this.bundleRoot)) return docs;
    for (const entry of fs.readdirSync(this.bundleRoot, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        docs.push(...this.docsInDir(path.join(this.bundleRoot, entry.name), opts));
      }
    }
    return docs;
  }

  // ── Search ──────────────────────────────────────────────────────────────────

  search(query: string, opts: { scope?: string; collection?: string; limit?: number; includeInvalidated?: boolean } = {}): Array<{ doc: MemoryDoc; score: number }> {
    const all = this.list(opts.scope, {
      includeInvalidated: opts.includeInvalidated,
      collection: opts.collection,
    });
    return searchMemoryDocs(query, all, opts.limit ?? 10, this.readOnly ? undefined : this.bundleRoot);
  }

  // ── Invalidate / delete ─────────────────────────────────────────────────────

  invalidate(id: string, reason?: string): boolean {
    this.assertWritable();
    const doc = this.get(id);
    if (!doc) return false;
    doc.frontmatter.invalidated = true;
    if (reason) doc.body = `${doc.body.trimEnd()}\n\n> Invalidated: ${reason}\n`;
    writeDoc(doc.filePath, doc.frontmatter, doc.body.trimEnd());
    this.appendLog({ action: 'invalidate', id, title: doc.frontmatter.title });
    this.rebuildScopeIndex(id.split('/')[0]);
    return true;
  }

  restore(id: string): boolean {
    this.assertWritable();
    const doc = this.get(id);
    if (!doc?.frontmatter.invalidated) return false;
    delete doc.frontmatter.invalidated;
    writeDoc(doc.filePath, doc.frontmatter, doc.body.trimEnd());
    this.appendLog({ action: 'restore', id, title: doc.frontmatter.title });
    return true;
  }

  delete(id: string): boolean {
    this.assertWritable();
    if (!validId(id)) return false;
    const [scope, slug] = id.split('/');
    const filePath = path.join(this.scopeDir(scope), `${slug}.md`);
    if (!fs.existsSync(filePath)) return false;
    const doc = this.readDoc(filePath);
    forgetVectors(this.bundleRoot, id);
    fs.rmSync(filePath);
    if (doc) {
      this.appendLog({ action: 'delete', id, title: doc.frontmatter.title });
      this.rebuildScopeIndex(id.split('/')[0]);
    }
    return true;
  }

  deleteByScope(scope: string): number {
    this.assertWritable();
    const scopeDir = this.scopeDir(slugify(scope));
    if (!fs.existsSync(scopeDir)) return 0;
    const docs = this.docsInDir(scopeDir, { includeInvalidated: true });
    forgetVectors(this.bundleRoot, slugify(scope) + '/');
    fs.rmSync(scopeDir, { recursive: true, force: true });
    this.appendLog({ action: 'delete-scope', id: scope, title: `all in ${scope}` });
    return docs.length;
  }

  // ── Status ──────────────────────────────────────────────────────────────────

  status(): { totalMemories: number; scopes: Array<{ scope: string; count: number; collections: Array<{ collection: string; count: number }> }> } {
    if (!fs.existsSync(this.bundleRoot)) return { totalMemories: 0, scopes: [] };

    const scopes: Array<{ scope: string; count: number; collections: Array<{ collection: string; count: number }> }> = [];
    let total = 0;

    for (const entry of fs.readdirSync(this.bundleRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const docs = this.docsInDir(path.join(this.bundleRoot, entry.name));
      const count = docs.length;
      const grouped = new Map<string, number>();
      for (const doc of docs) grouped.set(doc.frontmatter.collection, (grouped.get(doc.frontmatter.collection) ?? 0) + 1);
      const collections = [...grouped.entries()]
        .map(([collection, collectionCount]) => ({ collection, count: collectionCount }))
        .sort((a, b) => a.collection.localeCompare(b.collection));
      scopes.push({ scope: entry.name, count, collections });
      total += count;
    }

    return { totalMemories: total, scopes };
  }

  // ── OKF index.md + log.md ────────────────────────────────────────────────────

  private rebuildScopeIndex(scope: string): void {
    const scopeDir = this.scopeDir(scope);
    if (!fs.existsSync(scopeDir)) return;
    const docs = this.docsInDir(scopeDir, { includeInvalidated: true });
    const lines = ['# Memory Index\n'];
    for (const doc of docs) {
      const slug = path.basename(doc.filePath, '.md');
      lines.push(`* [${doc.frontmatter.title}](./${slug}.md) - ${doc.frontmatter.description}`);
    }
    const indexPath = path.join(scopeDir, 'index.md');
    const tmpPath = indexPath + `.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, lines.join('\n') + '\n', 'utf-8');
    fs.renameSync(tmpPath, indexPath);
  }

  private appendLog(entry: { action: string; id: string; title: string }): void {
    const logPath = path.join(this.bundleRoot, 'log.md');
    const today   = new Date().toISOString().slice(0, 10);
    const line    = `\n## ${today}\n* **${entry.action}**: ${entry.title} (\`${entry.id}\`)\n`;

    // Atomic append — O_APPEND guarantees no interleaving on POSIX even
    // across concurrent processes writing to the same file.
    const fd = fs.openSync(logPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND);
    try {
      fs.writeSync(fd, line, null, 'utf-8');
    } finally {
      fs.closeSync(fd);
    }
  }

  // ── Internals ────────────────────────────────────────────────────────────────

  private scopeDir(scope: string): string {
    if (!/^[a-z0-9-]+$/.test(scope)) throw new Error('Invalid memory scope.');
    const dir = path.join(this.bundleRoot, scope);
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('Refusing a symbolic link as a memory scope.');
    }
    return dir;
  }

  private readDoc(filePath: string): MemoryDoc | null {
    if (!fs.lstatSync(filePath, { throwIfNoEntry: false })?.isFile()) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = parseFrontmatter(raw);
    if (!parsed) return null;

    const rel  = path.relative(this.bundleRoot, filePath);
    const id   = rel.replace(/\.md$/, '').replace(/\\/g, '/');

    return { id, frontmatter: parsed.frontmatter, body: parsed.body, filePath };
  }

  private assertWritable(): void {
    if (this.readOnly) throw new Error('Memory store is read-only.');
  }

  private docsInDir(dir: string, opts: { includeInvalidated?: boolean; collection?: string } = {}): MemoryDoc[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter(f => f.endsWith('.md') && f !== 'index.md')
      .map(f => this.readDoc(path.join(dir, f)))
      .filter((d): d is MemoryDoc => d !== null)
      .filter(d => opts.includeInvalidated || !d.frontmatter.invalidated)
      .filter(d => !opts.collection || d.frontmatter.collection === slugify(opts.collection));
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function validId(id: string): boolean {
  return /^[a-z0-9-]+\/[a-z0-9-]+$/.test(id) && !id.endsWith('/index');
}

/** Readers in another host must never see half a frontmatter block. */
function writeDoc(file: string, fm: MemoryFrontmatter, body: string): void {
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${serializeFrontmatter(fm)}\n\n${body}\n`, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function slugify(text: string, fallback?: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || fallback || crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
}
