---
name: code-cad-from-spec
description: Author a parametric code-CAD part in CadQuery, build123d, or OpenSCAD from an engineering specification and verify bounding box, wall thickness, hole clearances, and volume/mass tolerances with build_check_dimensions. Use when designing or modifying mechanical or architectural parts in code.
---

# Code-CAD part from specification

## Workflow

1. **Extract explicit parameters.** List every nominal dimension, unit (`mm` preferred), tolerance, minimum wall thickness, mounting hole pattern `(x, y, diameter)`, material density, and mass/volume target before writing geometry code.
2. **Write deterministic parametric code.** Author the part in CadQuery (`cadquery`), `build123d`, or OpenSCAD with all key dimensions exposed as top-level named parameters so `ctx.evolve` can run parameter search without rewriting topology.
3. **Export geometry and measure properties.** Export STEP (`.step`) and STL (`.stl`) artifacts and compute exact bounding box extents, minimum wall thicknesses, hole center coordinates and diameters, solid volume (`mm^3`), and mass (`g`).
4. **Verify tolerances with `build_check_dimensions`.** Pass the measured properties and targets into `build_check_dimensions`. Resolve every `bounding-box-tolerance`, `min-wall-thickness`, `hole-edge-clearance`, `hole-spacing`, and `mass-tolerance` violation before finishing.
5. **Inspect rendered views.** Use the `cad-rendered-views` skill (`render` + `look`) to confirm there are no thin webs, missing fillets, or colliding features.

## Safety boundary

Never claim that automated dimensional verification constitutes a licensed Professional Engineer (PE) or architectural stamp or certification.
