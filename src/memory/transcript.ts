import { createHash } from 'node:crypto';
import type { JambavanConfig } from '../config/jambavan.config';
import { redactForSharing } from '../tools/jambavan';
import { MemoryStore, slugify, type MemoryInput } from './store';

export const maxTranscriptBytes = 8 * 1024 * 1024;
export const transcriptFormats = ['codex', 'claude', 'cursor'];

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

/** Keep conversation text only. Tool payloads, internal reasoning and host metadata can contain secrets. */
function turn(row: Record<string, unknown>, format: string) {
  const msg = object(format === 'codex' ? row.payload : row.message);
  if (format === 'codex' && (row.type !== 'response_item' || msg.type !== 'message')) return;
  const role = format === 'cursor' ? row.role : msg.role;
  if (role !== 'user' && role !== 'assistant') return;
  const content = msg.content;
  let body = typeof content === 'string' ? content : Array.isArray(content)
    ? content.map(object).filter(block => ['text', 'input_text', 'output_text'].includes(String(block.type))
        && typeof block.text === 'string').map(block => block.text).join('\n') : '';
  if (role === 'user' && format === 'cursor') body = body.match(/<user_query>([\s\S]*?)<\/user_query>/)?.[1] ?? body;
  body = body.trim();
  if (!body || /^# AGENTS\.md|^<(?:app-context|environment_context|skills_instructions|INSTRUCTIONS|system|recommended_plugins)/.test(body)) return;
  return { role, body };
}

/** Parse the whole input before any writes. Replay never resurrects an invalidated turn. */
export function importTranscript(config: JambavanConfig, text: string, format: string, source: string,
                                 scope: string, apply: boolean): string {
  if (!transcriptFormats.includes(format)) throw new Error('Unknown transcript format. Use codex, claude or cursor.');
  if (!/^[\w.-]{1,100}$/.test(source)) throw new Error('Use a short source label (letters, digits, dots, hyphens or underscores).');
  if (Buffer.byteLength(text) > maxTranscriptBytes) throw new Error('Transcript exceeds 8 MiB. Split it into labeled parts.');

  const store = new MemoryStore(config.memoryDir, { readOnly: true });
  const pending: MemoryInput[] = [];
  let skipped = 0;
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    let row;
    try { row = object(JSON.parse(line)); } catch { throw new Error(`Invalid JSONL at line ${i + 1}.`); }
    const message = turn(row, format);
    if (!message) continue;
    const body = redactForSharing(message.body, config);
    const key = createHash('sha256').update(source + '\0' + body).digest('hex').slice(0, 20);
    const title = `${format} ${message.role} L${i + 1} ${key}`;
    const existing = store.get(`${slugify(scope)}/${slugify(title)}`);
    if (existing) {
      if (existing.frontmatter.title !== title) throw new Error(`Conflicting memory ID at line ${i + 1}.`);
      skipped++;
      continue;
    }
    const time = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
    pending.push({
      title, body, scope, source, type: 'SessionTurn', collection: 'sessions',
      tags: [format, message.role], timestamp: Number.isFinite(time) ? new Date(time).toISOString() : undefined,
    });
  }
  if (!apply) return `Preview: ${pending.length} new turns, ${skipped} already stored. Set apply=true to save.`;
  if (pending.length) new MemoryStore(config.memoryDir).storeMany(pending);
  return `Stored ${pending.length} turns, skipped ${skipped} repeats. Source: ${source}.`;
}
