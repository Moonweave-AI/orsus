---
description: "Per-member preference storage for appearance, custom themes, reply language, quiet hours, and region, for Settings pages and plugin authors."
kind: "package-reference"
---

# @moonweaveai/orsus-member-preferences

English | [中文](README.zh.md)

## Summary

`orsus-member-preferences` stores one preference record per member key in the `member_preferences` storage domain. Every write carries the revision the caller read; a stale revision fails with `conflict` so the page re-reads instead of overwriting. Changes emit `member-preferences/changed`.

## Table of Contents

- [Use this package](#use-this-package)
- [Source map](#source-map)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin after `storageDomain`. It provides `ctx.memberPreferences` with `get`, `update`, `reset`, `saveTheme`, and `deleteTheme`. A member holds at most 50 custom themes with unique names. A member who has stored nothing reads the built-in defaults, or the appearance a plugin supplies through `registerStartingAppearance` (`ui-theme` supplies its Host-wide settings); the first write stores those values, and `reset` returns to the built-in appearance. The Host owner Peer reaches it through the `memberPreferences` Remote in `orsus-api-settings-controller`; `isQuietNow` evaluates the quiet-hours window, which wraps past midnight when the end is before the start. The `home` field holds the Home section order, the hidden section ids, and the member's last Home visit. A list in a patch replaces the stored list, an empty list restores the page default, a row stored before the field existed reads as the defaults, and `reset` leaves the field unchanged. The profile also holds the sidebar Favorites and Recent lists as `places` (at most 12 pinned and 8 recent entries, each a panel id and label); `update` replaces one list at a time, and a record stored before `places` existed reads as empty lists.

The `@moonweaveai/orsus-member-preferences/member-identity` subpath exports the helpers Host consumers share to resolve the member behind a request: `activeAccountReader` and `extractActiveUserId` read the optional `orsusAccount` service, `observeActiveAccountUserId` follows `orsus-account/identity-changed` events and late account mounts, and `resolveVerifiedSpaceMemberId` reads the optional `verifiedSpaceMember` lookup.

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
| [`src/member-identity.ts`](src/member-identity.ts) | Active-account and verified-member lookups, exported as `/member-identity`. |

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the reply-language context, which renders the saved reply language into the system prompt.

#### KV Cache effect

The package adds nothing to a request itself; a changed reply language alters the system prompt through the consuming context.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Custom themes are capped** — a member holds at most 50 themes with unique names, and a save beyond that fails.
- **Whole-record conflicts** — a stale revision fails with `conflict` and the caller re-reads; the service never merges concurrent edits.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

Sibling packages: [Settings group](../README.md).
