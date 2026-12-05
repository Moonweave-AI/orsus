---
name: design-html-prototype-critique
description: Build a self-contained HTML/CSS prototype backed by design tokens, render desktop and mobile screenshots with render, inspect them with look, and iterate against a concrete visual critique. Load when prototyping UI flows, landing pages, or layout explorations.
---

# HTML prototype with screenshot critique

Build a clean, token-driven HTML prototype, inspect real rendered pixels through `render` and `look`, and resolve layout or hierarchy defects before presenting the work.

## 1. Ground the prototype in tokens

1. Start from validated CSS custom properties exported by `design_tokens_validate`. Avoid ad-hoc inline colors or arbitrary pixel sizes that contradict the token scale.
2. Keep the HTML self-contained (inline `<style>` with `:root` tokens and system/installed font stacks such as Inter, Liberation Sans, or Noto Sans) so it renders deterministically in headless Chromium without external network requests.
3. Use realistic domain copy, realistic numbers, and explicit interactive states (default, hover/focus ring, active, empty, or error state when relevant to the brief).

## 2. Render across viewports and inspect pixels

1. Call `render` on the HTML prototype at desktop width (for example, `1280x800`) and, for responsive layouts, a mobile width (for example, `390x844`).
2. Call `look` on every rendered screenshot. Do not judge layout quality from HTML source alone.
3. Run `design_contrast_check` on all key foreground/background combinations used in the prototype.

## 3. Run a structured visual critique

Check and log concrete observations across five criteria:
- **Visual hierarchy**: primary action and page title read first; secondary metadata recedes cleanly.
- **Alignment and spacing**: consistent baseline grid, balanced padding, no unintentional wrapping or awkward orphans.
- **Overflow and clipping**: zero horizontal scrollbars, zero clipped labels, zero overlapping controls at both desktop and mobile widths.
- **Typography and contrast**: readable line length (`45-75` characters for prose), clear scale steps, verified WCAG/APCA contrast.
- **Interactive affordance**: buttons, links, inputs, and active navigation states are immediately distinguishable from static text.

## 4. Iterate and report

1. Fix every defect found in the critique, re-render with `render`, and re-inspect with `look` until no clipping, overlap, or contrast failure remains.
2. Summarize the concrete changes made between iterations and cite the verified contrast numbers alongside the final HTML file.
