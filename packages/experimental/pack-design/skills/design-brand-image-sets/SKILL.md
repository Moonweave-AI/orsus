---
name: design-brand-image-sets
description: Generate and curate a visually coherent brand image set anchored to design tokens using image_generate, image_edit, and look visual checks. Load when creating hero illustrations, product photography, marketing visuals, or multi-asset brand imagery.
---

# Brand-consistent image sets

Produce a cohesive set of images whose palette, lighting, framing, and subject treatment stay consistent across every asset in the series.

## 1. Lock the brand visual brief

1. Read the project's DTCG tokens (or run `design_tokens_validate` on the active token file) and extract the primary, surface, accent, and neutral hex values.
2. Define a short reusable style anchor block shared verbatim across every generation prompt: medium/rendering style, camera or projection angle, lighting direction, background treatment, exact color hex palette, and forbidden artifacts (for example, no stray text, watermarks, or off-palette gradients).
3. Plan the full asset list before generating the first image: filename, aspect ratio, focal subject, safe text-overlay zone, and how the image pairs with adjacent cards or slides.

## 2. Generate the anchor image first

1. Call `image_generate` for the primary hero or anchor asset using the locked style anchor block.
2. Inspect the output with `look`. Verify subject accuracy, framing, palette fidelity, and clean edges before generating sibling assets.
3. If the anchor misses composition or tone, refine once with `image_edit` rather than branching unrelated prompts.

## 3. Derive sibling assets and verify coherence

1. Generate each remaining asset in the set with the same style anchor block, or use `image_edit` with the approved anchor as style reference when the provider supports reference editing.
2. Inspect every generated image with `look`. When assets appear together (cards, onboarding steps, or slide decks), compose a quick HTML contact sheet, render it with `render`, and inspect the combined grid with `look` to catch drift in stroke weight, contrast, or color temperature.
3. Check any text-overlay zone with `design_contrast_check` against the sampled background luminance so overlaid headlines stay legible at WCAG 2.1 AA or higher.

## 4. Deliver

- Record the exact prompt, seed (when supported), dimensions, and token references alongside the delivered image files.
- Publishing assets to a shared Penpot or Figma library is a sensitive `publish` action and requires explicit human approval; keep local workspace exports ready for review first.
