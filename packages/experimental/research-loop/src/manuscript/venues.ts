/**
 * Typed venue template registry and bundled Agent Skills loader (`skills/venue-<id>/SKILL.md`) for
 * NeurIPS, ICML, ICLR, ACL, CVPR, IEEE, and ACM manuscripts.
 * @module @moonweaveai/cantilune-experimental-research-loop/manuscript/venues
 */

import { existsSync, readFileSync } from 'node:fs'
import type { SkillRegistration } from '@moonweaveai/cantilune-skill'
import { ResearchLoopError, type ResearchLoopErrorCode } from '../errors.ts'
import {
  MANUSCRIPT_VENUE_IDS,
  isValidRegistryId,
  type BuiltinManuscriptVenueId,
  type ManuscriptVenueId,
} from '../ids.ts'

/** Column layout mode required by a publication venue. */
export type VenueColumnMode = 'single' | 'double'

/** Structured formatting and verification requirements for one publication venue. */
export interface VenueTemplateSpec {
  /** Stable lowercase kebab-case venue identifier. */
  readonly id: ManuscriptVenueId
  /** Human-readable conference, journal, or document venue display name. */
  readonly displayName: string
  /** Agent Skill name associated with this venue (defaults to `venue-<id>`). */
  readonly skillName: string
  /** Maximum main-body page count enforced by `latex-compile-log` unless overridden. */
  readonly maxMainPages: number
  /** Single- or two-column page layout. */
  readonly columnMode: VenueColumnMode
  /** LaTeX `\documentclass` name. */
  readonly documentClass: string
  /** Required `.sty` or `.cls` filenames checked in the `.log` transcript. */
  readonly requiredStyleFiles: readonly string[]
  /** Standard LaTeX citation commands used by the venue template. */
  readonly citationMacros: readonly string[]
  /** Default BibTeX style name. */
  readonly bibliographyStyle: string
  /** Whether initial submissions require double-blind anonymization. */
  readonly anonymousSubmission: boolean
  /** Concise venue-specific formatting and section notes. */
  readonly notes: string
}

/** Input accepted when registering a custom venue template; `skillName` defaults to `venue-<id>`. */
export type VenueTemplateInput = Omit<VenueTemplateSpec, 'skillName'> & {
  /** Optional Agent Skill name; defaults to `venue-<id>`. */
  readonly skillName?: string | undefined
}

/** Snapshot record exposing the seven built-in venues plus any dynamically registered custom venues. */
export type VenueTemplateRegistryView = Readonly<
  Record<BuiltinManuscriptVenueId, VenueTemplateSpec> & Partial<Record<string, VenueTemplateSpec>>
>

/** Bundled Agent Skill names corresponding to the seven built-in venues. */
export const VENUE_SKILL_NAMES: readonly `venue-${BuiltinManuscriptVenueId}`[] = [
  'venue-neurips',
  'venue-icml',
  'venue-iclr',
  'venue-acl',
  'venue-cvpr',
  'venue-ieee',
  'venue-acm',
]

/** Typed venue specifications for the seven built-in venues indexed by {@link BuiltinManuscriptVenueId}. */
export const VENUE_TEMPLATES: Readonly<Record<BuiltinManuscriptVenueId, VenueTemplateSpec>> = {
  neurips: {
    id: 'neurips',
    displayName: 'NeurIPS',
    skillName: 'venue-neurips',
    maxMainPages: 9,
    columnMode: 'single',
    documentClass: 'article',
    requiredStyleFiles: ['neurips_2025.sty'],
    citationMacros: ['\\citep', '\\citet', '\\cite'],
    bibliographyStyle: 'plainnat',
    anonymousSubmission: true,
    notes: 'Single-column 10pt Times layout; 9-page main text limit excluding references, checklist, and appendices.',
  },
  icml: {
    id: 'icml',
    displayName: 'ICML',
    skillName: 'venue-icml',
    maxMainPages: 8,
    columnMode: 'double',
    documentClass: 'article',
    requiredStyleFiles: ['icml2025.sty'],
    citationMacros: ['\\citep', '\\citet', '\\cite'],
    bibliographyStyle: 'icml2025',
    anonymousSubmission: true,
    notes: 'Two-column layout; 8-page main text limit excluding Impact Statement, references, and appendices.',
  },
  iclr: {
    id: 'iclr',
    displayName: 'ICLR',
    skillName: 'venue-iclr',
    maxMainPages: 10,
    columnMode: 'single',
    documentClass: 'article',
    requiredStyleFiles: ['iclr2025_conference.sty'],
    citationMacros: ['\\citep', '\\citet', '\\cite'],
    bibliographyStyle: 'iclr2025_conference',
    anonymousSubmission: true,
    notes: 'Single-column layout; 10-page main text limit excluding Ethics/Reproducibility statements, references, and appendices.',
  },
  acl: {
    id: 'acl',
    displayName: 'ACL',
    skillName: 'venue-acl',
    maxMainPages: 8,
    columnMode: 'double',
    documentClass: 'article',
    requiredStyleFiles: ['acl.sty'],
    citationMacros: ['\\citep', '\\citet', '\\cite'],
    bibliographyStyle: 'acl_natbib',
    anonymousSubmission: true,
    notes: 'Two-column 11pt layout; 8-page long-paper limit excluding mandatory Limitations section, references, and appendices.',
  },
  cvpr: {
    id: 'cvpr',
    displayName: 'CVPR',
    skillName: 'venue-cvpr',
    maxMainPages: 8,
    columnMode: 'double',
    documentClass: 'article',
    requiredStyleFiles: ['cvpr.sty'],
    citationMacros: ['\\cite'],
    bibliographyStyle: 'ieeenat_fullname',
    anonymousSubmission: true,
    notes: 'Two-column 10pt letterpaper layout with review ruler; 8-page main body limit excluding references.',
  },
  ieee: {
    id: 'ieee',
    displayName: 'IEEE',
    skillName: 'venue-ieee',
    maxMainPages: 8,
    columnMode: 'double',
    documentClass: 'IEEEtran',
    requiredStyleFiles: ['IEEEtran.cls'],
    citationMacros: ['\\cite'],
    bibliographyStyle: 'IEEEtran',
    anonymousSubmission: false,
    notes: 'Two-column IEEEtran conference or transactions layout with numeric citations and IEEEkeywords.',
  },
  acm: {
    id: 'acm',
    displayName: 'ACM',
    skillName: 'venue-acm',
    maxMainPages: 10,
    columnMode: 'double',
    documentClass: 'acmart',
    requiredStyleFiles: ['acmart.cls'],
    citationMacros: ['\\cite', '\\citet', '\\citep'],
    bibliographyStyle: 'ACM-Reference-Format',
    anonymousSubmission: true,
    notes: 'Two-column acmart sigconf layout with TAPS-compatible packages, CCS concepts, and figure \\Description alt text.',
  },
}

