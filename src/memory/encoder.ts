import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { identifierWords } from '../context/terms';

// Node exposes this API, but TypeScript only ships its types in browser libs.
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (module: object) => { exports: {
    memory: { buffer: ArrayBuffer; grow(pages: number): number };
    project: (...args: number[]) => void;
  } };
};

// Fixed all-MiniLM-L12-v2 layout. See scripts/pack-model.js.
export const dim = 384;
const windowSize = 128;
const modelHash = '87c6fe7be1cd460788f678613b557e1333e72219f57671107b04457ee830d798';
export const revision = 'minilm-mean-v1-' + modelHash;
const assets = join(__dirname, '../../assets');
let encoder: ReturnType<typeof load> | undefined;

function load() {
  const data = readFileSync(join(assets, 'minilm.bin'));
  if (createHash('sha256').update(data).digest('hex') !== modelHash) throw new Error('Invalid MiniLM model');
  const words = data.toString('utf8', 4, 4 + data.readUInt32LE()).split('\n');
  const vocab = new Map(words.map((word, i) => [word, i]));
  const start = 4 + Math.ceil(data.readUInt32LE() / 4) * 4;
  const rowBytes = dim / 32 * 18;
  let pos = start + words.length * rowBytes;

  // One synchronous scratch arena per process. Only the multiply is in
  // WebAssembly. Round up the row count to the kernel's four-token tile.
  const module = new WebAssembly.Module(readFileSync(join(assets, 'projection.wasm')));
  const { memory, project } = new WebAssembly.Instance(module).exports;
  let cursor = memory.buffer.byteLength;
  // 12 layers of 12 projections worth of weights, their biases and scratch.
  const floatsNeeded = 12 * (12 * dim * dim + 9 * dim) + windowSize * dim * 9;
  memory.grow(Math.ceil(floatsNeeded * 4 / 65536));
  function allocate(count: number) {
    const view = new Float32Array(memory.buffer, cursor, count);
    cursor += count * 4;
    return view;
  }
  const floats = (count: number) => {
    const view = new Float32Array(data.buffer, data.byteOffset + pos, count);
    pos += count * 4;
    return view;
  };
  const positions = floats(windowSize * dim);
  const types = floats(dim);

  const bits = new Uint32Array(1);
  const scale = new Float32Array(bits.buffer);
  function unpack(offset: number, dst: Float32Array, index: number, stride: number) {
    bits[0] = data.readUInt16LE(offset) << 16;
    for (let j = 2; j < 18; j++, index += 2 * stride) {
      const pair = data[offset + j];
      dst[index] = ((pair & 15) - 8) * scale[0];
      dst[index + stride] = ((pair >> 4) - 8) * scale[0];
    }
  }

  function norm() {
    const weight = floats(dim), bias = floats(dim);
    return (x: Float32Array, n: number, residual?: Float32Array) => {
      for (let i = 0; i < n * dim; i += dim) {
        let sum = 0, squares = 0;
        for (let j = i; j < i + dim; j++) {
          if (residual) x[j] += residual[j];
          sum += x[j];
          squares += x[j] * x[j];
        }
        const mean = sum / dim;
        const inverse = 1 / Math.sqrt(Math.max(0, squares / dim - mean * mean) + 1e-12);
        for (let j = 0; j < dim; j++) x[i + j] = (x[i + j] - mean) * inverse * weight[j] + bias[j];
      }
    };
  }

  function linear(input: number, output: number) {
    const weight = allocate(input * output), bias = allocate(output);
    for (let row = 0; row < output; row++) {
      // Pack 16 adjacent outputs together for SIMD loads.
      const dst = (row & ~15) * input + (row & 15);
      for (let i = 0; i < input; i += 32) {
        unpack(pos, weight, dst + i * 16, 16);
        pos += 18;
      }
    }
    bias.set(floats(output));
    return (x: Float32Array, y: Float32Array, n: number) =>
      project(n, input, output, x.byteOffset, weight.byteOffset, bias.byteOffset, y.byteOffset);
  }

  const initial = norm();
  const layers = Array.from({ length: 12 }, () => ({
    query: linear(dim, dim), key: linear(dim, dim), value: linear(dim, dim),
    project: linear(dim, dim), attentionNorm: norm(),
    expand: linear(dim, 4 * dim), reduce: linear(4 * dim, dim), outputNorm: norm(),
  }));
  if (pos !== data.length) throw new Error('Unexpected MiniLM layout');

  const x = allocate(windowSize * dim), y = allocate(x.length);
  const q = allocate(x.length), k = allocate(x.length), v = allocate(x.length);
  const hidden = allocate(4 * x.length);

  function encode(ids: number[], sum: Float32Array) {
    const n = ids.length;
    for (let i = 0; i < n; i++) {
      const offset = start + ids[i] * rowBytes;
      for (let j = 0; j < dim; j += 32) unpack(offset + j / 32 * 18, x, i * dim + j, 1);
      for (let j = 0; j < dim; j++) x[i * dim + j] += positions[i * dim + j] + types[j];
    }
    initial(x, n);
    for (const layer of layers) {
      layer.query(x, q, n);
      layer.key(x, k, n);
      layer.value(x, v, n);
      attention(q, k, v, y, n);
      layer.project(y, q, n);
      layer.attentionNorm(q, n, x);
      layer.expand(q, hidden, n);
      // Tanh approximation of GELU.
      for (let i = 0; i < n * dim * 4; i++) {
        const a = hidden[i];
        hidden[i] = 0.5 * a * (1 + Math.tanh(0.79788456 * a * (1 + 0.044715 * a * a)));
      }
      layer.reduce(hidden, x, n);
      layer.outputNorm(x, n, q);
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < dim; j++) sum[j] += x[i * dim + j];
  }
  return { vocab, encode };
}

