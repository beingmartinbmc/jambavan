// One labeled note per question. Every adapter sees the same texts and queries.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const cases = require('./cases.json');
const queries = cases.flatMap(([, literal, paraphrase]) => [literal, paraphrase]);

async function run(name, dir) {
  if (['jambavan', 'bm25', 'ollama'].includes(name)) {
    const { searchMemoryDocs, keywordScores } = require('../../dist/memory/store');
    const docs = cases.map(([body], i) => ({
      id: String(i), body, frontmatter: { title: '', tags: [], collection: '', description: '', timestamp: '' },
    }));
    const { terms } = require('../../dist/context/terms');
    if (name === 'bm25') return queries.map(q => keywordScores(terms(q, true), docs)
      .map((score, i) => ({ score, i })).filter(hit => hit.score > 0)
      .sort((a, b) => b.score - a.score).slice(0, 3).map(hit => hit.i));
    if (name === 'ollama') {
      const { queryMemories } = require('../../dist/memory/ollama');
      assert.ok(process.env.JAMBAVAN_EMBED_MODEL, 'Set JAMBAVAN_EMBED_MODEL for this run');
      const rankings = [];
      for (const q of queries) {
        const { results, warning } = await queryMemories(q, docs, 3, dir);
        assert.equal(warning, '', 'Ollama failed, refusing to score offline results');
        rankings.push(results.map(hit => Number(hit.doc.id)));
      }
      return rankings;
    }
    return queries.map(q => searchMemoryDocs(q, docs, 3, dir).map(hit => Number(hit.doc.id)));
  }
  if (name === 'funes') {
    const file = path.join(dir, 'input.funes.jsonl');
    const env = { PATH: process.env.PATH, HOME: dir, HF_HOME: process.env.HF_HOME || path.join(os.homedir(), '.cache/huggingface') };
    const funes = (...args) => execFileSync('funes', args, { env, cwd: dir, encoding: 'utf8', timeout: 300000 });
    fs.writeFileSync(file, cases.map(([text], i) => JSON.stringify({
      format: 1, session_id: 'bench' + i, seq: 0, ts: '2026-01-01T00:00:00Z', harness: 'bench',
      turn_uuid: 'turn', role: 'user', blocks: [{ block_type: 'text', text }],
    })).join('\n'));
    funes('index', '--yes', file);
    return queries.map(q => {
      const output = funes('recall', '--memory', 'local', '-k', '3', q);
      return [...output.matchAll(/→ get bench(\d+) --from/g)].map(m => Number(m[1]));
    });
  }
  assert.ok(['mem0', 'mempalace'].includes(name));
  const python = process.env[name.toUpperCase() + '_PYTHON'] || 'python3';
  execFileSync(python, [path.join(__dirname, 'compare.py'), name, dir], { cwd: dir, stdio: 'inherit', timeout: 300000 });
  return JSON.parse(fs.readFileSync(path.join(dir, 'rankings.json'), 'utf8'));
}

async function main() {
  const targets = process.argv.slice(2);
  for (const name of targets.length ? targets : ['bm25', 'jambavan']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jambavan-retrieval-'));
    try {
      const rankings = await run(name, dir);
      assert.equal(rankings.length, queries.length);
      const ranks = rankings.map((ids, i) => {
        assert.ok(ids.length <= 3 && ids.every(id => cases[id]) && new Set(ids).size === ids.length);
        return ids.indexOf(Math.floor(i / 2)) + 1;
      });
      assert.ok(rankings.some(ids => ids.length), 'no rankings returned for ' + name);
      const hits = ranks.filter(Boolean);
      const first = ranks.filter(r => r === 1).length;
      const mrr = hits.reduce((sum, rank) => sum + 1 / rank, 0) / ranks.length;
      const paraphrases = ranks.filter((r, i) => i % 2 && r === 1).length;
      console.log(name, { first, top3: hits.length, queries: ranks.length, paraphrases, mrr3: mrr.toFixed(3) });
      if (process.env.VERBOSE) console.log(JSON.stringify(rankings));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
