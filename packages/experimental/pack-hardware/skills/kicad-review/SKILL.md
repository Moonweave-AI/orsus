---
name: kicad-review
description: Run and analyze KiCad CLI ERC and DRC JSON reports with exact millimeter coordinates, net names, and severities, and validate Gerber fabrication layer sets and CSV bills of materials. Use when reviewing schematics, PCB layouts, or release packages before fabrication.
---

# KiCad ERC, DRC, Gerber, and BOM review

1. Export structured JSON reports with `kicad-cli sch erc --format json` and `kicad-cli pcb drc --format json` inside the virtual hardware environment.
2. Parse both reports with `parseKicadErcReport` and `parseKicadDrcReport`. Summarize every error and warning with its rule name, severity, exact `(xMm, yMm)` millimeter coordinates, implicated component references, and affected nets.
3. Verify zero ERC/DRC errors before generating manufacturing outputs; call out unconnected items and schematic parity mismatches separately.
4. Export Gerbers and Excellon drill files, then run `validateGerberSet` against the configured required fabrication layers (`F.Cu`, `B.Cu`, `F.Mask`, `B.Mask`, `F.SilkS`, `Edge.Cuts`, `Drill` by default, plus inner copper layers for 4+ layer boards).
5. Export the CSV BOM and run `validateBomCsv` to confirm every populated part has a value and footprint, no reference designator is duplicated, and declared quantities match listed references.