// Scaled dot-product attention across real tokens only, 12 heads of width 32.
function attention(q: Float32Array, k: Float32Array, v: Float32Array, y: Float32Array, n: number) {
  const scores = new Float32Array(n);
  y.fill(0, 0, n * dim);
  for (let i = 0; i < n * dim; i += 32) {
    const head = i % dim;
    let peak = -Infinity, sum = 0;
    for (let j = 0; j < n; j++) {
      const offset = j * dim + head;
      let score = 0;
      for (let d = 0; d < 32; d++) score += q[i + d] * k[offset + d];
      scores[j] = score / Math.sqrt(32);
      peak = Math.max(peak, scores[j]);
    }
    for (let j = 0; j < n; j++) sum += (scores[j] = Math.exp(scores[j] - peak));
    for (let j = 0; j < n; j++) {
      const offset = j * dim + head;
      const weight = scores[j] / sum;
      for (let d = 0; d < 32; d++) y[i + d] += weight * v[offset + d];
    }
  }
}

export function embed(text: string, limit: number) {
  const { vocab, encode } = encoder ??= load();
  const ids: number[] = [];
  const normalized = identifierWords(text).normalize('NFD').replace(/\p{M}/gu, '');
  for (const [word] of normalized.matchAll(/[\p{L}\p{N}]+|[\p{P}\p{S}]/gu)) {
    if (word.length > 100) continue;
    const before = ids.length;
    for (let i = 0; i < word.length;) {
      let end = word.length;
      let id;
      while (end > i && (id = vocab.get((i ? '##' : '') + word.slice(i, end))) === undefined) end--;
      if (id === undefined) { ids.length = before; break; }
      ids.push(id);
      i = end;
    }
    if (ids.length >= limit) break;
  }
  const vector = new Float32Array(dim);
  const count = Math.min(ids.length, limit);
  for (let i = 0; i < count; i += windowSize - 2) {
    encode([101, ...ids.slice(i, Math.min(i + windowSize - 2, count)), 102], vector);
  }
  let squared = 0;
  for (const value of vector) squared += value * value;
  const length = Math.sqrt(squared) || 1;
  for (let i = 0; i < dim; i++) vector[i] /= length;
  return vector;
}
