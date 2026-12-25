# Orsus unified corner-radius standard

English | [中文](ui-radius.zh.md)

## Summary

Choose consistent corner radii by component role and size, and align nested regions, hover fills, backgrounds, and strokes. This standard covers buttons, rows, cards, menus, dialogs, and avatars in Orsus Web and Desktop.

## Table of Contents

- [Scope and authority](#scope)
- [Select the radius](#radius-scale)
- [Reuse tokens and preserve deliberate shapes](#shapes)
- [Nested geometry and hover](#nested-hover)
- [Settings card materials](#settings-cards)
- [Apply and verify](#verification)

<a id="scope"></a>
## Scope and authority

This reference defines the Orsus Web and Desktop radius scale and its component rules. A local visual adjustment stays scoped to the named component or family and does not automatically change the global scale.

The [Web UI style reference](web-styling.md) defines general styling ownership. Shared values live in [`tokens.css`](../packages/client/ui-theme/src/styles/tokens.css). Update the theme implementation and both language versions of this standard together when changing a rule.

<a id="radius-scale"></a>
## Select the radius

H means designed outer height in CSS pixels, including borders. R means CSS `border-radius`, before the browser clamps overlapping corners. Width, label length, incidental wrapping, and content expansion do not select a larger radius.

| Role | Typical examples | Radius | Shared token |
|---|---|---|---|
| Pressable control | Buttons, icon buttons, tabs, segmented controls, chips, tags, property pills | Full | `--dsw-radius-control` |
| Small detail | Checkboxes, keycaps, inline code | R4 | `--dsw-radius-4` |
| Row | List rows, navigation rows, menu items, table cells | R6 | `--dsw-radius-6` |
| Field, tile, or card | Inputs, selects, content cards, settings cards, images | R8 | `--dsw-radius-8` |
| Enclosing surface | Panels, menus, popovers, message bubbles | R12 | `--dsw-radius-12` |
| Dialog or composer | Dialogs, approval requests, the composer | R16 | `--dsw-radius-16` |
| Circle | Avatars, status dots, unread counts | Full | `--dsw-radius-full` |

Choose a radius by the component's role. Keep the same radius when a label wraps or a card expands. At default density, `xs` buttons are H24, `sm` buttons H28, `md` buttons H32, and `lg` buttons H36, all with the control radius. A member's shape preference rebinds `--dsw-radius-control` alone, so every pressable control changes together and surfaces keep their corners.

The role-named tokens in `base.css` (`--dsw-radius-xs` through `-panel`, `-chrome`, `-dialog`, `-composer`, and `-bar`) forward to these values for existing consumers. New styles read the tokens in the table.

<a id="shapes"></a>
## Reuse tokens and preserve deliberate shapes

Reuse `ui-primitives` controls before adding feature-owned geometry. Use `box-sizing: border-box` for fixed outer dimensions. Filled, outline, ghost, loading, and disabled variants keep the same size and radius; hover, pressed, selected, and focus states do not change the radius.

Consume the tokens instead of introducing local pixel values. The [radius exception record](../packages/client/ui-theme/tests/expected/radius-exceptions.expected.json) pins each permitted file, selector, and declaration rather than exempting whole packages. A family-specific property may refer to a shared token, as `--dsl-guide-entry-radius` does. Geometry derived from a real inset may use `calc()`; it is not an additional scale step.

Every rounded surface uses the browser's circular arc. Do not set `corner-shape`: a smoothed fill and a circular outline would curve differently, and a smoothed clipping container renders its text through a mask.

Avatars and status dots are circles, and full-round tracks use `--dsw-radius-full`. A surface that holds several controls, such as a toolbar card, is an enclosing surface and does not become a capsule. Tiny drawing details, such as glyph marks or miniature tracks, may keep their own geometry; they do not justify arbitrary radii on surrounding controls.

Both the avatar container and its `img` must remain circular. Keep equal width and height on both. See [Account settings](../packages/client/ui-settings-account/README.md#use-this-package) for account avatar sizes.

Edge-to-edge docked surfaces and adjoining cells may use R0 on shared edges. A header, footer, or image flush with a card rounds only its exposed outer corners; preserve square internal joins rather than rounding every child on all four sides.

<a id="nested-hover"></a>
## Nested geometry and hover

Distinguish these three arrangements before changing a child radius:

| Arrangement | Rule | Example |
|---|---|---|
| Circular concentric inset | Inner R = max(0, outer R − inset); both arcs share a center | Menu R12, padding 4, item R6 to R8 |
| Fill flush against an enclosing edge | The enclosure owns the visible corner; clip the fill or inherit the matching corner | A split-button card with two independent hover regions |
| Separate card or form group inside another surface | Choose the child's role; do not subtract all parent padding mechanically | R8 field within an R12 panel |

Standard menus use outer R12, 4px padding, and R6 items, including command selection, task menus, and the exposed highlights in subagent and background-job menus. Tree disclosure gutters retain their indentation. Compact menus use outer R8 and 3px padding. `SegmentedControl` and `SegmentedTabs` are full-round tracks with a full-round indicator inset by 2px. Keep indicator offsets, width calculations, submenu alignment, and pointer bridges consistent when changing padding.

A single clickable surface paints hover on itself. A flush pseudo-element or overlay uses the same radius and curve as the visible enclosure. Avoid a separately rounded fill that leaves a crescent between the background and the border.

For a split guide card, put the shared radius and clipping on the outer card; give the flush inner buttons square corners. Each button may keep its own hover color, while the outer card clips both fills to one contour. Keep dropdown menus outside the clipped subtree through the existing portal. Preserve a visible keyboard focus treatment rather than clipping an external focus ring away.

```css
.entry {
  border-radius: var(--dsl-guide-entry-radius);
  overflow: hidden;
}

.main,
.trigger {
  border-radius: 0;
}
```

The enclosing guide sets `--dsl-guide-entry-radius: var(--dsw-radius-12)`. Do not give the inner buttons their own rounded ends.

<a id="settings-cards"></a>
## Settings card materials

Account profile, balance, model-provider, preset, and plugin cards share this default material. Selected, warning, error, and expanded states may use their existing semantic colors while retaining the geometry.

```css
.card {
  border-radius: var(--dsw-radius-8);
  border: var(--dsw-border-width) solid var(--dsw-alias-settings-card-stroke);
  background: var(--dsw-alias-settings-card-fill);
}
```

The theme resolves the card fill to `--dsw-alias-bg-layer-2` and the stroke to `--dsw-alias-border-l4` on `body`, where palette aliases exist. Feature styles consume these aliases in both palettes. Nested editors use the raised fill. Account links and authorization actions use the shared Button.

Flat neutral borders are `--dsw-border-width` (1px) wide; hierarchy comes from color, not width. Elevated menus, popovers, dialogs, and panels use `border: 0` with the existing `--dsw-elevation-*` material, whose shadow includes the line. Do not add a second neutral border over that stroke or add a shadow to an ordinary settings card merely to distinguish its tab. Preserve semantic state-colored borders and the existing translucent-menu backdrop behavior.

<a id="verification"></a>
## Apply and verify

1. Inspect the requested components together with their shared primitives, overlays, pseudo-elements, and sibling variants. Classify roles before replacing values; do not map every occurrence of one old radius to the same new token.
2. Change the shared owner where appropriate, then align dependent fills, child corners, clipping, and state styles. Keep independent child cards on their own tier.
3. Compare actual rendered outer size, radius, curve, fill, and stroke in light and dark themes. Inspect normal, hover, pressed/selected, disabled, and keyboard-focus states where applicable; for split buttons, hover both halves. Check a narrow layout and longer labels when they can affect the component.
4. Use the existing radius and elevation stylesheet guards and the smallest relevant browser scenario. The radius guard rejects off-scale literals and unknown tokens; it cannot determine whether a valid token is appropriate for a component or whether two rendered contours align. Confirm those visually.
5. Follow repository validation and documentation requirements for the actual diff. Update affected expectations only after confirming the intended appearance. Report the resulting rule, tested surfaces, and any unverified states; do not add tests that merely repeat CSS values for a trivial local adjustment.