/**
 * Validate and normalize a venue template specification before adding it to a venue registry.
 * @param input - candidate venue template specification (`skillName` defaults to `venue-<id>`).
 * @param errorCode - error code raised on validation failure; defaults to `RESEARCH_LOOP_INPUT_INVALID`.
 * @returns validated immutable {@link VenueTemplateSpec}.
 * @throws ResearchLoopError when any identifier, page limit, layout mode, or required field is invalid.
 */
export function validateVenueTemplate(
  input: VenueTemplateInput,
  errorCode: ResearchLoopErrorCode = 'RESEARCH_LOOP_INPUT_INVALID',
): VenueTemplateSpec {
  const id = input.id.trim()
  if (!isValidRegistryId(id)) {
    throw new ResearchLoopError(
      `venue id "${input.id}" must be a non-empty lowercase kebab-case identifier`,
      errorCode,
    )
  }
  const displayName = input.displayName.trim()
  if (displayName.length === 0) {
    throw new ResearchLoopError(`venue "${id}" requires a non-empty displayName`, errorCode)
  }
  const skillName = (input.skillName ?? `venue-${id}`).trim()
  if (skillName.length === 0) {
    throw new ResearchLoopError(`venue "${id}" requires a non-empty skillName`, errorCode)
  }
  if (!Number.isInteger(input.maxMainPages) || input.maxMainPages < 1) {
    throw new ResearchLoopError(`venue "${id}" maxMainPages must be a positive integer`, errorCode)
  }
  const columnMode: string = input.columnMode
  if (columnMode !== 'single' && columnMode !== 'double') {
    throw new ResearchLoopError(`venue "${id}" columnMode must be "single" or "double"`, errorCode)
  }
  const documentClass = input.documentClass.trim()
  if (documentClass.length === 0) {
    throw new ResearchLoopError(`venue "${id}" requires a non-empty documentClass`, errorCode)
  }
  const requiredStyleFiles = input.requiredStyleFiles.map((file) => {
    const trimmed = file.trim()
    if (trimmed.length === 0) {
      throw new ResearchLoopError(`venue "${id}" requiredStyleFiles entries must be non-empty`, errorCode)
    }
    return trimmed
  })
  const citationMacros = input.citationMacros.map((macro) => {
    const trimmed = macro.trim()
    if (trimmed.length === 0) {
      throw new ResearchLoopError(`venue "${id}" citationMacros entries must be non-empty`, errorCode)
    }
    return trimmed
  })
  const bibliographyStyle = input.bibliographyStyle.trim()
  if (bibliographyStyle.length === 0) {
    throw new ResearchLoopError(`venue "${id}" requires a non-empty bibliographyStyle`, errorCode)
  }
  const notes = input.notes.trim()
  if (notes.length === 0) {
    throw new ResearchLoopError(`venue "${id}" requires non-empty notes`, errorCode)
  }
  return {
    id,
    displayName,
    skillName,
    maxMainPages: input.maxMainPages,
    columnMode: input.columnMode,
    documentClass,
    requiredStyleFiles,
    citationMacros,
    bibliographyStyle,
    anonymousSubmission: input.anonymousSubmission,
    notes,
  }
}

