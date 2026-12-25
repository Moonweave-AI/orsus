---
kind: upgrade-guide
description: "Memory now lets claims about one subject and predicate from different sources compete, so a different value is stored as disputed and an equal value returns the existing fact."
---

# Single-valued memory claims compete across sources

English | [中文](guide.zh.md)

## Change

Claims with `entity` and `predicate` previously got a slot per source, trust level, tag set and label, so all were stored as current. They now share one slot per tenant, namespace, subject and predicate:

- a different value is stored as `disputed` and listed by `memoryEngine.listConflicts`, including a value from an `untrusted` write or Resident extraction;
- an equal value returns the existing fact ID and adds its source. The fact keeps its first tags and metadata. A `verified` restatement of a lower-trust supported fact returns the ID of its confirmed revision;
- several facts of one extraction receipt can carry the same ID.

Disputed values:

- only a person decides a dispute: keep the first, the second, or both (`memoryEngine.resolveConflict` with `keep_fact` or `keep_both`; the Memory page sends `keep-both`). The value decided against becomes `superseded`; it and passages only it cites are not recalled until it is restored. An agent that writes it again gets the operation `NOOP` with `keptInstead`, and nothing is stored; a `verified` write asks again. `memory.resolveContradiction` by an agent fails with `MEMORY_FORBIDDEN`;
- the writer model's `UPDATE` stores a second, `disputed` fact instead of replacing one. Keeping the new one closes every value it contradicted;
- a change the person states themself, such as "I moved to Lyon", needs no decision: the new value becomes current and the old one `superseded`, linked by `supersedesFactId` and restorable. Quoted, future or time-limited changes, other speakers, and `commitExtraction` still dispute;
- recalled memory lists open conflicts; `EngineConflictItem` adds `existingRecordedAt` and `existingCitations`;
- editing or superseding a disputed fact keeps it disputed, unless the new value equals the current one: it then closes and its source joins that one;
- a `verified` restatement does not raise a disputed value.

Hypotheses:

- a supported claim equal to a hypothesis raises that fact, under the same ID, to `supported`, or to `disputed` while another value is current;
- a hypothesis is not a current value: a later, different supported claim does not conflict with it;
- disagreeing unconfirmed claims are listed as a conflict while no value is current.

Affected: callers of `memory.remember`, `recordFact`, `retainFact` and `commitExtraction`, and Memory page users. Stored facts are not rewritten: new claims join their slots; existing disagreements stay separate. `POST /v1/facts:propose` behaves as before unless the action sets the new `applicability_qualifiers` field.

## Migration

1. Do not assume that `memory.remember` returns a new fact ID or a `supported` value. Read `epistemicStatus` from `memory.listFacts`.
2. To record a replacement rather than a competing claim, pass `supersedes` with the current fact ID.
3. Review disputes on the Memory page or with `memoryEngine.resolveConflict`.
4. To confirm, write two different values for one `entity` and `predicate` from two sessions: `listConflicts` returns one item.
