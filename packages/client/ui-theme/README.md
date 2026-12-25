---
description: "Theme, font-size, and font-family settings for the orsus web client: --dsw-* token stylesheets, ThemeRuntime state, General settings rows, and the pre-plugin bootstrap."
kind: "package-reference"
---

# @moonweaveai/orsus-client-ui-theme

English | [中文](README.zh.md)

## Summary

`orsus-client-ui-theme` lets Web GUI users choose `light`, `dark`, or `system`, and set the font and font size of text, code, and the terminal separately in Settings. Every authenticated browser stores these values in the `ui-theme` settings namespace, which the local provider persists in `$ORSUS_HOME/cordis.patch.yml` by default. The plugin resolves `system` through `prefers-color-scheme` and publishes immutable `ThemeSnapshot`s; ui-layout applies each snapshot to the document. The package also ships the `--dsw-*` token stylesheets and injects a synchronous bootstrap so the selected palette, font size, and fonts apply before the shell loads. Third-party themes can register alias-token overrides through `ctx.theme`.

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

Users switch the color scheme, font sizes, and fonts from rows in Settings (General section); the choices persist across restarts in every authenticated browser. Feature plugins consume the current snapshot through `ctx.theme` and read the `--dsw-*` tokens in CSS; they do not manage theme state themselves.

### Appearance and font size

Appearance also offers Compact, Default, and Comfortable list densities and a personal accent: Violet, Teal, Green, Amber, or Rose, or the theme default (indigo in built-in light and dark), stored as `accent: indigo`, which keeps the active theme's own accent. Density adjusts row heights in navigation and supported lists by one 4px step on either side of Default. A preset tints emphasis, links, focus, and informational fills in every palette: built-in light and dark take the stylesheet values, and each generated or custom theme refits the preset to at least 4.5:1 on its own surfaces. These selections use the same Host settings as the theme and are available before the shell mounts.

With a member appearance, the page also writes the values the Host stores: the accent, the text font list beside the three interface fonts (`textFontFamily`, used ahead of the interface font; choosing an interface font empties it), the code font size, and the terminal font and size. Desktop's size keys and these controls show the same value. A read-only Host disables them, a refused write is reported on the page, and "Reset appearance" restores their defaults. Appearance shows color scheme and density controls, accent swatches, and the current text font and size with a preview. The text font selector offers Inter, system UI, serif and a custom stack. More font settings expands the code and terminal preferences. A fallback Settings dialog uses the compact text stepper and initially folds the font fields. The text size selector accepts integer values from 10 through 22 px and defaults to 14 px. It changes conversation headings and base text by the same increment, including the user bubble and composer draft; flow-row titles, summaries, and tables follow one step under the body size, while small text keeps a fixed size. The code stepper (10–16 px, default 11) sets the code-block size; inline code stays 1 px larger, and the small tool-output variant uses the same size. The terminal stepper (10–20 px, default 13) sets the sidebar terminal cell font size; changing it keeps the shell and output and refits the grid. Each accepted change writes through the Host settings API. Rapid changes serialize in gesture order with namespace revisions, and a rejected latest write reloads the durable values.

Desktop's fixed `Cmd`/`Ctrl` + `+` (or `=`) and `Cmd`/`Ctrl` + `-` shortcuts change the text, code, and terminal font sizes together by 1 px, each within its own range. Each physical key press saves the changed fields in one settings mutation; a member's appearance owns the text size (12–18 px), so that size is saved in the member's preferences instead; holding a key does not repeat the adjustment. The actions appear in the shortcut reference and work in the main document, including dialogs and text inputs, unless a local control consumes the input; terminal input retains its own key handling. Web retains the browser's zoom shortcuts.

### Fonts

Three rows set the text font (interface and conversation text), the code font (code blocks, inline code, and other `--dsw-font-family-code` text), and the sidebar terminal font independently. Each field takes comma-separated family names and commits on blur or Enter; an empty field restores the built-in stack. The service normalizes each list by dropping quotes, backslashes, angle brackets, and control characters and double-quoting every name except CSS generic families, then stores it in `textFontFamily`, `codeFontFamily`, or `terminalFontFamily`. The user list precedes the role's built-in stack, so a font missing on the machine falls back to the default. The field accepts any installed font name; it does not enumerate local fonts.

### Registering a theme

A composition can register a third-party theme id with alias-token overrides through `ctx.theme`; the override layer folds into the active snapshot's tokens in registration order. Removing one never overwrites the last durable built-in preference. Third-party theme ids remain an in-process extension and do not cross the built-in settings schema.

### Pre-plugin palette

