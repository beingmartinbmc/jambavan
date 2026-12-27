# Offline search model

`minilm.bin` is a modified, quantized copy of
[Sentence Transformers all-MiniLM-L12-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L12-v2/tree/a50ef00143b4d5391434df20ae11632588ac25be).
The model and tokenizer are distributed under the [Apache License 2.0](./LICENSE-MiniLM.txt).
The original model uses Microsoft MiniLM with 12 layers, 384 hidden dimensions and 12 attention heads.

Jambavan packs the vocabulary, token embeddings and encoder weights at build time. Groups of 32 weights share one bfloat16 scale. Each signed weight takes four bits. The packer clips extreme values to retain precision around zero. It retains float32 normalization parameters, biases, one token type and the first 128 position embeddings. It omits the pooler. The runtime uses a tanh approximation of GELU and normalizes the sum of contextual token vectors.

## Reproduce the package assets

Run `npm run model` to fetch and verify the two pinned files, or download
`model.safetensors` and `tokenizer.json` from the linked revision into the same directory and run
`node scripts/pack-model.js /path/to/directory`. The script checks the SHA-256 of both downloads and the packed artifact. The CLI never fetches weights at query time.

The 972-byte `projection.wasm` contains only the SIMD matrix multiplication loop. It needs no imports. Its source is [projection.c](https://github.com/beingmartinbmc/jambavan/blob/main/scripts/projection.c). To reproduce it with Zig 0.14.1, run the following from the checkout.

```sh
zig cc -target wasm32-freestanding -O3 -msimd128 -ffp-contract=off -nostdlib \
  -Wl,--no-entry -Wl,--strip-all scripts/projection.c -o assets/projection.wasm
```

The expected kernel SHA-256 is `ca7c7ae69a58875d93f518a75f546bfc7653eb15f689b8a0313b712728c3cfed`. Neither Zig nor a native ML runtime is required to install or use Jambavan.
