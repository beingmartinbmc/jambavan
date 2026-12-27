import * as fs from 'node:fs';
import * as path from 'node:path';
import ignore from 'ignore';
import type { JambavanConfig } from '../config/jambavan.config';

export function projectIgnore(config: JambavanConfig) {
  const rules = ignore();
  const file = path.join(config.projectRoot, '.gitignore');
  if (fs.existsSync(file)) rules.add(fs.readFileSync(file, 'utf8'));
  return rules.add(config.ignore);
}

/** Prune ignored directories before descending. Never follow links outside the checkout. */
export function projectFiles(config: JambavanConfig): string[] {
  const rules = projectIgnore(config);
  const files: string[] = [];
  const dirs = [''];
  while (dirs.length) {
    const dir = dirs.pop()!;
    for (const entry of fs.readdirSync(path.join(config.projectRoot, dir), { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const rel = path.join(dir, entry.name);
      if (rules.ignores(entry.isDirectory() ? rel + '/' : rel)) continue;
      if (entry.isDirectory()) dirs.push(rel);
      else if (entry.isFile()) files.push(path.join(config.projectRoot, rel));
    }
  }
  return files;
}
