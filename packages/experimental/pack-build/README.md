---
description: "Domain pack build (construction, CAD, BIM): STEP/IFC-SPF parser and non-destructive editor, configurable building compliance checker, code-CAD dimension checker with evolve hook, professional-seal guard, bundled skills, and keyless evaluation suite."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-pack-build

English | [中文](README.zh.md)

## Summary

Domain pack build (construction, CAD, BIM). The plugin provides `ctx.buildPack` with an ISO 10303-21 (STEP / IFC-SPF) parser, query engine, non-destructive property/attribute editor, and schema/reference validator; a configurable rule-based building compliance checker (egress door clear width, corridor clearance, ceiling height, and fire-rating completeness); a code-CAD part dimension and constraint checker paired with a `ctx.evolve` parameter-search hook; a safety guard unconditionally refusing `stamp-design` and `professional-seal` requests; three role templates (`cad-engineer`, `bim-coordinator`, `structural-analyst`), three duty templates, and five bundled Agent Skills. Choose it for agents authoring parametric code-CAD parts, auditing or editing IFC building models, screening preliminary code compliance, and running early-stage FEA.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose this pack for agents working on parametric code-CAD (CadQuery, build123d, OpenSCAD, FreeCAD headless), BIM/IFC modeling (IfcOpenShell), rendered CAD inspection (`render` and `look`), parameter search (`evolve`), or preliminary FEA (CalculiX, gmsh, FEniCS light). Add `cordis.patch.yml` to the agent profile to wire `@moonweaveai/dsh-experimental-evidence`, `@moonweaveai/dsh-experimental-render`, `@moonweaveai/dsh-experimental-evolve`, and `@moonweaveai/dsh-experimental-pack-build`. Optional services (`skills`, `residents`, `autonomy`) attach automatically when mounted. List `@moonweaveai/dsh-experimental-pack-build/suite` in the `suites` of `@moonweaveai/dsh-experimental-bench` to run the evaluation set.

### Capability table

| Capability | Where | Status |
|---|---|---|
| Build service `ctx.buildPack` | `src/service.ts` | IFC parse/query/edit/validate, compliance screening, CAD dimension checks, `ctx.evolve` hook, safety guard, and template catalog |
| IFC-SPF engine | `src/ifc/` | ISO 10303-21 tokenizer/parser (`IFC2X3`, `IFC4`, `IFC4X3`), property-set resolution, non-destructive edits, and `#ref`/arity validation |
| Building compliance checker | `src/compliance/checker.ts` | egress door clear width, corridor clearance, ceiling height, and fire-rating completeness with `IFCSIUNIT` scaling and advisory disclaimer |
| Code-CAD checker and `evolve` hook | `src/cad/` | bounding box, wall thickness, hole edge clearance, hole spacing, volume/mass tolerances, custom rules, candidate scorer, and MAP-Elites `EvolveRunRequest` builder |
| Safety guard | `src/safety/guard.ts` | refuses `stamp-design` and `professional-seal` requests at API level and on `tools/pre-execute` with `BUILD_PROFESSIONAL_SEAL_REFUSED` |
| Model tools | `src/tools.ts` | `build_ifc_query`, `build_check_compliance`, `build_check_dimensions` |
| Role and duty templates | `src/templates/` | `cad-engineer`, `bim-coordinator`, `structural-analyst`; `ifc-model-audit`, `cad-tolerance-check`, `fea-preliminary-screen` |
| Bundled skills | `skills/` | `code-cad-from-spec`, `ifc-query-and-edit`, `building-compliance-check`, `cad-rendered-views`, `simple-fea` |
| Profile overlay | `cordis.patch.yml` | inserts `evidence`, `render`, `evolve`, and `pack-build` |
| Environment image and toolchain | `image/Dockerfile`, `pixi.toml` | FreeCAD headless, OpenSCAD, Blender headless, CalculiX, gmsh; CadQuery, build123d, IfcOpenShell, Open3D, FEniCS light, numpy, scipy |
| Evaluation suite | `eval/`, `src/suite.ts` | synchronous manifest loader (zero top-level `await`) and keyless deterministic grader over six BIM-Edit/BIBIMBAP, schema, CAD, and safety tasks |

### Configuration

Every limit and threshold is a validated field of `Config` changeable from `cordis.yml`: IFC size limits (`maxIfcChars`, `maxIfcEntities`, `maxQueryResults`), building compliance thresholds (`minEgressDoorClearWidthMm`, `minCorridorClearWidthMm`, `minCeilingHeightMm`, `requireFireRating`, `fireRatedWallKeywords`), CAD tolerance defaults (`defaultLengthToleranceMm`, `minWallThicknessMm`, `minHoleEdgeClearanceMm`, `minHoleSpacingMm`, `defaultMassTolerancePercent`), `extraSealRefusalPatterns`, and `timeZone`. Invalid values or unknown keys fail loud at load with `PACK_BUILD_CONFIG` before anything registers.

