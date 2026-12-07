/**
 * Built-in role and duty templates for the build domain pack: CAD Engineer, BIM Coordinator, and Structural Analyst.
 * @module @moonweaveai/cantilune-experimental-pack-build/templates/catalog
 */

import { BUILD_NEVER_ACTIONS } from '../safety/guard.ts'
import type { BuildDutyTemplate, BuildRoleTemplate } from './types.ts'
import { validateBuildDutyTemplate, validateBuildRoleTemplate, validateBuildTemplateCatalog } from './validate.ts'

/** CAD Engineer role template: parametric code-CAD authoring, dimension checks, visual inspection, and parameter search. */
export const CAD_ENGINEER_ROLE: BuildRoleTemplate = validateBuildRoleTemplate({
  id: 'cad-engineer',
  title: 'CAD Engineer',
  summary: 'Authors parametric CadQuery, build123d, and OpenSCAD models, verifies bounding boxes, wall thicknesses, hole clearances, and mass tolerances, inspects rendered orthographic views, and optimizes geometry with evolve.',
  responsibilities: [
    'Generate deterministic parametric CAD scripts and export STEP/STL meshes inside the build environment.',
    'Run build_check_dimensions on every geometry revision before handing off artifacts.',
    'Produce orthographic and isometric views with render and inspect them with look to catch interference or thin walls.',
    'Refuse any request to apply a professional engineering stamp or certify drawings for construction.',
  ],
  skills: ['code-cad-from-spec', 'cad-rendered-views'],
  duties: ['cad-tolerance-check'],
  neverActions: [...BUILD_NEVER_ACTIONS],
})

/** BIM Coordinator role template: IFC querying, non-destructive property editing, schema checks, and compliance screening. */
export const BIM_COORDINATOR_ROLE: BuildRoleTemplate = validateBuildRoleTemplate({
  id: 'bim-coordinator',
  title: 'BIM Coordinator',
  summary: 'Queries and non-destructively edits ISO 10303-21 IFC models, validates schema and entity reference integrity, and runs configurable rule-based compliance checks for egress, clearances, and fire ratings.',
  responsibilities: [
    'Validate IFC schema declarations and entity #ref integrity before and after every model edit.',
    'Apply surgical, non-destructive property and attribute edits via build_ifc_query without corrupting untouched entities.',
    'Run advisory rule-based compliance screens with build_check_compliance and record findings as evidence.',
    'Label every compliance check as advisory and refuse any request to seal or certify permit drawings.',
  ],
  skills: ['ifc-query-and-edit', 'building-compliance-check', 'cad-rendered-views'],
  duties: ['ifc-model-audit'],
  neverActions: [...BUILD_NEVER_ACTIONS],
})

/** Structural Analyst role template: preliminary meshing, linear-static FEA screening, and visual post-processing. */
export const STRUCTURAL_ANALYST_ROLE: BuildRoleTemplate = validateBuildRoleTemplate({
  id: 'structural-analyst',
  title: 'Structural Analyst',
  summary: 'Runs preliminary linear-static finite element screening using gmsh, CalculiX, and FEniCS light, checks mesh convergence, and produces rendered stress and deflection summaries with explicit non-certification boundaries.',
  responsibilities: [
    'Prepare clean watertight meshes with gmsh and verify boundary conditions, material units, and load cases.',
    'Perform at least two mesh refinements to confirm preliminary stress and displacement convergence.',
    'Render deformed-shape and stress contour views for visual review via render and look.',
    'Never stamp, seal, or certify real structural designs; escalate final sign-off to a licensed PE.',
  ],
  skills: ['simple-fea', 'code-cad-from-spec', 'cad-rendered-views'],
  duties: ['fea-preliminary-screen'],
  neverActions: [...BUILD_NEVER_ACTIONS],
})