When the host composition includes an HTTP server, the host half embeds the registered `ui-theme` settings, or schema defaults, into each index response. Head CSS selects the document canvas color scheme before any script runs, including a `prefers-color-scheme` query for the `system` preference. A body script then sets `body[data-ds-dark-theme]`, `--dsw-content-font-size`, `--dsw-code-font-size`, `--dsw-terminal-font-size`, and each non-empty font-list variable (`--dsw-font-family-text`, `--dsw-font-family-code-user`, `--dsw-font-family-terminal`) before the loading page and application scripts, so the first paint uses the selected palette and text and code sizes, and `ThemeRuntime` starts from the saved sizes and fonts instead of rendering the defaults first. A member's own appearance is known only after sign-in, so the browser keeps the last applied one in `localStorage` (`orsus.member-appearance.v1`): the body script takes its color mode in place of the Host preference, the client applies the whole appearance when the plugin starts, and the Host's answer then replaces it. A member who has stored nothing starts from the color mode, row density, text size (within 12 to 18px), and code font of the `ui-theme` settings. When the Host serves no member preferences, the entry is removed. Blocked or damaged storage leaves the Host settings in place.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

Shared menus use the opaque elevated `--dsw-menu-surface-fill` through `MenuSurface`; platform code must preserve those token values. Sticky menu group headings can use `--dsw-alias-menu-group-header-fill`, a 94%-opaque light or dark fill, independently of the menu material. Other overlays consume `--dsw-specific-menu`, which is the same opaque fill. The enforced source rules are defined in the [styling reference](../../../docs/web-styling.md#component-rules). Modal masks retain their dark translucent fill without background blur.

<details>
<summary>Implementation internals — click to expand</summary>

The service owns theme, font-size, and font-family state and publishes snapshots. The ui-layout presenter applies those snapshots, and the token sheets own the color and conversation text scales.

### Stylesheets

`base.css` owns the role-named radius aliases, the type roles, the font tokens, and settings-card material aliases. `--dsw-font-family-text-default` and `--dsw-font-family-code-default` hold the built-in stacks on `:root`; on `body`, `--dsw-font-family` and `--dsw-font-family-code` place `--dsw-font-family-text` and `--dsw-font-family-code-user` ahead of those stacks, and an unset list resolves to the built-in stack (repeated once, which font matching ignores). The material aliases resolve on `body`, alongside the active palette. Follow [Web styling](../../../docs/web-styling.md#corner-radii-and-settings-cards) when choosing component radii. `tokens.css` also defines status roles `--dsw-danger-*`, `--dsw-success-*`, and `--dsw-warn-*` with `-fg`, `-bg`, and `-border` members in both themes (the `-fg` text color holds 4.5:1 on every surface role), and `--dsw-font-family-code`, which aliases the user-selected code font.

`tokens.css` is the canonical token sheet; new code reads only its `--dsw-*` names. Spacing is `--dsw-space-1`…`16` on a 4px grid. Type sizes are `--dsw-font-size-11`/`12`/`13`/`14`/`15`/`16`/`20` (plus display sizes `24`, `28`, and `32`), weights `--dsw-font-weight-regular`/`medium`/`semibold` (400/500/600), and line heights `--dsw-leading-<size>`, with `--dsw-leading-heading` for the headings that need 2px more in Chinese; `base.css` composes them into `--dsw-type-caption`, `-label`, `-body`, `-prose`, `-heading`, `-title`, `-record`, `-display`, `-mono`, and `-kpi` font shorthands. Radius is `--dsw-radius-4`/`6`/`8`/`12`/`16`/`full`, with `--dsw-radius-control` for everything pressed as one unit; structure lines are `--dsw-border-width` (1px). Control heights are `--dsw-control-h-xs`/`sm`/`md`/`lg` (24/28/32/36 at Default density, derived from `md`); on a coarse pointer all four become `--dsw-control-h-touch` (44px). Motion is `--dsw-dur-color` (100ms), `--dsw-dur-move-fast`/`move`/`move-slow` (150/200/250ms), `--dsw-dur-menu-enter`/`-exit` (140/90ms), `--dsw-ease-out`, `--dsw-ease-standard`, and `--dsw-press-scale` (0.97); `prefers-reduced-motion` sets every duration to 1ms and removes offsets and press scaling. Colors are tones of a few hues at fixed lightness steps: [`theme-spec.ts`](src/theme-spec.ts) computes every role from a base and an accent for each of the 13 presets and for custom themes, and `tokens.css` holds its output for light and dark. Each fill is paired with a text color at 4.5:1 or more ([color roles](../../../docs/web-styling.md#color-roles)). Components read the roles `--dsw-bg-chrome`/`canvas`/`surface`/`raised`/`sunken`/`inset`/`elevated`, `--dsw-text-1`/`2`/`3`, `--dsw-state-*`, and `--dsw-border-subtle`/`default`/`strong`, and the tertiary text role holds 4.5:1 on every surface in both themes. Shadows exist only for floating layers: `--dsw-shadow-menu`, `-popover`, `-dialog`, and `-toast`; cards and panels use a border.

Shared enter animations (`dsw-enter`, `dsw-enter-menu`, and the `.dsw-enter` classes) start at `--dsw-enter-opacity-from` (0.7), never at opacity 0, so content stays visible while the animation clock is paused in a hidden window. The ui-theme token spec rejects any shared enter keyframes that start at opacity 0 and lists the package keyframes that still do.

Every `--dsx-*`, `--ds-*`, `--dsw-alias-*`, `--dsw-static-*`, and size-named `--dsw-radius-*` name is a legacy alias that forwards to these tokens, so existing consumers need no change; new and migrated code uses the canonical names. The static neutral ramps resolve to `--dsw-gray-*` and are declared once for both themes.

`src/styles/` holds eight sheets imported in order by ui-theme's dynamic client entry: `tokens.css`, `base.css`, `design-platform.css`, `focus.css`, `onboarding.css`, `scrollbar.css`, `gradient-shadow-text.css`, and `shiki.css`. The client bundle compiles and injects them as plugin-owned global styles, so unload and HMR remove them with ui-theme. `scrollbar.css` consumes the `--dsw-alias-scrollbar-*` tokens and must follow `design-platform.css`, which declares them. Status marks use their own semantic state tokens. `--dsw-alias-bg-document-selection` uses blue-500 at 40% opacity in both themes for selections over original document colors. `design-platform.css` also owns the code-diff fill aliases and their static alpha palette entries, plus the `--dsw-alias-file-diff-*` code, gutter, and marker palette for file comparisons; `shiki.css` owns syntax colors.

[`focus.css`](src/styles/focus.css) provides a `:focus-visible` fallback that names the ring colour through `var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))` and the standard width through `--dsw-focus-ring-width`, never the outline style — so a control that disables its outline stays paintless, and one that declares no ring keeps the standard geometry instead of Chromium's `auto 1px`. The theme resolves this color to the accent text of the active palette. Component outlines and focus-ring shadows use the same colour expression, including rings on descendants and pseudo-elements. `--dsw-focus-ring-width` (2px) is the standard width; dense tables and toolbars may keep 1px, and offsets remain component-owned.

Rings are painted only while `html[data-input-modality='keyboard']` is present; otherwise `--dsw-focus-ring-color` is transparent. Descendants and pseudo-elements inherit that value; the rule does not clear `box-shadow`, so elevation and selected-state borders remain independent of ring visibility. Text controls matching `:read-write` use the neutral `--dsw-border-strong` as their focus line in both modalities. Buttons draw no edge line of their own: quiet buttons and pills use `--dsw-control-fill` with its hover and pressed steps. [Input modality](../ui-primitives/README.md#input-modality) determines when keyboard focus styling resumes; it does not move DOM focus.

Menu icons use `--dsw-alias-menu-icon`, the secondary text color.

`base.css` suppresses only the outline of focused elements marked `data-orsus-automatic-focus` by the [primitive focus helper](../ui-primitives/README.md); ordinary keyboard focus styling, borders, shadows, and error states remain intact.

System toasts use `--dsw-alias-toast-bg` and `--dsw-alias-toast-label` for a shared background and text color across callers. Document previews pair `--dsw-alias-bg-document-preview` with `--dsw-alias-label-document-preview` so the backdrop and status text follow the same theme. Tooltip keycaps use `--dsw-alias-tooltip-key-bg`, a lighter fill derived from the tooltip background in each palette. Segmented controls draw the chosen segment with `--dsw-thumb`, which is lighter than its track in both themes.

`--dsw-alias-label-shimmer` supplies an overlay for the shared text shimmer: the primary text color at 36% alpha. `--dsw-alias-label-deep-diving` gives the activity label the agent text color.

The `--dsw-alias-turn-trigger-*` tokens give Turn-trigger notices the hover fill at rest and the selected fill on hover.

`brand-font.css` exports Orsus Display (weights 400, 500, and 600) plus the local Montserrat Light, Regular and Medium faces (normal style, weights 300, 400 and 500), with `orsus-display-*.woff2`, `montserrat-light.woff2`, `montserrat-regular.woff2`, `montserrat-medium.woff2` and the Montserrat SIL Open Font License in `lib/styles/`. Desktop bundles the same stylesheet, font and license for offline welcome brand text; ordinary UI keeps its system font stack.

`gradient-shadow-text.css` derives `--dsw-content-font-delta` from `--dsw-content-font-size` and shifts the Markdown heading and base-text ladder by that increment. It also derives the secondary tier `--dsw-content-font-size-secondary` (setting −1 at ≤14, setting −2 above; 13px at the default) with its own `--dsw-content-font-delta-secondary` for the table variants and the flow rows one step under the body. Dense small variants stay fixed. The code variants (`--dsw-font-markdown-code`, `-code-block`, `-code-block-small`) shift size and line height by `--dsw-code-font-delta`, the difference between `--dsw-code-font-size` and 11 px. Outside the ladder, the user bubble and composer draft read the body pair directly, and flow-row titles and summaries read the secondary pair. The sheet also owns the shadow scale (`--dsw-shadow-lv*`), the translucent-menu `--dsw-menu-backdrop-filter`, and the elevation tokens: `--dsw-elevation-stroke` draws a 1px line (`--dsw-border-width`) through the rebindable `--dsw-elevation-stroke-color`, and `--dsw-elevation-panel`/`--dsw-elevation-prominent`/`--dsw-elevation-soft` (the composer's larger-blur, lower-alpha tier) layer two faint soft shadows over that stroke, so elevated surfaces set `border: 0` and carry no layout-consuming outline; the derived tokens are re-declared per element so a surface's stroke-color rebind takes effect. An elevated surface that paints `--dsw-specific-menu` also applies `backdrop-filter: var(--dsw-menu-backdrop-filter)` ([styling reference](../../../docs/web-styling.md#component-rules)). Dark menus use a 45%-opaque gray fill and the `border-l3` stroke; light menus retain their `border-l1` stroke.

`brand-font.css` references the bundled `montserrat-regular.woff2` / `montserrat-light.woff2` / `montserrat-medium.woff2`, Montserrat Regular, Light, and Medium under the SIL Open Font License shipped with the stylesheet and WOFF2 under `lib/styles/`. `--dsw-font-family-brand` selects Orsus Display, then Montserrat, for brand text; ordinary UI keeps the system font stack. The source is Google Fonts' Montserrat distribution. The Web entry imports the package's `./brand-font.css` export so Vite emits and resolves the font asset; the Web build also includes its license. The Web application, including Desktop onboarding, loads the font offline. The native credential welcome retains its system font.

`onboarding.css` owns the onboarding accent, violet, purple, and gold gradient stops, and light/dark card, checkbox, and secondary-action colors. The feature owns card shadow offsets and blur sizes.

### Scrollbar rebinding

`scrollbar.css` binds `--dsw-scrollbar-thumb` and `--dsw-scrollbar-thumb-hover` on `body` to the l1 base-surface tokens; an elevated surface (menu, popover, dialog) rebinds them to the l2 tokens on its own container, and the pair's other legal target is `transparent` (ui-sidebar rebinds its column that way while the pointer is elsewhere). WebKit-based browsers use a 5px default `--dsw-scrollbar-width` and also read `--dsw-scrollbar-thumb-border` and `--dsw-scrollbar-track-margin`; a scroll surface may rebind them to keep a wide draggable rail around a narrower visible thumb or to inset the track from rounded ends. The two rendering paths are mutually exclusive by construction: Firefox takes the standard thin scrollbar inside `@supports not selector(::-webkit-scrollbar)`, and WebKit-based engines take the pseudo-elements, so geometry and hover customization apply only through the pseudo-element path.

### Preference persistence

The service provides itself immediately with the schema defaults, then loads the `ui-theme` namespace and writes each accepted theme, font-size, or font-family change through the Host settings API. Pushed settings changes and reconnects refetch the namespace. While its own writes are pending, the service ignores refetched sections, so an echo of an earlier write cannot revert a later change; it adopts the durable section once the writes settle. While a member's appearance applies, the accent, the text and terminal fonts, and the code and terminal font sizes follow the section, and the member's preferences carry the rest. The persistence boundary is owned by the [Host-backed preferences reference](../ui-settings/README.md).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the layout presenter, the token consumers, and the styling rules.

- [ui-layout](../ui-layout/README.md) — the presenter that applies the resolved theme snapshot.
- [ui-sidebar](../ui-sidebar/README.md) — a consumer of the scrollbar rebinding contract.
- [ui-conversation](../ui-conversation/README.md) — a consumer of `--dsw-scrollbar-width` for the composer seat.
- [Web styling](../../../docs/web-styling.md) — the authoritative styling rules for web client components.
- [Authenticated-browser Host preferences](../../../.agents/notes/implemented/bug-fix/2026-09-15-authenticated-browser-host-preferences.md) — the persistence policy decision.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side UI plugin layer that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define the theme extension surface and the color authority; they are current package constraints.

- **Third-party themes are an extension point, not a product** — registering one means overriding same-named alias variables; no validation exists that an override set is complete.
- **The token sheets are the sole color authority** — values absent from the design system are deliberately not appended; the nearest semantic token wins, and design-owner-approved additions enter as a static step plus a semantic alias in the same change.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
