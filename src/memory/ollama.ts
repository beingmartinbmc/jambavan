import { createHash } from 'node:crypto';
import { embeddingText } from './semantic';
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

// When the user has configured a larger local model, score the filtered
// candidates before taking the final top k. No tool call can select a URL.
export async function queryMemories<T extends MemoryDoc>(query: string, docs: T[], limit: number, home: string) {
  const model = process.env.JAMBAVAN_EMBED_MODEL?.trim();
  const local = (warning = '') => ({ results: searchMemoryDocs(query, docs, limit, home), warning });
  if (!model || !docs.length) return local();
  try {
    const signal = AbortSignal.timeout(15_000);
    const [q] = await embed(model, [query.slice(0, 4000)], signal);
    const candidates = [...docs].sort((a, b) => b.frontmatter.timestamp.localeCompare(a.frontmatter.timestamp)).slice(0, maxDocs);
    const scores = new Map<T, number>();
    for (let i = 0; i < candidates.length; i += 32) {
      const batch = candidates.slice(i, i + 32).map(doc => {
        const text = embeddingText(doc).slice(0, 4000);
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
        scores.set(doc, similarity);
      }
    }
    return {
      results: searchMemoryDocs(query, docs, limit, home, scores),
      warning: docs.length > maxDocs ? 'Ollama scored the newest 512 records. Offline hybrid search covered all filtered memories.' : '',
    };
  } catch {
    return local('Local Ollama embeddings unavailable or invalid. Using built-in semantic search.');
  }
}
