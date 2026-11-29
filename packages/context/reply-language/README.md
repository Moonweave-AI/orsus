---
description: "System-prompt context that tells the model which language to reply in, from the member's saved preference."
kind: "package-reference"
---

# @moonweaveai/dsh-reply-language

English | [中文](README.zh.md)

## Summary

`dsh-reply-language` adds one `reply-language` section to the system prompt when the member chose a reply language. The section is part of the logged system message, so the model-visible text is reconstructable from the Session.

## Table of Contents

- [Use this package](#use-this-package)
- [Source map](#source-map)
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

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

Sibling packages: [Context group](../README.md).
