---
name: design-svg-icon-set
description: Author, check, and optimize a coherent SVG icon set with consistent viewBox, stroke geometry, currentColor inheritance, SVGO hygiene, and contact-sheet visual review. Load when designing or auditing UI icons, pictograms, or vector symbols.
---

# SVG icon set

Produce a crisp, uniform, lightweight SVG icon set ready for production UI components and design libraries.

## 1. Lock the icon grid specification

1. Pick one optical grid for the entire set (default `viewBox="0 0 24 24"` with a `2px` live-area padding leaving a `20x20` optical frame; use `16x16` only for compact toolbar sets).
2. Standardize geometry across every icon: uniform `stroke-width` (typically `1.75` or `2`), consistent `stroke-linecap` (`round` or `butt`), consistent `stroke-linejoin` (`round` or `miter`), and matching corner radii.
3. Use `currentColor` for foreground strokes and fills so icons inherit theme tokens cleanly; reserve hardcoded colors only for explicit multi-tone brand marks.

## 2. Author and check every SVG

1. Write clean, minimal path and primitive geometry (`<path>`, `<circle>`, `<rect>`, `<line>`, `<polyline>`) snapped to whole or half pixels on the grid.
2. Call `design_svg_check` on each SVG with `requireCurrentColor: true` (for monochrome UI icons) and `expectedViewBox: "0 0 24 24"` (or the chosen grid).
3. Eliminate every reported issue: missing or malformed `viewBox`, mismatched `width`/`height` aspect ratio, excessive node count, embedded scripts or event handlers, external image references, or Inkscape/editor metadata bloat.
4. When SVGO is available in the environment, run `npx svgo` with `removeViewBox: false` so `viewBox` is preserved while redundant attributes and precision noise are stripped.

## 3. Visually inspect the full set together

1. Place all icons into a simple HTML contact sheet at both `1x` (`24px`) and `2x` (`48px`) sizes on light and dark token surfaces.
2. Render the contact sheet with `render` and inspect it with `look` to confirm equal optical weight, clear silhouette at small sizes, and alignment consistency across siblings.
3. Deliver the individual `.svg` files plus a concise manifest listing icon names, `viewBox`, and `design_svg_check` status.
