# Local retrieval check

[The corpus](./cases.json) has 24 synthetic English engineering notes. Each row contains the note text, a keyword query and a paraphrase with one expected answer. Every engine sees the same notes without answer-bearing metadata. The 48 questions cover payments, sessions, storage, delivery, releases, testing and localization.

## Results on macOS arm64

| Configuration | First of 48 | In top 3 | First on 24 paraphrases | MRR@3 |
| --- | ---: | ---: | ---: | ---: |
| Jambavan BM25 alone | 24 | 26 | 0 | 0.521 |
| Jambavan 3 built-in | 32 | 40 | 8 | 0.740 |
| Jambavan 3 + Ollama MiniLM | 40 | 46 | 16 | 0.896 |
| MemPalace 3.3.3 | 36 | 47 | 12 | 0.858 |
| Mem0 2.2.1 + Ollama MiniLM | 42 | 47 | 18 | 0.924 |
| Funes 1.15.0 | 44 | 48 | 20 | 0.955 |

MRR@3 averages the reciprocal rank of the expected note. A miss in the first three contributes zero. All configurations ranked the keyword questions first. The difference came from paraphrases. For example, the offline model missed the link between a forgotten credential and a password reset. A larger embedding model helped.

We used this set to compare models during development, so it is not a held-out evaluation. Short English notes, one expected answer per query, and a tiny corpus limit what can be inferred. The check measures ranking only. It excludes extraction, ingestion quality, long conversations, latency, negative queries and cost. Models and supported features differ across tools.

## Reproduce

From the project root, run `npm ci` and `npm run bench:retrieval`. The default run compares the keyword baseline and the exact offline ranking code used by Jambavan. Use `VERBOSE=1` to print ranked zero-based row IDs.

For the other configurations, use the tools below in separate environments. The runner creates and removes temporary indexes. Model caches managed by third-party tools can persist. Use a temporary `HF_HOME` for Funes if you want to isolate its downloads.

- **Jambavan** uses blank titles and tags so it cannot exploit metadata. The default model is [Potion Base 8M](../../assets/MODEL.md). The Ollama run requires `all-minilm` on the local server and fails if the service falls back. We used Ollama 0.20.2, MiniLM model ID `1b226e2802db`. A separate run with `snowflake-arctic-embed:110m` scored 38 first and 46 in the top three.
- **MemPalace** uses the Python package with its default Chroma MiniLM model, one drawer per note, and `search_memories`. This skips automatic closet extraction.
- **Mem0** uses `mem0ai==2.2.1`, `ollama==0.6.5`, local Qdrant, MiniLM at 384 dimensions, `infer=False`, and `top_k=3`. The optional fastembed and spaCy extensions were absent. No hosted model or generated facts were used.
- **Funes** uses one [JSONL](https://github.com/huggingface/funes/blob/main/docs/funes-jsonl.md) session per note and `funes recall --memory local -k 3`, with the default BGE Small English v1.5 embedder and GTE ModernBERT reranker. This requires the Funes CLI on `PATH`.

```sh
export MEMPALACE_PYTHON=/path/to/mempalace/bin/python
export MEM0_PYTHON=/path/to/mem0/bin/python
export JAMBAVAN_EMBED_MODEL=all-minilm
npm run bench:retrieval -- bm25 jambavan ollama mempalace mem0 funes
```

Any subset of the six names can be supplied. The Python adapters are benchmark-only and are excluded from the npm package.