/**
 * Look up one built-in venue template specification by id.
 * @param venueId - built-in venue identifier (`neurips`, `icml`, `iclr`, `acl`, `cvpr`, `ieee`, or `acm`).
 * @returns the immutable venue template specification.
 */
export function getVenueTemplate(venueId: BuiltinManuscriptVenueId): VenueTemplateSpec
/**
 * Look up one venue template specification by id from an optional custom registry map or the built-in templates.
 * @param venueId - built-in or registered custom venue identifier.
 * @param registry - optional open venue registry map checked before falling back to built-ins.
 * @returns the matching venue template specification, or `undefined` when unregistered.
 */
export function getVenueTemplate(
  venueId: ManuscriptVenueId,
  registry?: ReadonlyMap<string, VenueTemplateSpec>,
): VenueTemplateSpec | undefined
export function getVenueTemplate(
  venueId: ManuscriptVenueId,
  registry?: ReadonlyMap<string, VenueTemplateSpec>,
): VenueTemplateSpec | undefined {
  if (registry !== undefined) return registry.get(venueId)
  return Object.prototype.hasOwnProperty.call(VENUE_TEMPLATES, venueId)
    ? VENUE_TEMPLATES[venueId as BuiltinManuscriptVenueId]
    : undefined
}

/**
 * List all seven bundled venue template specifications in canonical order.
 * @returns every built-in venue specification.
 */
export function listVenueTemplates(): readonly VenueTemplateSpec[] {
  return MANUSCRIPT_VENUE_IDS.map(id => VENUE_TEMPLATES[id])
}

function resolveSkillsDir(): URL {
  const fromFlatBundle = new URL('../skills/', import.meta.url)
  if (existsSync(fromFlatBundle)) return fromFlatBundle
  const fromNestedSource = new URL('../../skills/', import.meta.url)
  if (existsSync(fromNestedSource)) return fromNestedSource
  throw new ResearchLoopError(
    'research-loop: bundled venue skills directory not found',
    'RESEARCH_LOOP_CONFIG_INVALID',
  )
}

/**
 * Resolve the file URL of one bundled venue skill's `SKILL.md` (works from both `src/manuscript/` and built `lib/`).
 * @param venueId - bundled venue identifier.
 * @returns `file:` URL pointing to `skills/venue-<venueId>/SKILL.md`.
 */
export function bundledVenueSkillUrl(venueId: BuiltinManuscriptVenueId): URL {
  return new URL(`venue-${venueId}/SKILL.md`, resolveSkillsDir())
}

/**
 * Parse one bundled venue `SKILL.md` file into a `ctx.skills.register()` registration.
 * @param file - location of the `SKILL.md` file.
 * @param expectedName - optional expected skill name validated against the frontmatter `name` field.
 * @returns skill registration carrying name, description, and body content.
 * @throws ResearchLoopError `RESEARCH_LOOP_CONFIG_INVALID` when unreadable, missing frontmatter, or mismatched.
 */
export function loadBundledVenueSkill(file: URL, expectedName?: string): SkillRegistration {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error: unknown) {
    throw new ResearchLoopError(
      'research-loop: bundled venue skill file cannot be read',
      'RESEARCH_LOOP_CONFIG_INVALID',
      { cause: error },
    )
  }
  const normalized = text.replace(/\r\n/gu, '\n')
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u.exec(normalized)
  const field = (key: string): string | undefined =>
    new RegExp(`^${key}:\\s*(.+)$`, 'mu').exec(match?.[1] ?? '')?.[1]?.trim()
  const name = field('name')
  const description = field('description')
  const body = (match?.[2] ?? '').trim()
  if (
    match === null
    || name === undefined
    || name.length === 0
    || description === undefined
    || description.length === 0
    || body.length === 0
  ) {
    throw new ResearchLoopError(
      'research-loop: bundled venue skill file lacks valid name, description, or body',
      'RESEARCH_LOOP_CONFIG_INVALID',
    )
  }
  if (expectedName !== undefined && name !== expectedName) {
    throw new ResearchLoopError(
      `research-loop: bundled venue skill "${name}" does not match expected name "${expectedName}"`,
      'RESEARCH_LOOP_CONFIG_INVALID',
    )
  }
  return {
    name,
    description,
    content: body,
    source: 'bundled',
    invocation: { modelInvocable: true, userInvocable: true },
  }
}

/**
 * Load all seven bundled venue style Agent Skills (`venue-neurips` through `venue-acm`).
 * @returns registrations in {@link MANUSCRIPT_VENUE_IDS} order.
 * @throws ResearchLoopError `RESEARCH_LOOP_CONFIG_INVALID` if any skill file is missing or malformed.
 */
export function loadAllVenueSkills(): readonly SkillRegistration[] {
  return MANUSCRIPT_VENUE_IDS.map((venueId) => {
    const spec = VENUE_TEMPLATES[venueId]
    return loadBundledVenueSkill(bundledVenueSkillUrl(venueId), spec.skillName)
  })
}
