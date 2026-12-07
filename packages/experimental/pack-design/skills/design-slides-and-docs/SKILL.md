---
name: design-slides-and-docs
description: Apply design-system tokens, typographic hierarchy, contrast checks, and visual inspection to slide decks and formatted documents using the Office skills (office-pptx, office-docx, office-render). Load when designing presentations, pitch decks, reports, or executive documents.
---

# Slide and document design with Office skills

Combine the Design pack's token, contrast, and visual-critique workflow with `@moonweaveai/cantilune-skill-office` to produce cohesive, visually verified slide decks (`.pptx`) and documents (`.docx` / PDF).

## 1. Establish the visual system first

1. Load the appropriate Office authoring skill (`skill("office")` -> `skill("office-pptx")` for decks or `skill("office-docx")` for documents) alongside this skill.
2. Define or load a DTCG token palette (`surface.canvas`, `surface.card`, `text.primary`, `text.muted`, `accent.primary`, `accent.secondary`, and a typography scale) and validate it with `design_tokens_validate`.
3. Run `design_contrast_check` on every slide/page foreground-background pair. For projected slides, require WCAG 2.1 AA (`>= 4.5:1` for body text, `>= 3.0:1` for large titles `>= 24pt` and chart labels) and APCA `Lc >= 60` for body copy so colors survive dim rooms and low-contrast projectors.

## 2. Design clean layouts and charts

1. Enforce one clear message per slide: concise headline stating the takeaway, generous outer margins (`>= 0.6in` on 16:9 slides), at most two content columns, and consistent alignment guides across every slide.
2. Limit body text density; convert dense prose into structured callouts, tables, or rendered charts/diagrams (`render` to crisp SVG/PNG using the same palette tokens).
3. For long documents (`.docx`), establish an explicit typographic hierarchy (Title, H1, H2, H3, Body, Caption, Table Header) with consistent spacing before/after paragraphs and clear page breaks so tables and figures never orphan from their captions.

## 3. Render every page and visually inspect

1. Load `skill("office-render")` (or render exported PDF pages with `render`) to convert every slide or document page to PNG previews.
2. Inspect every rendered slide/page with `look`. Check for text overflow, clipped chart labels, colliding boxes, uneven margins, weak contrast, or broken font fallbacks.
3. Fix layout or styling issues in the generator script, re-render, and re-inspect with `look` until every page passes cleanly.

## 4. Deliver

- Deliver the final `.pptx` / `.docx` (and exported PDF when requested via `skill("office-export-pdf")`), remove temporary preview directories after inspection, and summarize the visual checks performed.
