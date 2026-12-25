# Web UI style reference

English | [中文](web-styling.zh.md)

This reference defines styling ownership and component rules for browser client packages. The current token values live in [`packages/client/ui-theme/src/styles/`](../packages/client/ui-theme/src/styles/); this document does not duplicate that generated-by-source inventory.

## Ownership

[`ui-theme`](../packages/client/ui-theme/README.md) owns the `--dsw-*` static scale, semantic aliases, typography, motion, gradients, shadows, scrollbar styles, and light/dark preference. [`ui-layout`](../packages/client/ui-layout/README.md) applies the resolved theme snapshot to the document. Feature packages consume semantic aliases and do not define another global theme.

Global style sheets belong in `ui-theme/src/styles/`. Component styles live beside their component as CSS Modules. A component may define a local custom property when its value is part of that component's layout or presentation contract; shared colors, typography, elevation, and motion belong to the theme package.

<a id="component-rules"></a>
## Component rules

- Reuse the control before restyling one: the [ui-primitives component catalog](../packages/client/ui-primitives/README.md#component-catalog) is the only channel that crosses feature packages, and a deliberate visual difference belongs in a prop there rather than in a second copy ([reference](../packages/client/ui-primitives/README.md)).
- Use CSS Modules and `clsx`; do not add a component library or Tailwind.
- Use the color roles in [Color roles](#color-roles) in feature components. Do not copy static palette values, write literal colors, or build a tint with `color-mix()` when a role exists. The ui-theme style-scale spec rejects literal colors, off-scale type, other weights, and capitals; its [exception record](../packages/client/ui-theme/tests/expected/style-scale.expected.json) pins each drawing that keeps its own values.
- Use one filled button per view. Statuses are a colored dot with neutral text; a tinted fill marks something that asks for action.
- Keep theme selectors out of feature component CSS. Light/dark overrides belong to the theme owner.
- Set type through a `--dsw-type-*` role, or a `--dsw-font-size-*` token with its `--dsw-leading-*` pair. Weights are 400, 500, and 600. Labels use sentence case.
- Keep source text, terminal output, and diff lines unwrapped when their component contract requires column preservation; use the shared scrollbar styles rather than component-specific scrollbar selectors.
- Put presentation in CSS. Inline React styles may pass component-local custom-property values but must not encode theme branches.
- Draw buttons, tabs, chips, and tags as flat fills without an edge line: quiet ones use `--dsw-control-fill` with its `-hover` and `-pressed` steps. Only an unset property and a drop area carry a dashed line.
- Keep at least 8px between a row's text and the edge of its hover or selected fill, and at least 8px between two buttons. To line row text up with a heading, pull the row out by a negative margin of the same size.
- Preserve keyboard focus visibility and reduced-motion behavior when adding transitions or hover-only controls.
- Rounded corners are circular arcs; do not set `corner-shape`.
- A declared `width` or `height` includes padding and borders: the Web shell sets `box-sizing: border-box` on every element. A component that needs the content size, such as a terminal screen, sets `content-box` itself.
- Elevated surfaces (menus, popovers, modals, panels, floating buttons, the composer) set `border: 0` and take `box-shadow: var(--dsw-elevation-panel)`, `var(--dsw-elevation-prominent)`, or the composer's `var(--dsw-elevation-soft)` (larger blur at lower alpha): the 1px stroke is the first shadow layer, and `--dsw-elevation-stroke-color` rebinds or suppresses it per surface or state. Never pair a `--dsw-alias-border-*` border with an lv/elevation shadow — the ui-theme elevation spec rejects the pairing; state-colored borders (warn panels) stay real borders.
- Existing and new dropdown, context, submenu, and selection menus use `Menu` or wrap custom content in `MenuSurface`. The material is the theme-owned `--dsw-menu-surface-fill` plus `--dsw-menu-backdrop-filter`; feature and platform CSS must not override either. The ui-theme menu spec rejects unwrapped menu/listbox renderers, material overrides, and token redefinitions. The schedule-owned `TaskMenu` and `ClockPicker` retain their existing containers and material as explicit exceptions ([owner](../packages/client/ui-schedule/README.md)).
- Modal backdrops, including settings and confirmation dialogs, paint the theme's `--dsw-scrim` once, through `--dsw-alias-bg-mask-1`, without blur. The theme sets `--dsw-mask-blur` to `none`; Desktop-owned modal overlays also leave the parent page unfiltered.
- Menu background filtering stays on an isolated layer so nested menus and fixed overlays retain their positioning and backdrop. On macOS, `MenuSurface` adds an opaque backing behind page content only within each menu’s bounds, allowing Chromium to blur content over native vibrancy; CSS anchors follow placement and size, and unmounting removes the backing. Overlays without this backing use `--dsw-specific-menu`, whose theme-owned macOS fill is 94% opaque to keep underlying text from bleeding through. Other elevated surfaces using that fill pair it with the same filter on their own isolated background when they contain fixed overlays.
- Borders and separators are 1px (`--dsw-border-width`) in `--dsw-border-subtle` between items, `-default` on controls, and `-strong` on hover. A dashed border marks an unset property or a drop area. Use at most one card level; separate list rows with a line or space.
- Clickable artifact links (markdown anchors, prose file mentions, web source and fetch links, produced-file chips, workflow member links) color through `--dsw-alias-link` at `font-weight: 500`, with no underline at rest and a dotted 3px-offset underline on hover/focus. Compact Thinking Markdown keeps tertiary text color and a resting dotted underline ([compact presentation](../packages/client/ui-primitives/README.md#rendering-agent-output)). Text-leading anchors also lead with the ui-primitives `LinkIconMedium` category glyph riding `currentColor`, which for a well-known external host is that site's own mark instead of the globe; workflow member links and image-only anchors carry no glyph, and tool-row file links keep their grey dotted affordance.

<a id="color-roles"></a>
## Color roles

Colors are tones of a few hues. Each fill has one text color made for it, and the two are always used together; `generateTheme` in [`theme-spec.ts`](../packages/client/ui-theme/src/theme-spec.ts) computes both for every theme, and `tokens.css` holds its output for the light and dark defaults.

| Fill | Text and icons | Use |
|---|---|---|
| `--dsw-accent` | `--dsw-accent-fg` | The one filled button, a switch or checkbox that is on, progress |
| `--dsw-accent-soft` | `--dsw-accent-text` | A chosen option that must stand out |
| `--dsw-state-hover`, `-pressed`, `-selected` | `--dsw-text-1` | Row, tab, and navigation states on any surface |
| `--dsw-danger-bg`, `-warn-bg`, `-success-bg`, `-info-bg` | The matching `-fg` | Notices and statuses that ask for action |
| `--dsw-danger-solid` | `--dsw-danger-solid-fg` | The confirming button of a destructive dialog |
| `--dsw-cat-<hue>-tint` | `--dsw-cat-<hue>-text` | Labels and select values in ten hues |
| `--dsw-agent-bg` | `--dsw-agent-fg` | Agent identity |

Surfaces step through tones of one neutral: `--dsw-bg-chrome` for the frame and sidebar, `--dsw-bg-canvas` for pages, `--dsw-bg-raised` for cards, `--dsw-bg-sunken` and `--dsw-bg-inset` for wells and code, and `--dsw-bg-elevated` for menus and dialogs. Text uses `--dsw-text-1` for titles, `-2` for body text and controls, `-3` for labels, and `--dsw-text-disabled`. Dots and small marks use `--dsw-<status>-dot` and `--dsw-cat-<hue>`.

<a id="corner-radii-and-settings-cards"></a>
## Corner radii and settings cards

The [Orsus unified corner-radius standard](ui-radius.md) defines the radius scale, component size mapping, circle and capsule exceptions, nested hover geometry, and settings-card fills and strokes.

## Changing the system

Add or change a shared token in the owning `ui-theme` sheet, then consume its semantic alias from feature packages. Update the owning package reference when a public styling contract changes. Visual behavior follows the [testing policy](testing.md); the [archived styling-system Agent Note](../.agents/notes/archived/process/2026-07-19-web-styling-system.md) records framework rationale.
