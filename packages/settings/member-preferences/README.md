---
description: "Per-member preference storage for appearance, custom themes, reply language, quiet hours, and region, for Settings pages and plugin authors."
kind: "package-reference"
---

# @moonweaveai/dsh-member-preferences

English | [中文](README.zh.md)

## Summary

`dsh-member-preferences` stores one preference record per member key in the `member_preferences` storage domain. Every write carries the revision the caller read; a stale revision fails with `conflict` so the page re-reads instead of overwriting. Changes emit `member-preferences/changed`.

## Table of Contents

- [Use this package](#use-this-package)
- [Source map](#source-map)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin after `storageDomain`. It provides `ctx.memberPreferences` with `get`, `update`, `reset`, `saveTheme`, and `deleteTheme`. A member holds at most 50 custom themes with unique names. The Host owner Peer reaches it through the `memberPreferences` Remote in `dsh-api-settings-controller`; `isQuietNow` evaluates the quiet-hours window, which wraps past midnight when the end is before the start. The `home` field holds the Home section order, the hidden section ids, and the member's last Home visit. A list in a patch replaces the stored list, an empty list restores the page default, a row stored before the field existed reads as the defaults, and `reset` leaves the field unchanged. The profile also holds the sidebar Favorites and Recent lists as `places` (at most 12 pinned and 8 recent entries, each a panel id and label); `update` replaces one list at a time, and a record stored before `places` existed reads as empty lists.

-----

<a id="source-map"></a>
## Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry; provides the service and emits changes. |
| [`src/service.ts`](src/service.ts) | Revision-checked reads and writes. |
| [`src/schema.ts`](src/schema.ts) | Storage domain and zod schemas. |
| [`src/types.ts`](src/types.ts) | Public value and patch types. |
| [`src/quiet-hours.ts`](src/quiet-hours.ts) | Quiet-hours window evaluation. |

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

Sibling packages: [Settings group](../README.md).
