import { createHash } from 'node:crypto';
import { searchMemoryDocs, type MemoryDoc } from './store';

// Process-local only. A changed document or model gets a different cache key.
const cache = new Map<string, number[]>();
const maxDocs = 512;

async function embed(model: string, input: string[], signal: AbortSignal): Promise<number[][]> {
  const response = await fetch('http://127.0.0.1:11434/api/embed', {
    method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error',
    body: JSON.stringify({ model, input }), signal,
  });
  if (!response.ok) throw new Error('Embedding service unavailable');
  const { embeddings } = await response.json() as { embeddings: number[][] };
  if (!Array.isArray(embeddings) || embeddings.length !== input.length) throw new Error('Missing vectors');
  return embeddings.map(v => {
    if (!Array.isArray(v) || !v.length || !v.every(Number.isFinite)) throw new Error('Invalid vector');
    const norm = Math.sqrt(v.reduce((sum, x) => sum + x * x, 0));
    if (!Number.isFinite(norm) || !norm) throw new Error('Invalid norm');
    return v.map(x => x / norm);
  });
}

/** Fuse ranks, since BM25 scores and embedding similarities are on different scales. */
export async function hybridSearch<T extends MemoryDoc>(query: string, docs: T[], limit: number) {
  const lexical = searchMemoryDocs(query, docs, Math.max(limit, maxDocs));
  const fallback = (warning: string) => ({ results: lexical.slice(0, limit), warning });
  const model = process.env.JAMBAVAN_EMBED_MODEL?.trim();
  if (!model) return fallback('Set JAMBAVAN_EMBED_MODEL to enable local semantic search. Using keyword matches.');
  if (!docs.length) return fallback('');
  try {
    const signal = AbortSignal.timeout(15_000);
    const [q] = await embed(model, [query.slice(0, 4000)], signal);
    const candidates = [...docs].sort((a, b) => b.frontmatter.timestamp.localeCompare(a.frontmatter.timestamp)).slice(0, maxDocs);
    const semantic: Array<{ doc: T; similarity: number }> = [];
    for (let i = 0; i < candidates.length; i += 32) {
      const batch = candidates.slice(i, i + 32).map(doc => {
        const text = [doc.frontmatter.title, ...doc.frontmatter.tags, doc.body].join('\n').slice(0, 4000);
        const key = createHash('sha256').update(model + '\0' + text).digest('hex');
        return { doc, text, key, vector: cache.get(key) };
      });
      const missing = batch.filter(item => !item.vector);
      if (missing.length) {
        const vectors = await embed(model, missing.map(item => item.text), signal);
        missing.forEach((item, j) => { item.vector = vectors[j]; });
      }
      for (const { vector, doc, key } of batch) {
        if (!vector || vector.length !== q.length) throw new Error('Mismatched dimensions');
        cache.set(key, vector);
        if (cache.size > 1024) cache.delete(cache.keys().next().value!);
        const similarity = vector.reduce((sum, x, j) => sum + x * q[j], 0);
        if (similarity > 0) semantic.push({ doc, similarity });
      }
    }
    const ranks = new Map<T, number>();
    for (const ranking of [lexical, semantic.sort((a, b) => b.similarity - a.similarity)]) {
      ranking.forEach(({ doc }, rank) => ranks.set(doc, (ranks.get(doc) ?? 0) + 1 / (61 + rank)));
    }
    const results = [...ranks].map(([doc, score]) => ({ doc, score }))
      .sort((a, b) => b.score - a.score).slice(0, limit);
    return { results, warning: docs.length > maxDocs ? `Semantic ranking used the newest ${maxDocs} matches. Keyword search covered all filtered memories.` : '' };
  } catch {
    return fallback('Local embeddings unavailable or invalid. Using keyword matches.');
  }
}
