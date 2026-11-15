---
description: "Ask questions from the command palette using evidence the current Space member can read."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-knowledge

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

Mount the Host plugin beside residents, the Space registry, space-peer-auth, session query, memory, and StorageDomain. Mount the Client entry with the command palette, locale, UI primitives, and the generated Remote loader. In the palette, start a question with `@` and select Ask. The Host requires a verified Space member peer for `knowledgePage/ask`. Existing answers leave the panel when the Space reports an access change or the active member lease ends.

An answer uses the one active `knowledge-assistant` resident in the asker's Space whose scopes are read-only and whose autonomy stays at L0 or L1. Page hits stay inside that charter, ordinary navigation, and `assertPageAction` read. Session hits stay inside `sessionBindings` for the asker's Space. A fact must be current, have at least internal trust, and cite a source Session in that same set.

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

The answer is a polite live region named Answer, and citations are a named list. Long answers and citations wrap, and the action buttons stack below 520px. Buttons show a `:focus-visible` ring. Escape is handled by the command palette dialog that hosts this panel. Real-browser verification is not recorded; jsdom tests cover roles, labels, and CSS rules.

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
| [`src/client/index.ts`](src/client/index.ts) | Dictionaries and the `@` palette mode |
| [`src/client/QuestionMode.tsx`](src/client/QuestionMode.tsx) | Ask, citations, save, and task controls |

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
- **Session access** — Session search has no per-principal check. This package searches only Sessions in the asker's current Space bindings and drops every other hit. It reads one page and does not follow a cursor, so a denied hit can occupy a slot on that page.
- **Facts** — A fact without a source Session in that binding set is omitted, including its statement, title, id, and excerpt.
- **Writes** — Save as page and Make task publish a private document or unassigned draft with pinned page links currently readable by every active Space member. Session and fact citations stay in the answer. The destination stores neither the question nor source text or titles. When the thread carries no shareable page link, these operations return a refusal.
- **Palette** — The question mode uses the `@` prefix.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
