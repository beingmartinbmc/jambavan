import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { identifierWords, terms } from '../context/terms';
import { SQLite } from '../index/sqlite';
import type { MemoryDoc } from './store';

const dim = 256;
const revision = 'potion-8m-int8-v1';
let vocabulary: Map<string, Float32Array> | undefined;

// See assets/MODEL.md and scripts/pack-model.js for the pinned weights and layout.
function model() {
  if (vocabulary) return vocabulary;
  const data = readFileSync(join(__dirname, '../../assets/potion.bin'));
  const start = 4 + data.readUInt32LE();
  const words = data.toString('utf8', 4, start).split('\n');
  if (start + words.length * (4 + dim) !== data.length) throw new Error('Invalid embedding model');
  const vectors = new Map<string, Float32Array>();
  for (let i = 0; i < words.length; i++) {
    const offset = start + i * (4 + dim);
    const scale = data.readFloatLE(offset);
    const row = new Float32Array(dim);
    for (let d = 0; d < dim; d++) row[d] = scale * data.readInt8(offset + 4 + d);
    vectors.set(words[i], row);
  }
  return vocabulary = vectors;
}

// Greedy WordPiece on normalized identifier words. Drop unknown words instead
// of giving unrelated identifiers a shared [UNK] vector.
function pieces(text: string, limit: number): Float32Array[] {
  const vocab = model();
  const rows: Float32Array[] = [];
  const normalized = identifierWords(text).normalize('NFD').replace(/\p{M}/gu, '');
  for (const [word] of normalized.matchAll(/[\p{L}\p{N}]+/gu)) {
    if (word.length > 100) continue;
    const before = rows.length;
    for (let i = 0; i < word.length;) {
      let end = word.length;
      let row;
      while (end > i && !(row = vocab.get((i ? '##' : '') + word.slice(i, end)))) end--;
      if (!row) { rows.length = before; break; }
      rows.push(row);
      if (rows.length === limit) return rows;
      i = end;
    }
  }
  return rows;
}

function dot(a: Float32Array, b: Float32Array) {
  let sum = 0;
  for (let i = 0; i < dim; i++) sum += a[i] * b[i];
  return sum;
}

function pooled(rows: Float32Array[]) {
  const vector = new Float32Array(dim);
  for (const row of rows) for (let i = 0; i < dim; i++) vector[i] += row[i];
  const norm = Math.sqrt(dot(vector, vector)) || 1;
  for (let i = 0; i < dim; i++) vector[i] /= norm;
  return vector;
}

function cacheFile(home: string) {
  const file = join(home, '.vectors.db');
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (entry && !entry.isFile()) throw new Error('Invalid vector cache');
  return file;
}

export function forgetVectors(home: string, key: string) {
  if (!SQLite) return;
  const file = cacheFile(home);
  if (!lstatSync(file, { throwIfNoEntry: false })) return;
  const db = new SQLite(file);
  try {
    db.exec('PRAGMA busy_timeout=5000');
    if (key.endsWith('/')) db.prepare('DELETE FROM vectors WHERE id LIKE ?').run(key + '%');
    else db.prepare('DELETE FROM vectors WHERE id=?').run(key);
  } finally { db.close(); }
}

function vectors(docs: MemoryDoc[], texts: string[], home?: string): Float32Array[] {
  const compute = (text: string) => pooled(pieces(text, 1024));
  if (!SQLite || !home) return texts.map(compute);
  let db;
  try {
    db = new SQLite(cacheFile(home));
    db.exec('CREATE TABLE IF NOT EXISTS vectors (id TEXT PRIMARY KEY, digest TEXT NOT NULL, embedding BLOB NOT NULL)');
    const get = db.prepare('SELECT embedding FROM vectors WHERE id=? AND digest=?');
    const put = db.prepare('INSERT OR REPLACE INTO vectors VALUES (?, ?, ?)');
    const pending: [string, string, Uint8Array][] = [];
    const result = texts.map((text, i) => {
      const id = docs[i].id;
      const digest = createHash('sha256').update(revision).update(text).digest('hex');
      const bytes = get.get(id, digest)?.embedding;
      if (bytes instanceof Uint8Array && bytes.length === dim * 4) {
        const vector = new Float32Array(bytes.slice().buffer);
        if (Math.abs(dot(vector, vector) - 1) < 0.001) return vector;
      }
      const vector = compute(text);
      pending.push([id, digest, new Uint8Array(vector.buffer)]);
      return vector;
    });
    if (pending.length) {
      db.exec('BEGIN IMMEDIATE');
      for (const row of pending) put.run(...row);
      db.exec('COMMIT');
    }
    return result;
  } catch {
    // The Markdown archive remains authoritative on locked or read-only disks.
    return texts.map(compute);
  } finally { db?.close(); }
}

// Late interaction rewards coverage of individual concepts even when a long
// document's average vector dilutes a short relevant phrase.
function alignment(query: Float32Array[], text: string) {
  const tokens = [...new Set(pieces(text, 256))].map(row => pooled([row]));
  let score = 0;
  for (const q of query) {
    let best = 0;
    for (const token of tokens) best = Math.max(best, dot(q, token));
    score += best;
  }
  return score / (query.length || 1);
}

// Failure titles and tags include generated hashes that introduce false
// similarities. Their command and symptom already appear in the body.
export function embeddingText({ frontmatter: fm, body }: MemoryDoc) {
  return fm.type === 'FailureRecord' ? body.replace(/\*\*[^*\n]+:\*\* /g, '')
    : [fm.title, ...fm.tags, body].join('\n').trim();
}

export function rerank<T extends MemoryDoc>(
  query: string, docs: T[], bm25: number[], limit: number, home?: string, contextual?: Map<T, number>,
) {
  const tokens = pieces(terms(query, true).join(' '), 32);
  const q = pooled(pieces(query, 128));
  const texts = docs.map(doc => embeddingText(doc).slice(0, 16000));
  const embeddings = vectors(docs, texts, home);
  const candidates = docs.map((doc, i) => {
    const local = dot(q, embeddings[i]);
    const extra = contextual?.get(doc);
    const cosine = extra === undefined ? local : 0.85 * extra + 0.15 * local;
    return { doc, i, lexical: bm25[i], cosine };
  });
  const size = Math.max(32, limit * 2);
  const lexical = candidates.filter(c => c.lexical > 0).sort((a, b) => b.lexical - a.lexical).slice(0, size);
  const semantic = candidates.filter(c => c.cosine >= (c.doc.frontmatter.type === 'FailureRecord' ? 0.35 : 0.21)).sort((a, b) => b.cosine - a.cosine).slice(0, size);
  const normalized = tokens.map(row => pooled([row]));
  const best = lexical[0]?.lexical || 1;
  return [...new Set([...lexical, ...semantic])].map(({ doc, i, lexical, cosine }) => {
    const exact = doc.frontmatter.title.toLowerCase() === query.trim().toLowerCase();
    // A single incidental word should carry less weight in a long question.
    const keyword = lexical / (best * Math.sqrt(tokens.length || 1));
    const score = (exact ? 1 : 0) + 0.2 * keyword + 0.65 * cosine + 0.15 * alignment(normalized, texts[i]);
    return { doc, score };
  }).sort((a, b) => b.score - a.score || b.doc.frontmatter.timestamp.localeCompare(a.doc.frontmatter.timestamp))
    .slice(0, limit);
}
