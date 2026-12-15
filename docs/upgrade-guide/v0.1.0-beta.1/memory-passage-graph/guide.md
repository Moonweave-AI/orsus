---
kind: upgrade-guide
description: "Orsus Memory removes legacy PageRank settings and uses source-backed graph paths for recall at a point in time."
---

# Orsus Memory passage graph

English | [中文](guide.zh.md)

## Change

Recall uses source-backed facts visible at the query point to expand from dense matches through exact subject identifiers within each authorized namespace. Learned edges now connect restart entities to bounded same-namespace neighbors from admitted source passages. These edges are retrieval hints. They do not create aliases or facts. An explicit valid-time point uses the facts visible at the requested recorded cutoff. Time ranges and recorded-time-only queries use the other recall channels. V8 derives restart mass from the admitted dense scores and source links, then normalizes it once across the graph. The `ppr_passage_weight` override is removed.

## Migration

1. In `cordis.yml` and its patches, remove `ppr_mode`, `ppr_seed_count`, `ppr_synonymy_min_similarity`, `ppr_synonymy_batch_size`, and `ppr_passage_weight` from `config.pipeline.recall` on the memory-pipeline row. Set `ppr_synonymy_max_neighbors: 0` to disable learned neighbors. Use `ppr_synonymy_max_entities` to bound the number of names embedded per request.
2. Load the profile and search a retained fact that links to a second passage. Confirm that graph-expanded passages in the search response have a `channel_ranks.graph_ppr` value. To disable graph expansion for an individual search, pass `graph_expansion: false`.
