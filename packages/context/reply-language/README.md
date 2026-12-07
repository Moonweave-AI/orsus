---
description: "System-prompt context that tells the model which language to reply in, from the member's saved preference."
kind: "package-reference"
---

# @moonweaveai/cantilune-reply-language

English | [中文](README.zh.md)

## Summary

`dsh-reply-language` adds one `reply-language` section to the system prompt when the member chose a reply language. The section is part of the logged system message, so the model-visible text is reconstructable from the Session.

## Table of Contents

- [Use this package](#use-this-package)
- [Source map](#source-map)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin after `memberPreferences`. `member` selects the preference record and defaults to `owner`. With no preference set, no section is added. `replyLanguageText` renders the section text.

-----

<a id="source-map"></a>
## Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry and prompt section text. |

-----

<a id="model-experience"></a>
## Model Experience

### Reply-language section

#### What the model sees

When the member chose English or Simplified Chinese, the system prompt carries one `reply-language` section telling the model to reply in that language unless the user asks for another, and to keep code, identifiers, file paths, and quoted text unchanged. The `match-interface` choice follows the member's interface language. With no choice, or an interface language other than English or Chinese, the section is empty.

#### Token effect

One sentence of fixed length when the section is present, and zero tokens otherwise.

#### KV Cache effect

The section sits in the system prompt, so changing the preference changes the prompt text and invalidates cached prefixes from that section onward; an unchanged preference leaves the prefix stable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Two languages** — only English and Simplified Chinese render a section; other languages are not offered.
- **One member per Host** — `member` is configuration, so every agent on the Host follows the same preference record.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

Sibling packages: [Context group](../README.md).
