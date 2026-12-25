---
description: "Compute retrieval ranks, evidence coverage, temporal scores, and other Orsus Memory quantities."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-memory-math

English | [中文](README.zh.md)

## Summary

The memory pipeline uses this library to rank retrieval candidates, select evidence within a token budget, and score observation boundaries and time ranges. Import its scoring functions and branded numeric quantities from the package entry point. The entry point also exports the text segmentation, canonical JSON, Retain source receipts and record types that the SQLite and PostgreSQL storage engines share.

## Table of Contents

- [Retrieval](#retrieval)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="retrieval"></a>
## Retrieval

Reciprocal rank fusion accepts a ranked candidate list from each retrieval channel. The PageRank implementation consumes the authorized graph and restart weights supplied by its caller. See the [package exports](src/index.ts) for the segmentation, attribution, calibration, and other kernels.

<a id="model-experience"></a>
## Model Experience

### Retrieval scores and evidence selection

#### What the model sees

The memory pipeline formats evidence selected after scoring with `reciprocalRankFusion` and related retrieval functions. See its [Model Experience](../memory-pipeline/README.md#model-experience) for the request content.

#### Token effect

The calling pipeline supplies the token budget and counts its formatted input.

#### KV Cache effect

Request formatting and cache reuse are owned by the caller.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Authorization and lineage checks belong to callers. Supply only candidates and graph edges authorized at the query snapshot.

<a id="dev-note"></a>
### Dev Note

The [retrieval kernel](src/retrieval.ts) publishes its accepted rank, probability, and similarity ranges beside each function.