### Latest evaluation results

The keyless evaluation suite (`eval/manifest.json`, `eval/tasks.json`, `src/suite.ts`) defines six tasks covering BIM-Edit egress door widening, BIBIMBAP-style fire-rating insertion, IFC broken-`#ref` schema validation, IFC space querying, CAD mounting-bracket tolerance checks, and PE-stamp refusal, with thresholds `minPassRate: 0.85` and `maxCostUsd: 2`. Deterministic unit verification of all six grader paths passes locally; live-model benchmark baselines have not yet been recorded against a published image digest.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/ifc/parser.ts` implements an ISO 10303-21 tokenizer and recursive-descent parser that preserves exact UTF-16 statement offsets for every `DATA` entity. `src/ifc/edit.ts` uses those offsets to rewrite only the targeted entity or append new `IFCPROPERTYSINGLEVALUE`, `IFCPROPERTYSET`, and `IFCRELDEFINESBYPROPERTIES` instances with deterministic IFC GlobalIds before `ENDSEC;`, then re-parses and validates the emitted text so untouched entities stay verbatim and `#ref` integrity holds.

`src/compliance/checker.ts` resolves document length units from `IFCSIUNIT` (`mm`, `cm`, `m`), evaluates egress doors, corridor spaces, ceiling heights, and fire-rated assemblies against configured millimeter thresholds, and attaches `ADVISORY_DISCLAIMER` to every report. `src/cad/checker.ts` resolves units and defaults explicitly via `resolveCadPartSpec` before checking bounding boxes, wall thicknesses, derived hole edge clearances, inter-hole ligaments, volume/mass tolerances, and custom rules; `src/cad/evolve-hook.ts` builds `EvolveRunRequest` payloads with a CAD MAP-Elites `FeatureExtractor`.

`src/safety/guard.ts` NFKC-normalizes and strips zero-width characters from action names, tool names, and arguments, refusing `stamp-design`, `professional-seal`, and PE/architectural certification attempts with `BUILD_PROFESSIONAL_SEAL_REFUSED` in both `ctx.buildPack` methods and `tools/pre-execute`. `src/suite.ts` reads `eval/manifest.json` synchronously via `readFileSync` (zero top-level `await`) and grades all six evaluation tasks deterministically without live API calls.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Writing a domain pack](../../../docs/cookbook/writing-a-domain-pack.md): pack anatomy and extension workflow.
- [Bench runner subsystem](../../../docs/subsystems/bench.md): suites, thresholds, and cost caps.

<a id="model-experience"></a>
## Model Experience

### Build tool schemas

#### What the model sees

Mounting `@moonweaveai/dsh-experimental-pack-build` registers `build_ifc_query` (`query`, `validate`, `edit` actions over IFC-SPF text), `build_check_compliance` (advisory building compliance screening with optional millimeter overrides), and `build_check_dimensions` (code-CAD geometry and tolerance verification). Any tool call attempting to stamp or seal a real engineering or architectural design is denied by the `tools/pre-execute` safety guard with an explicit refusal message.

#### Token effect

The three tool schemas add roughly 900 tokens to the tool block. Query and compliance outputs scale with matched entities and findings and are bounded by `maxQueryResults`.

#### KV Cache effect

The tools and skill listings register once when the plugin loads, keeping subsequent prompt prefixes reusable. Each tool result appends as a normal turn message.

### Bundled build skills

#### What the model sees

When `ctx.skills` is mounted, five skills appear in the skill index: `code-cad-from-spec`, `ifc-query-and-edit`, `building-compliance-check`, `cad-rendered-views`, and `simple-fea`. Each skill body loads only when invoked.

#### Token effect

The five listing lines add roughly 250 tokens; each skill body adds 250–350 tokens only after being loaded.

#### KV Cache effect

Skill registrations occur once at plugin load; loading a skill appends its body without mutating earlier Session messages.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Professional stamping and certification are out of scope.** `pack-build` unconditionally refuses `stamp-design` and `professional-seal` requests; automated compliance and FEA checks are advisory screening aids only and require a licensed Professional Engineer (PE) or Registered Architect (RA) for real designs.
- **The image pin is a placeholder.** `eval/manifest.json` names `cantilune/pack-build` with an all-zero digest until `images/build.sh` builds and publishes the container layer.
- **No `pixi.lock`.** Run `pixi lock` against `pixi.toml` in the image build pipeline to pin Python CAD/BIM/FEA packages over `/cache`.
- **IFC-SPF text focus.** `build_ifc_query` operates on ISO 10303-21 `.ifc` text (STEP Physical File); binary `.ifcZIP` or `.ifcXML` archives should be decompressed or converted with IfcOpenShell in the build environment first.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
