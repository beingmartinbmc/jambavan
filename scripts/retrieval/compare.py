"""Optional local competitors. Run each with its own Python and a fresh scratch directory."""
import json
import os
from pathlib import Path
import sys

root = Path(sys.argv[2])
cases = json.loads(Path(__file__).with_name("cases.json").read_text())
notes = [case[0] for case in cases]
queries = [query for case in cases for query in case[1:]]

if sys.argv[1] == "mempalace":
    os.environ["ANONYMIZED_TELEMETRY"] = "False"
    from mempalace.palace import get_collection
    from mempalace.searcher import search_memories

    palace = str(root / "palace")
    drawers = get_collection(palace)
    drawers.add(ids=[str(i) for i in range(len(notes))], documents=notes,
                metadatas=[{"wing": "bench", "room": "general", "source_file": str(i)} for i in range(len(notes))])

    def search(query):
        result = search_memories(query, palace, n_results=3)
        return [hit["text"] for hit in result["results"]]

elif sys.argv[1] == "mem0":
    os.environ.update(MEM0_TELEMETRY="False", MEM0_DIR=str(root / "mem0"), HOME=str(root))
    from mem0 import Memory

    local = {"provider": "ollama", "config": {"model": "all-minilm", "ollama_base_url": "http://127.0.0.1:11434"}}
    memory = Memory.from_config({
        "llm": local,
        "embedder": {"provider": "ollama", "config": {**local["config"], "embedding_dims": 384}},
        "vector_store": {"provider": "qdrant", "config": {"path": str(root / "qdrant"), "embedding_model_dims": 384}},
        "history_db_path": str(root / "history.db"),
    })
    for note in notes:
        memory.add(note, user_id="bench", infer=False)

    def search(query):
        result = memory.search(query, filters={"user_id": "bench"}, top_k=3)
        return [hit["memory"] for hit in result["results"]]
else:
    raise ValueError("expected mempalace or mem0")

rankings = [[notes.index(note) for note in search(q)] for q in queries]
if sys.argv[1] == "mem0":
    memory.vector_store.client.close()
(root / "rankings.json").write_text(json.dumps(rankings))
