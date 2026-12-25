---
description: "Host Remote owner for settings and credential configuration surfaces, including redacted reads, writes, credential references, and native document opening."
kind: "package-reference"
---
# Settings Controller

English | [中文](README.zh.md)

## Summary

`@moonweaveai/orsus-api-settings-controller` exposes generated `ctx.remote.settings` and `ctx.remote.credentials` namespaces for browser configuration surfaces. It returns redacted settings and credential metadata, supports settings and credential writes without returning secret values, and opens provider-owned settings or Agent preset locations on the Host desktop. When a provider is absent, the namespace remains registered and returns an actionable configuration error.

## Table of Contents

- [Use this package](#use-this-package)
- [Configuration](#configuration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount this package as a Loader entry in a profile that serves browser configuration. The entry registers both namespaces independently of their providers so a missing provider produces a named configuration error at invocation. Its generated descriptors enter the strict Typert registry, while the settings and credential Definitions remain plain Cordis Services with no wire obligations of their own.

`describe(refs)` answers one map keyed by the requested names, so a settings page describing every reference its rows carry settles those rows together. It accepts at most 64 names per call, reports an invalid name or empty write value as `bad-request`, and copies each answer field by field — a provider returning more than `CredentialInfo` declares cannot widen what crosses. Valid `set(ref, value)` and `unset(ref)` calls report a provider refusal as `credential-rejected`, carrying the provider's message with only the reference in its details. Secret values cross in this direction only: no method here returns one.

`settings.describe()` returns deployment facts and every namespace under `redactSecrets: true`. `settings.update`, `settings.replace`, and `settings.mutate` expose the settings service's three write operations and return the namespace's new redacted view; stale writes use `settings/conflict` and other provider refusals use `settings/rejected`. For a write shadowed by a home patch or launch option, `settings/rejected` includes `details.reason` set to `overridden`.

The owner-only `mcp` Remote lists MCP servers with connection state and tool count, tests a draft configuration, reconnects, runs the OAuth sign-in (`oauthBegin`, `oauthComplete`, `oauthStatus`, `oauthRevoke`), and adds or removes a local server through `configEditor`. The authorization server returns the browser to the Host route `/api/mcp.oauth-callback` (owner session only), which finishes the sign-in whose in-flight `state` matches, so no address is pasted back. A connection's `lastError` is sent with the credentials recognizable in it hidden. The owner-only `pluginConfig` Remote lists profile entries and edits one entry's layer; `describe` returns the schema, the inherited, override, and effective values, the keys a higher layer overrides, and `secrets` as `{path, set}` without values. Members are refused with `mcp/forbidden` or `plugin-config/forbidden`, and neither namespace is on the restricted-peer allowlist.

The owner-only `skillFolders` Remote lists the trusted project folders and the Workspace folders whose project skills are not loaded, each with the names of its skills, trusts one of the offered folders, and withdraws trust; see [skill-filesystem](../../skill/skill-filesystem/README.md).

`settings.openSettingsDocument()` prepares the provider-owned document and opens it with the native text editor; it accepts no browser-supplied filesystem target.

-----

<a id="configuration"></a>
## Configuration

| Field | Default | Meaning |
|---|---|---|

The generated [configuration catalog](../../../docs/config-catalog.md#moonweaveaiorsus-api-settings-controller) is the exhaustive source for accepted fields and their JSDoc.

-----

<a id="model-experience"></a>
## Model Experience

None, as settings and credential configuration are browser and Host state and register no prompt, tool, or session event.

#### KV Cache effect

No direct effect; reading or writing these configuration values does not alter model requests already in flight.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The batch bound is fixed at 64 references and is not a deployment-configurable field.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
