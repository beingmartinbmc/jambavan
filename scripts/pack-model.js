// Build-time only. The npm tarball includes the verified model and needs no download.
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const source = 'https://huggingface.co/minishlab/potion-base-8M/resolve/bf8b056651a2c21b8d2565580b8569da283cab23/';
const target = path.join(__dirname, '../assets/potion.bin');
const expected = '5a8322c11e79ff5597d3876d73e0baf4fcc657c553b6e2fd6c0dbc461146477b';
const digest = data => createHash('sha256').update(data).digest('hex');

async function read(name, hash) {
  let data;
  if (process.argv[2]) data = fs.readFileSync(path.join(process.argv[2], name));
  else {
    const response = await fetch(source + name, { signal: AbortSignal.timeout(120000) });
    if (!response.ok) throw new Error(name + ' download failed with ' + response.status);
    data = Buffer.from(await response.arrayBuffer());
  }
  assert.equal(digest(data), hash, name);
  return data;
}

async function main() {
  if (!process.argv[2] && fs.existsSync(target) && digest(fs.readFileSync(target)) === expected) return;
  const weights = await read('model.safetensors', 'f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2');
  const tokenizer = await read('tokenizer.json', 'e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50');
  const vocab = Object.entries(JSON.parse(tokenizer).model.vocab).sort((a, b) => a[1] - b[1]);
  const names = Buffer.from(vocab.map(([word]) => word).join('\n'));
  const start = 8 + Number(weights.readBigUInt64LE());
  const data = Buffer.alloc(4 + names.length + vocab.length * 260);
  data.writeUInt32LE(names.length);
  names.copy(data, 4);
  // Per-token scales preserve learned frequency weights.
  for (const [, id] of vocab) {
    const offset = 4 + names.length + id * 260;
    const row = Array.from({ length: 256 }, (_, i) => weights.readFloatLE(start + (id * 256 + i) * 4));
    const scale = Math.max(...row.map(Math.abs)) / 127 || 1;
    data.writeFloatLE(scale, offset);
    row.forEach((value, i) => data.writeInt8(Math.round(value / scale), offset + 4 + i));
  }
  assert.equal(digest(data), expected, 'packed model');
  const tmp = target + '.' + randomUUID();
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx' });
    fs.renameSync(tmp, target);
  } finally { fs.rmSync(tmp, { force: true }); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
