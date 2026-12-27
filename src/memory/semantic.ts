import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { terms } from '../context/terms';
import { SQLite } from '../index/sqlite';
import type { MemoryDoc } from './store';
import { dim, embed, revision } from './encoder';

function dot(a: Float32Array, b: Float32Array) {
  let sum = 0;
  for (let i = 0; i < dim; i++) sum += a[i] * b[i];
  return sum;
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

// Portable Node builds and read-only archives have no persistent cache.
// Key by content, never by an ID that might have been overwritten.
const recent = new Map<string, Float32Array>();
function vectors(docs: MemoryDoc[], texts: string[], home?: string): Float32Array[] {
  const digests = texts.map(text => createHash('sha256').update(revision).update(text).digest('hex'));
  const compute = (text: string, i: number) => {
    const key = digests[i];
    const cached = recent.get(key);
    if (cached) return cached;
    const vector = embed(text, 1024);
    recent.set(key, vector);
    if (recent.size > 2048) recent.delete(recent.keys().next().value!);
    return vector;
  };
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
      const digest = digests[i];
      const bytes = get.get(id, digest)?.embedding;
      if (bytes instanceof Uint8Array && bytes.length === dim * 4) {
        const vector = new Float32Array(bytes.slice().buffer);
        if (Math.abs(dot(vector, vector) - 1) < 0.001) return vector;
      }
      const vector = compute(text, i);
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

// Failure titles and tags include generated hashes that introduce false
// similarities. Their command and symptom already appear in the body.
export function embeddingText({ frontmatter: fm, body }: MemoryDoc) {
  return fm.type === 'FailureRecord' ? body.replace(/\*\*[^*\n]+:\*\* /g, '')
    : [fm.title, ...fm.tags, body].join('\n').trim();
}

export function rerank<T extends MemoryDoc>(
  query: string, docs: T[], bm25: number[], limit: number, home?: string, contextual?: Map<T, number>,
) {
  const q = embed(query, 126);
  const texts = docs.map(doc => embeddingText(doc).slice(0, 16000));
  const embeddings = vectors(docs, texts, home);
  // Discount notes similar to the whole archive. A dot product with its
  // centroid gives the mean similarity without an all-pairs comparison.
  const center = new Float32Array(dim);
  let best = 0;
  for (let i = 0; i < docs.length; i++) {
    best = Math.max(best, bm25[i]);
    for (let d = 0; d < dim; d++) center[d] += embeddings[i][d] / docs.length;
  }
  const baseline = dot(center, center);
  const words = terms(query, true);
  const normalized = query.trim().toLowerCase();
  const identifier = words.length === 1 || !/\s/.test(normalized);
  const candidates = [];
  for (let i = 0; i < docs.length; i++) {
    const doc = docs[i];
    const local = dot(q, embeddings[i]);
    const extra = contextual?.get(doc);
    const exact = doc.frontmatter.title.toLowerCase() === normalized;
    // Short queries and generated failure records have more false matches.
    const floor = identifier ? 0.45 : doc.frontmatter.type === 'FailureRecord' ? 0.35 : 0.24;
    const similarity = extra === undefined ? local : 0.75 * local + 0.25 * extra;
    if (!exact && !bm25[i] && similarity < floor && (extra ?? 0) < 0.35) continue;

    const semantic = similarity + 0.5 * (baseline - dot(center, embeddings[i])) * (extra === undefined ? 1 : 0.75);
    // A single incidental word in a question carries little evidence.
    const keyword = bm25[i] / (best || 1);
    const score = (exact ? 2 : 0) + semantic + keyword * (identifier ? 0.25 : 0.02 / Math.sqrt(words.length));
    candidates.push({ doc, score });
  }
  return candidates.sort((a, b) => b.score - a.score || b.doc.frontmatter.timestamp.localeCompare(a.doc.frontmatter.timestamp))
    .slice(0, limit);
}
