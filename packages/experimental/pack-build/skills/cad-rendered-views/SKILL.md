---
name: cad-rendered-views
description: Render orthographic, isometric, and section views of CAD and BIM models using headless FreeCAD, OpenSCAD, or Blender and inspect them with render and look. Use when visually verifying geometry, clearances, or assemblies.
---

# Rendered views for CAD and BIM inspection

## Workflow

1. **Select the headless renderer.** Use OpenSCAD (`openscad -o view.png --camera=...`), FreeCAD headless (`freecadcmd`), or Blender headless (`blender -b --python render_views.py`) inside the build environment to produce clean orthographic (front, top, right) and isometric PNG views of STEP, STL, or IFC-derived meshes.
2. **Render companion diagrams when helpful.** Use `render` to generate dimension summary charts, tolerance tables, or section callout diagrams as PNG or SVG attachments.
3. **Inspect every generated view with `look`.** Call `look` on each rendered PNG to verify silhouette accuracy, hole alignment, wall continuity, and absence of self-intersections or floating fragments.
4. **Iterate on defects.** Whenever `look` reveals a visual discrepancy, adjust the parametric CAD script or IFC properties, re-verify with `build_check_dimensions` or `build_check_compliance`, and re-render until visuals and numeric checks agree.
