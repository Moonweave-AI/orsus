---
description: "The SearXNG web-search settings page on the dsh web client's Plugins page: the instance address."
kind: "package-reference"
---

# @moonweaveai/cantilune-client-ui-settings-web-search

English | [中文](README.zh.md)

## Summary

Open **Plugins** in the sidebar and select **Web search** in the Official group to set the SearXNG instance address. The page stages what is typed and writes it only on save. The page exists while the Host serves the `web-search-searxng` namespace.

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

The Web search tab in Built-in plugins displays the same Host configuration form as the Web search card on Plugins.

The **Web search** card in the Official group opens the page. **SearXNG base URL** renders the effective value, carries an **Overridden** badge with **Reset to default** once overridden, and saves as a reset when emptied. A blank value restores `http://127.0.0.1:8080`. Nothing is written until **Save**. See [web-search-searxng](../../web/web-search-searxng/README.md#use-this-package) for how that address is called.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half is an empty `apply`, present only so the package holds a Loader row the client module system serves the browser half for. The browser half binds the `web-search-searxng` namespace through `ctx.configForms.get` and keeps one `SettingsFormModel` for `baseURL`. The page registers `WebSearchCard` into the Plugins page's `plugins.item` slot through `ctx.configForms.whileServed`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-plugin-manager](../ui-plugin-manager/README.md) — the Plugins page and the `plugins.item` slot the page registers into.
- [ui-settings](../ui-settings/README.md) — the settings scope and the served-namespace watch the page rides.
- [ui-primitives](../ui-primitives/README.md) — the settings form model and fields the page renders.
- [web-search-searxng](../../web/web-search-searxng/README.md) — the search provider whose namespace keeps the page served.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side settings surface that registers no model surface.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The page edits only the instance address** — engine choice, language, and safe-search stay on the SearXNG instance.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
