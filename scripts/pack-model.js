// Build-time only. The npm tarball includes the verified model and needs no download.
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const source = 'https://huggingface.co/sentence-transformers/all-MiniLM-L12-v2/resolve/a50ef00143b4d5391434df20ae11632588ac25be/';
const target = path.join(__dirname, '../assets/minilm.bin');
const expected = '87c6fe7be1cd460788f678613b557e1333e72219f57671107b04457ee830d798';
const digest = data => createHash('sha256').update(data).digest('hex');

async function read(name, hash) {
  let data;
  if (process.argv[2]) data = fs.readFileSync(path.join(process.argv[2], name));
  else {
    const response = await fetch(source + name, { signal: AbortSignal.timeout(300000) });
    if (!response.ok) throw new Error(name + ' download failed with ' + response.status);
    data = Buffer.from(await response.arrayBuffer());
  }
  assert.equal(digest(data), hash, name);
  return data;
}

async function main() {
  if (!process.argv[2] && fs.existsSync(target) && digest(fs.readFileSync(target)) === expected) return;
  const weights = await read('model.safetensors', 'd2d541e5f101695ae495eacd867a8d025ecfe8f9674fb23aa6cf93cdb60a5542');
  const tokenizer = await read('tokenizer.json', 'be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037');
  const vocab = Object.entries(JSON.parse(tokenizer).model.vocab).sort((a, b) => a[1] - b[1]);
  const names = Buffer.from(vocab.map(([word]) => word).join('\n'));
  const start = 8 + Number(weights.readBigUInt64LE());
  const tensors = JSON.parse(weights.toString('utf8', 8, start));
  const header = Buffer.alloc(4 + Math.ceil(names.length / 4) * 4);
  header.writeUInt32LE(names.length);
  names.copy(header, 4);
  const chunks = [header];

  // Signed int4 in groups of 32 with one bfloat16 scale per group.
  // Clip outliers to preserve resolution for more common small weights.
  const bits = Buffer.alloc(4);
  function add(key, quantize = false, count) {
    const { dtype, data_offsets: [begin, end] } = tensors[key];
    assert.equal(dtype, 'F32');
    const bytes = weights.subarray(start + begin, start + (count ? begin + count * 4 : end));
    if (!quantize) return chunks.push(bytes);
    const packed = Buffer.alloc(bytes.length / 128 * 18);
    let offset = 0;
    for (let i = 0; i < bytes.length; i += 128) {
      let peak = 0;
      for (let j = i; j < i + 128; j += 4) peak = Math.max(peak, Math.abs(bytes.readFloatLE(j)));
      const scale = peak * 0.85 / 7 || 1;
      bits.writeFloatLE(scale);
      packed.writeUInt16LE((bits.readUInt32LE() + 0x8000) >>> 16, offset);
      offset += 2;
      const code = j => Math.max(0, Math.min(15, Math.round(bytes.readFloatLE(j) / scale) + 8));
      for (let j = i; j < i + 128; j += 8) packed[offset++] = code(j) | (code(j + 4) << 4);
    }
    chunks.push(packed);
  }

  add('embeddings.word_embeddings.weight', true);
  add('embeddings.position_embeddings.weight', false, 128 * 384);
  add('embeddings.token_type_embeddings.weight', false, 384);
  add('embeddings.LayerNorm.weight');
  add('embeddings.LayerNorm.bias');
  for (let i = 0; i < 12; i++) {
    for (const name of ['attention.self.query', 'attention.self.key', 'attention.self.value',
      'attention.output.dense', 'attention.output.LayerNorm', 'intermediate.dense', 'output.dense', 'output.LayerNorm']) {
      const key = 'encoder.layer.' + i + '.' + name;
      add(key + '.weight', !name.endsWith('LayerNorm'));
      add(key + '.bias');
    }
  }
  const data = Buffer.concat(chunks);
  assert.equal(digest(data), expected, 'packed model');
  const tmp = target + '.' + randomUUID();
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx' });
    fs.renameSync(tmp, target);
  } finally { fs.rmSync(tmp, { force: true }); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
