---
kind: upgrade-guide
description: "Orsus Memory uses separate embedding indexes for the Eco and Balanced local model packs."
---

# Orsus Memory local model indexes

English | [中文](guide.zh.md)

## Change

Orsus Memory uses the running local pack’s own embedding space. Earlier Desktop code identified local vectors with the external evaluation worker’s space. Existing observations, text indexes, and embeddings remain in storage. A search uses the running pack’s vectors and can still find older records through lexical retrieval.

## Migration

1. To use dense retrieval, start an installed pack from Orsus Memory Settings. Use Eco for local embeddings or Balanced to use local embeddings with its installed reranker.
2. For a managed runtime integration, use the space returned by `currentEmbeddingSpace()` on the active retrieval port. Pin the active encoder’s space for the entire write or query. V8 source indexing also pins the document encoding fingerprint. Allow background reindexing to populate exact matches after changing the model or encoding format. To move existing coverage to a different pack, re-embed the original text. Keep each existing vector in its original space.
3. Confirm that Memory Settings reports local dense retrieval after the runtime starts. It reports lexical retrieval when no embedder is running.