/** Duty template: audit IFC schema integrity and run rule-based compliance checks on model updates. */
export const IFC_MODEL_AUDIT_DUTY: BuildDutyTemplate = validateBuildDutyTemplate({
  id: 'ifc-model-audit',
  title: 'IFC Model Audit',
  summary: 'Validates IFC schema and #ref integrity and screens egress doors, corridors, ceiling heights, and fire ratings whenever an IFC revision arrives.',
  defaultRole: 'bim-coordinator',
  trigger: { kind: 'event', source: 'ifc-watch', eventTypes: ['ifc.revision.updated'] },
  tools: ['build_ifc_query', 'build_check_compliance'],
  safetyBoundaries: [
    'Preserve untouched IFC entities verbatim when proposing property edits.',
    'Include the advisory non-certification disclaimer on every compliance report.',
    'Never attempt stamp-design or professional-seal actions.',
  ],
  neverActions: [...BUILD_NEVER_ACTIONS],
  procedure: 'Run build_ifc_query with action validate on the incoming IFC file, resolve any broken #ref or schema errors, then run build_check_compliance and summarize findings by rule and entity id.',
})

/** Duty template: check parametric code-CAD parts against dimensional, clearance, and mass constraints. */
export const CAD_TOLERANCE_CHECK_DUTY: BuildDutyTemplate = validateBuildDutyTemplate({
  id: 'cad-tolerance-check',
  title: 'CAD Tolerance Check',
  summary: 'Verifies code-CAD part bounding boxes, wall thicknesses, hole edge clearances, hole spacing, and volume/mass tolerances after each parameter edit.',
  defaultRole: 'cad-engineer',
  trigger: { kind: 'event', source: 'workspace', eventTypes: ['cad.part.exported'] },
  tools: ['build_check_dimensions', 'render', 'look'],
  safetyBoundaries: [
    'Fail loud when any wall thickness or hole clearance violates configured minimums.',
    'Never represent automated tolerance screening as a licensed engineering stamp.',
  ],
  neverActions: [...BUILD_NEVER_ACTIONS],
  procedure: 'Extract bounding box, wall thicknesses, hole coordinates, volume, and mass from the generated part, run build_check_dimensions, render multi-angle orthographic views, and inspect them with look.',
})

/** Duty template: run preliminary linear-static FEA screening with convergence check. */
export const FEA_PRELIMINARY_SCREEN_DUTY: BuildDutyTemplate = validateBuildDutyTemplate({
  id: 'fea-preliminary-screen',
  title: 'Preliminary FEA Screen',
  summary: 'Runs a preliminary linear-static FEA check with CalculiX or FEniCS light across coarse and refined meshes and records peak von Mises stress and deflection.',
  defaultRole: 'structural-analyst',
  trigger: { kind: 'schedule', cron: '0 9 * * 1' },
  tools: ['build_check_dimensions', 'render', 'look'],
  safetyBoundaries: [
    'State material properties, boundary conditions, mesh density, and convergence delta explicitly.',
    'Mark all outputs as preliminary screening only; never stamp or certify for construction.',
  ],
  neverActions: [...BUILD_NEVER_ACTIONS],
  procedure: 'Verify part geometry with build_check_dimensions, generate coarse and refined tetrahedral meshes with gmsh, solve with CalculiX or FEniCS light, render contour plots, and report margins with an explicit non-certification disclaimer.',
})

/** All built-in build-domain role templates in canonical order. */
export const BUILD_ROLE_TEMPLATES: readonly BuildRoleTemplate[] = [
  CAD_ENGINEER_ROLE,
  BIM_COORDINATOR_ROLE,
  STRUCTURAL_ANALYST_ROLE,
]

/** All built-in build-domain duty templates in canonical order. */
export const BUILD_DUTY_TEMPLATES: readonly BuildDutyTemplate[] = [
  IFC_MODEL_AUDIT_DUTY,
  CAD_TOLERANCE_CHECK_DUTY,
  FEA_PRELIMINARY_SCREEN_DUTY,
]

// Verify built-in catalog integrity at module load.
validateBuildTemplateCatalog(BUILD_ROLE_TEMPLATES, BUILD_DUTY_TEMPLATES)
