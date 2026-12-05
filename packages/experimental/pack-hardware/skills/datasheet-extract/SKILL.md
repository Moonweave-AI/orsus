---
name: datasheet-extract
description: Extract pinouts, absolute maximum and recommended electrical ratings, timing tables, and register bitfield maps from S2-10 parsed component datasheets, emitting validated JSON and a C register header with every value linked to its source page in ctx.evidence. Use when bringing up a new IC, writing peripheral drivers, or verifying board electrical margins.
---

# Datasheet extraction and register header generation

1. Parse the component datasheet PDF with the S2-10 document parser (`parse_document` from `env-docparse-*`) to obtain `document.md` and its SHA-256 `contentHash`, preserving page markers (`<!-- page: N -->` or `[Page N]`).
2. Run `parseDatasheetMarkdown` on the parsed Markdown to extract:
   - Pinout tables (pin number/ball, signal name, normalized direction, description)
   - Absolute Maximum Ratings and Recommended Operating Conditions (symbol, min/typ/max, unit, conditions)
   - Timing Characteristics (normalized to nanoseconds where time-valued)
   - Register definitions and non-overlapping bitfield maps (offset, width, reset value, `[msb:lsb]`, access mode)
3. Verify that every extracted entry carries a valid `evidence` locator (`sourceFile`, `contentHash`, one-based `page`, `section`, `excerpt`), and commit those locators to `ctx.evidence` via `recordDatasheetEvidence`.
4. Generate the peripheral C header with `generateRegisterHeader`, verifying `_OFFSET`, `_RESET`, `_POS`, `_WIDTH`, `_MASK`, `_GET`, and `_SET` macros against the datasheet bit ranges and keeping source page comments intact.
5. Never invent missing offsets, reset values, or ratings; flag omissions explicitly and cite the inspected page numbers.
