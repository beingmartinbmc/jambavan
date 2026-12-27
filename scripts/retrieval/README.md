# Local retrieval checks

Each engine receives the same short English texts and questions. Each question has one expected note. **First** counts rank-one hits, **Top 3** counts hits at ranks one through three, and **MRR@3** averages the reciprocal rank with zero for misses. These checks measure ranking. They do not measure fact extraction, long conversations, privacy or application-level answer quality.

## Independent check on programming questions

We selected the model and ranking parameters before running this check. We used the first 100 queries in the [CQAdupStack Programmers test data](https://huggingface.co/datasets/mteb/cqadupstack-programmers/tree/339629ee116f204b54b1cfd50b9084199a6d415c) with a single positive label and a distinct target title. The search corpus is those 100 question titles. This is a small title-only sample, not a full MTEB run. We did not check for training-data overlap in the pretrained models.

| Engine | First / 100 | Top 3 | MRR@3 |
| --- | ---: | ---: | ---: |
| Jambavan BM25 | 45 | 59 | 0.512 |
| Previous built-in (Potion) | 59 | 70 | 0.637 |
| **Jambavan built-in** | **67** | **86** | **0.750** |
| Jambavan + Ollama | 68 | 87 | 0.762 |
| MemPalace | 60 | 83 | 0.702 |
| Mem0 | 68 | 83 | 0.748 |
| Funes | 57 | 73 | 0.635 |

Mem0 ranked one more answer first than the built-in model. Jambavan found three more in the top three. Differences this small are weak evidence for a general ranking.

## Development checks

The [original](./cases.json) and [additional](./extra.json) sets each contain 24 synthetic engineering notes. Each row holds the text, a keyword query and a paraphrase. We used both sets to compare models. All systems ranked the 24 keyword queries first on each set.

| Engine | Original first / 48 | Top 3 | MRR@3 | Additional first / 48 | Top 3 | MRR@3 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Jambavan BM25 | 24 | 26 | 0.521 | 24 | 26 | 0.517 |
| Previous built-in (Potion) | 32 | 40 | 0.740 | 31 | 37 | 0.701 |
| **Jambavan built-in** | **47** | **48** | **0.990** | **42** | **47** | **0.924** |
| Jambavan + Ollama | 45 | 48 | 0.969 | 43 | 46 | 0.927 |
| MemPalace | 36 | 47 | 0.858 | 35 | 46 | 0.840 |
| Mem0 | 42 | 47 | 0.924 | 41 | 46 | 0.903 |
| Funes | 44 | 48 | 0.955 | 38 | 43 | 0.840 |

The old model used the same vector for each occurrence of a word piece. It missed connections like a forgotten credential and a password reset. The new model encodes words in context and discounts notes similar to the whole filtered archive. Together those changes raised first-place paraphrase hits from 15 to 41 out of 48.

The improvement costs CPU and memory. On one Apple M4 Max run with Node 24.15.0, a fresh SQLite cache and 24 original notes, the first in-process search took 562 ms and the following 47 had a median of 10.4 ms. The old model took 26 ms and 0.6 ms respectively. This excludes CLI startup. A first search over long or numerous uncached documents can take much longer.

## Configurations

- **Jambavan** uses blank titles, tags and descriptions and calls the production memory ranker. The default is [4-bit all-MiniLM-L12-v2](../../assets/MODEL.md). The previous implementation is commit `133945a`. The optional Ollama run used local `all-minilm` on Ollama 0.20.2. The adapter fails if that service falls back.
- **MemPalace 3.3.3** uses ChromaDB 1.5.8 with the default local MiniLM model, one drawer per note and `search_memories`. This skips closet extraction.
- **Mem0 2.2.1** uses `ollama==0.6.5`, local Qdrant, `all-minilm` at 384 dimensions, `infer=False` and `top_k=3`. No hosted model, generated facts, fastembed or spaCy extensions were used.
- **Funes 1.15.0** uses one [JSONL](https://github.com/huggingface/funes/blob/main/docs/funes-jsonl.md) session per note and `funes recall --memory local -k 3`, with BGE Small English v1.5 and GTE ModernBERT reranking.

## Reproduce

From the project root, run `npm ci`. Run either development check with the default BM25 and built-in targets.

```sh
npm run bench:retrieval
npm run bench:retrieval -- --extra
```

For the public sample, fetch the pinned files into an empty temporary directory. The runner only reads local files.

```sh
data=$(mktemp -d)
base=https://huggingface.co/datasets/mteb/cqadupstack-programmers/resolve/339629ee116f204b54b1cfd50b9084199a6d415c
curl -fsSL "$base/corpus.jsonl" -o "$data/corpus.jsonl"
curl -fsSL "$base/queries.jsonl" -o "$data/queries.jsonl"
curl -fsSL "$base/qrels/test.tsv" -o "$data/test.tsv"
CQA_DIR="$data" npm run bench:retrieval
```

To compare other engines, install each separately and pass any subset of target names after `--`. Use `VERBOSE=1` to print zero-based ranked IDs. The runner deletes each temporary index. External tools manage their own models. Use a disposable `HF_HOME` for Funes and a dedicated Ollama server with its own `OLLAMA_MODELS` directory to isolate downloads.

```sh
export MEMPALACE_PYTHON=/path/to/mempalace/bin/python
export MEM0_PYTHON=/path/to/mem0/bin/python
export JAMBAVAN_EMBED_MODEL=all-minilm
npm run bench:retrieval -- bm25 jambavan ollama mempalace mem0 funes
```
