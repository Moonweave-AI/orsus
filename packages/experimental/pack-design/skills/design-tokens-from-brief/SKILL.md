---
name: design-tokens-from-brief
description: Derive a W3C DTCG design token system from a product or brand brief, verify alias integrity and WCAG/APCA contrast, and export CSS custom properties and JSON. Load when creating or refactoring color, typography, spacing, radius, elevation, or motion tokens.
---

# Design tokens from a brief

Translate a design brief into a validated W3C Design Tokens Community Group (DTCG) token tree with semantic aliases, verified contrast pairs, and deterministic exports.

## 1. Structure three token layers

1. **Primitive tokens** (`color.*`, `dimension.*`, `font.*`, `duration.*`, `easing.*`): raw scale values with explicit DTCG `$type` and `$value`. Never bind components directly to raw primitives when a semantic role applies.
2. **Semantic tokens** (`surface.*`, `text.*`, `border.*`, `accent.*`, `status.*`): DTCG aliases (for example, `"{color.neutral.900}"`) that map primitives to UI intent. Separate light and dark themes cleanly when both are requested.
3. **Component tokens** (optional, when the brief names specific surfaces): reference semantic tokens rather than raw hex values.

## 2. Validate DTCG schema and aliases

1. Call `design_tokens_validate` on the JSON document with `exportFormat: "both"` (or `"css"` / `"json"` as requested).
2. Fix every reported error: invalid token names (leading `$`, `.`, `{`, `}`), missing `$type`, malformed values, unresolved aliases, or alias cycles.
3. Confirm every group inherits or declares `$type` consistently and that `$description` documents usage constraints on semantic tokens.

## 3. Verify WCAG 2.1 and APCA contrast

1. Extract every foreground/background pair implied by the semantic tokens (`text.primary` on `surface.default`, `text.secondary` on `surface.subtle`, `text.onAccent` on `accent.primary`, focus rings and borders on surfaces, and status badges).
2. Call `design_contrast_check` on the complete pair list.
3. Adjust primitive lightness stops until every body-text pair meets at least WCAG 2.1 AA (`4.5:1`) and APCA `Lc >= 60`, large headings meet `3.0:1` (`Lc >= 45`), and interactive UI boundaries meet `3.0:1`. Re-run both `design_tokens_validate` and `design_contrast_check` after any palette edit.

## 4. Export and deliver

- Deliver the validated DTCG JSON source, the generated CSS custom properties file, and a short contrast verification table listing each semantic pair with its WCAG ratio and APCA Lc score.
- Syncing tokens to a shared Penpot or Figma library triggers the sensitive `publish` action class; stage local files first and wait for owner approval before publishing externally.
