---
description: "Ask from the command palette and save an answer whose citations the current Space member can read."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-knowledge

English | [中文](README.zh.md)

## Summary

The knowledge page answers a question from the command palette with excerpts the asker may read. It cites Space page revisions, Session events, and memory facts, then can save that answer as a page or a task. The Host rechecks Space membership on every call and records the authorized context in a log-only Session event.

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

Mount the Host plugin beside residents, the Space registry, space-peer-auth, session query, memory, and sessions. Mount the `/client` entry with the command palette, locale, and UI primitives. In the palette, start a question with `@`, choose Ask, and then Save as page or Make task. Each of `knowledgePage/ask`, `knowledgePage/saveAsPage`, and `knowledgePage/makeTask` is on the space-peer-auth exact unary allowlist.

An answer uses the one active `knowledge-assistant` resident in the asker's Space whose scopes are read-only and whose autonomy stays at L0 or L1. Page hits stay inside that charter, ordinary navigation, and `assertPageAction` read. Session hits stay inside `sessionBindings` for the asker's Space. A fact is included only when its source Session is in that same set.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `maxQuestionChars` | 4000 | Maximum question length in UTF-16 code units, before trimming. |
| `maxPageHits` | 5 | Maximum page citations after the access checks. |
| `maxSessionHits` | 5 | Maximum Session citations after the binding check. |
| `maxFactHits` | 5 | Maximum fact citations after the source-session check. |
| `excerptChars` | 2000 | Maximum excerpt length in UTF-16 code units. |

A missing or non-integer value fails when the plugin loads.


### Accessibility and responsive behavior

The answer is a polite live region named Answer, and citations are a named list. Long answers and citations wrap, and the action buttons stack below 520px. Buttons show a `:focus-visible` ring. Escape is handled by the command palette dialog that hosts this panel. Real-browser verification is not recorded; jsdom tests cover roles, labels, and CSS rules.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host controller is the `knowledgePage` Remote service. It keeps an in-memory thread only so Save as page and Make task can recheck citations. The Session log receives `plugin:client-ui-knowledge/context` through `appendPluginRecord`, which marks the event ignorable. The controller does not read that log back.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host plugin |
| [`src/controller.ts`](src/controller.ts) | Membership, retrieval, log record, page and task writes |
| [`src/types.ts`](src/types.ts) | Answer, citation, and plugin-record types |
| [`src/client/index.ts`](src/client/index.ts) | Dictionaries and the `@` palette mode |
| [`src/client/QuestionMode.tsx`](src/client/QuestionMode.tsx) | Ask, citations, save, and task controls |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Command palette](../client-ui-command-palette/README.md) — the `@` prefix is a palette mode.
- [Resident](../resident/README.md) — `knowledgeAssistantCharter` stays in the resident package.
- [Space peer auth](../space-peer-auth/README.md) — the three `knowledgePage` routes are exact unary endpoints.
- [Memory](../memory/README.md) — fact recall; this package applies the asker's Session binding check.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package records authorized retrieval in a log-only plugin record and does not send that record to a model.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Extractive answers** — The answer joins authorized excerpts. This package does not call a model.
- **Log-only record** — `plugin:client-ui-knowledge/context` does not enter the model-visible surface.
- **Process lifetime** — Threads live in the Host process. A restart drops the index used by Save as page and Make task even when the Session log remains.
- **Session access** — Session search has no per-principal check. This package searches only Sessions in the asker's current Space bindings and drops every other hit. It reads one page and does not follow a cursor, so a denied hit can occupy a slot on that page.
- **Facts** — A fact without a source Session in that binding set is omitted, including its statement, title, id, and excerpt.
- **Writes** — Save as page and Make task copy only citations that still pass. A dropped citation's excerpt is not written. The saved page or task is private to the asker (audience `private`), because its excerpts may come from sources other members cannot read. The Space registry writes that audience before the page is published, so other members never see it. The asker can widen access afterwards.
- **Palette** — The question mode uses the `@` prefix.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
