---
kind: upgrade-guide
description: "Orsus Memory uses bounded indexed dense retrieval and can return fewer eligible results than requested."
---

# Orsus Memory indexed retrieval

English | [中文](guide.zh.md)

## Change

Embedded SQLite uses bounded angular index seeks for fact, episode, and procedure embeddings, and for raw passages, MemCells, and Mental Models. Exact cosine scores the selected eligible candidates. PostgreSQL uses bounded HNSW candidates and reranks those candidates by cosine. It adds an index for generic embedding dimensions and removes automatic exhaustive fill.

Dense search is approximate. Requested limits are maxima. A scoped or historical query can return a shorter list or no hits. Scope, embedding space, validity and recording cutoffs, and source revocation continue to determine eligibility. SQLite’s explicit fact-ID path uses bounded index seeks.

Direct fact candidate searches can set `factCandidates: "current_revision"` for eligible current recorded revisions, including revisions with a finite validity end. Use `"active"` for eligible open facts. Each mode filters before ranking. Ordinary historical queries omit this option and retain their explicit recorded cutoff.

Direct Layer 0 trajectory search also uses scoped lexical and exact normalized precondition indexes. A nonempty search can return a short list. Empty searches still list recent eligible trajectories and can rank precondition matches.

PostgreSQL live observation search and Context Pack hydration use the committed observation receipt for recorded-time visibility. HTTP `metadata.recorded_at` is descriptive metadata. Validity starts at the source’s `event_time` when supplied and at the receipt time otherwise.

## Migration

1. Apply PostgreSQL migrations through `034` before starting the service. SQLite advances to schema `17` on open. PostgreSQL `023` and SQLite `13` index source spans. PostgreSQL `024` adds reader evidence metadata, and `025` applies bitemporal fact filters before ranking limits. PostgreSQL `026` and SQLite `14` preserve literal input for new observations. PostgreSQL `027` and SQLite `15` index ordered worker checks. SQLite `16` adds scoped original-passage postings. PostgreSQL `028` adds exact scene cue metadata. Migrations `029`–`031` apply scene, original-passage, and exact fact-revision eligibility within indexed BM25 queries. PostgreSQL `032` plans lexical search per call. `033` keeps originals and eligible segmentation independently addressable. The earlier dense, trajectory, and time migrations still run in order. Earlier embedded binaries refuse the upgraded store. Both stores retain the original vectors.
2. Keep existing backups and their current tombstone ledger. Restore with the upgraded storage tools and apply migrations to older copies before resuming reads. Preserve namespace tombstones so withdrawn observations stay hidden.
3. For direct PostgreSQL callers, remove `DenseSearchQuery.enableExactFallback` and stop expecting the `pgvector_exact_fallback` engine tag. Accept results shorter than the requested limit, including zero. Configure effort using [PostgreSQL `denseSearch`](../../../../packages/experimental/memory-pg/README.md#capabilities) or [SQLite `angularSearch`](../../../../packages/experimental/memory-embedded/README.md#capabilities).
4. Check a current and a historical query on the upgraded store. Confirm that the results respect the requested scope and time cutoffs even when the candidate list is short.
5. For isolated historical replay, supply a trusted in-process clock through `MemoryPipeline` or `startLiveMemoryServer({ now })` before ingest. Check a cutoff between an older event and its later accepted receipt. The observation becomes eligible at its receipt time.
