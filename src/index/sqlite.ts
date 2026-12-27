import type { DatabaseSync } from 'node:sqlite';

// Some Node releases provide SQLite without FTS5. Probe the actual build before
// opening any existing index, since its triggers may require that extension.
function sqlite() {
  let probe: DatabaseSync | undefined;
  try {
    const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
    probe = new DatabaseSync(':memory:');
    probe.exec('CREATE VIRTUAL TABLE test USING fts5(content)');
    if (typeof probe.function === 'function') return DatabaseSync;
  } catch (error) {
    if (!/node:sqlite|SQLite support|no such module: fts5/i.test(String(error))) throw error;
  } finally { probe?.close(); }
}

export const SQLite = sqlite();
