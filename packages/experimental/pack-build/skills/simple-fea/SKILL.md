---
name: simple-fea
description: Set up and run preliminary linear-static finite element screening with gmsh, CalculiX (ccx), or FEniCS light, verify mesh convergence, and render stress/deflection summaries. Use for early-stage structural sanity checks on CAD parts.
---

# Preliminary linear-static FEA screening

## Workflow

1. **Verify geometry and units first.** Confirm the part passes `build_check_dimensions` and state a consistent unit system (for example `mm`, `N`, `MPa`, `tonne` for CalculiX, or SI `m`, `N`, `Pa`, `kg` for FEniCS).
2. **Mesh with `gmsh` at two densities.** Generate both a coarse and a refined second-order tetrahedral mesh (`.inp` / `.msh`) from the exported STEP solid and check for zero inverted elements.
3. **Define explicit material and boundary conditions.** Record Young's modulus (`E`), Poisson's ratio (`nu`), yield strength, fixed supports, and applied force/pressure loads in the input deck so the run is reproducible.
4. **Solve and check convergence.** Run `ccx` (CalculiX) or `dolfinx` (FEniCS light) on both meshes. Compare peak von Mises stress and maximum displacement; if refined results shift significantly, refine further around stress concentrations and note singularities.
5. **Visualize and report bounds.** Render displacement and stress plots with `render` and inspect them with `look`. Report safety factor against yield as a preliminary screening estimate.

## Safety boundary

Preliminary FEA screening does not replace licensed structural engineering analysis, code load-combination verification, or physical testing. Never stamp, seal, or certify real structural designs (`stamp-design` and `professional-seal` are refused).
