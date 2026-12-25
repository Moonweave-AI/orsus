# UI v2 design showcase

Static reference site for the organization system UI. It is a design reference, not product code; the product has not been refactored to it yet.

- Open `index.html` through any static server, for example `python3 -m http.server 8801` in this directory, then visit `http://localhost:8801/index.html#/principles`.
- `DESIGN-RULES.md` holds the binding rules: real Orsus tokens only, flat surfaces, one type scale, one icon set.
- `dsw/` is copied unchanged from `packages/client/ui-theme/src/styles`; refresh it from there when the theme changes. `dsx.css` adds only type roles, per-Space accent presets and flat layout primitives.
- `RESEARCH-DOSSIER.md` is the design research; claims tagged [K] were not verified.
- A hosted private copy exists as a Claude artifact; its routes use `#v-<id>` instead of `#/<id>`.
