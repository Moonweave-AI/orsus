---
description: "Ask questions from the command palette using evidence the current Space member can read."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-knowledge

English | [中文](README.zh.md)

## Summary

The knowledge page answers a question from the command palette with excerpts the asker may read. It cites Space page revisions, Session events, and current memory facts. The Host stores the asker’s identity and citation references in a bounded evidence ledger.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the Host plugin beside residents, the Space registry, space-peer-auth, session query, memory, and StorageDomain. Mount the Client entry with the command palette, locale, UI primitives, and the generated Remote loader. In the palette, select Ask or type `@`. Choose an example or type a question and press Enter. Select a citation number to reveal its source. Page and Session sources open the exact cited revision or event after the Host rechecks access. New conversation clears the current question history. Closing the palette keeps that history until the active membership or its permissions change, or the lease expires.

An answer requires exactly one active Knowledge Assistant in the asker's Space with read-only scopes and L0 or L1 autonomy. To provision one, create an agent named for the Knowledge Assistant role with read access to the source pages. The assistant's Resident state must be active, and a mounted Workforce admission must not refuse it outside work. Page hits stay inside that charter, ordinary navigation, and `assertPageAction` read. Session hits stay inside `sessionBindings` for the asker's Space. A fact must be current, have at least internal trust, and cite a source Session in that same set.

### Memory Explorer

The history picker, list filter and detail timestamps use local time. Selecting an instant in the inspector shows the version known and in effect at that time, including a single earlier version. The edit controls still apply to the current fact.

Opening Memory does not start a sync. Select **Sync workspace now** to index eligible Space-wide prose, projects, tasks, goals and group messages. Bound conversation text stays in its Session. The result counts new, unchanged and skipped sources. Background extraction can use the configured model. **Flush session** processes pending sources in their recorded scopes and reports empty or incomplete work.

Changing a page to private excludes it from later syncs. Its previously shared memory snapshot remains searchable until explicitly forgotten. A forced sync also respects withdrawal of the original observation.

Open Memory from the sidebar or type `#` in the command palette. The searchable memory table shows the source conversation’s current title; unnamed or deleted conversations use a localized label. Titles are read in one batch for source Sessions readable by the active member, including discovered local Sessions. Source identifiers remain navigation keys and are never used as display-name fallbacks.

Ask Memory displays the exact source excerpts selected by the reader budget with their recorded attribution and citation labels. It continues to show fact answers from providers that return fact-only results.

The workspace scrolls inside its panel. Counts describe loaded items; the Sources view shows the latest 150 episode records. Kind, trust, pinned, pause status, layer, and text filters apply before Host pagination. Quick Jump searches authorized facts through a cancellable lightweight request and opens results outside the loaded page; entity and community suggestions describe the loaded graph. Search uses the latest input per frame and waits for IME composition to finish. Search and replacement-filter failures display an error and offer retry. Load more retains earlier rows, retries failed pages, and remains available when local recent/community filters hide every loaded row. Replacing a query cancels its old continuation and releases the loading state.

The canvas graph groups repeated source/relation/target records into counted connections. Its initial snapshot contains at most 300 edges and 120 entity summaries; fact pagination does not fetch additional edges. The force simulation, graph zoom controls, entity selection, local neighborhoods, and time filtering operate on that loaded projection, not the complete memory database.

Opening Memory loads facts and readable titles first. Graph, review, source and inspector data load on demand. Summaries load when selected, with a retry option on failure. On narrow screens, scroll the top navigation horizontally. Manual notes have independent source identifiers. Chat chips use `dispatchMemoryFocus` (`orsus:memory-focus`) to open a fact and highlight related memories.

Procedures show the environment, steps, failure signals and recovery instructions. Approve a CUA candidate to allow replay. Rejecting, deprecating or deleting it stops replay. Superseding retires the original and submits written instructions for review. Only CUA records support permanent deletion here. A receipt identifies records affected by a deletion.

**Settings → Memory** manages models, storage, indexing, backups, export and diagnostics. Opening Settings starts a shared status read for the active member. Reopening Memory shows the last confirmed status while it refreshes. Revoking access discards that status and cancels the read. Storage and model selections apply to the running process. Restarting reloads the startup profile. Switching storage leaves data in place. Open workspaces for the same member refresh after a switch or backup restore. During downloads and reindexing, the client polls `getLocalModelStatus` once a second without overlapping requests and refreshes the full status on completion.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `maxQuestionChars` | 4000 | Maximum question length in UTF-16 code units, before trimming. |
| `maxPageHits` | 5 | Maximum page citations after the access checks. |
| `maxSessionHits` | 5 | Maximum Session citations after the binding check. |
| `maxFactHits` | 5 | Maximum fact citations after the source-session check. |
| `excerptChars` | 2000 | Maximum excerpt length in UTF-16 code units. |
| `maxThreads` | 200 | Maximum evidence records retained by the Host. |

Omitted fields use their defaults. A supplied limit must be a positive integer.

### Accessibility and responsive behavior

The answer is a polite live region. Selecting a citation expands the named source list and moves focus to that source. Long excerpts wrap and the history scrolls within the palette. Escape closes the palette.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The `knowledgePage` Remote rechecks the exact member binding, the current assistant charter, readable page revisions, and Session bindings at the decision point and again before returning. The `knowledge_threads` Host storage domain retains source identifiers without the question or excerpts. Its transaction evicts the oldest rows when the configured limit is reached.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host plugin |
| [`src/controller.ts`](src/controller.ts) | Membership and authorized retrieval |
| [`src/types.ts`](src/types.ts) | Answer, citation, and Remote request types |
| [`src/client/index.ts`](src/client/index.ts) | Dictionaries and the Ask palette mode |
| [`src/client/QuestionMode.tsx`](src/client/QuestionMode.tsx) | Question history, citations, and write controls |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Command palette](../client-ui-command-palette/README.md) — the `@` prefix is a palette mode.
- [Resident](../resident/README.md) — `knowledgeAssistantCharter` stays in the resident package.
- [Space peer auth](../space-peer-auth/README.md) supplies the verified Space peer.
- [Memory](../memory/README.md) — fact recall; this package applies the asker's Session binding check.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package answers through authorized retrieval and registers no model inputs or tools.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Extractive answers** — The answer joins authorized excerpts. This package does not call a model.
- **Session access** — Session search has no per-principal check. This package searches only Sessions in the asker's current Space bindings and drops every other hit. It reads one result page, so a denied hit can occupy a slot. When the profile opts out of Session indexing, answers retain authorized page and memory excerpts and show which source is unavailable.
- **Facts** — A fact without a source Session in that binding set is omitted, including its statement, title, id, and excerpt.
- **Writes** — Save as page and Make task publish a private document or unassigned draft with pinned page links currently readable by every active Space member. Session and fact citations stay in the answer. The destination stores neither the question nor source text or titles. When the thread carries no shareable page link, these operations return a refusal.
- **Saved answers** — Open page and Open task use the new destination after publication. The private draft task appears in the Space’s reserved Inbox project in Projects and Tasks. The active language supplies the task title and the initial name of any new Inbox project. Switching languages keeps the same task on retry.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
