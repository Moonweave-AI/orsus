/**
 * Hardware domain role and duty templates for resident provisioning: a Hardware Verification and
 * Embedded Engineer charter whose virtual simulation duties run routinely while physical flashing
 * stays gated behind per-Session human approval (`merge-deploy: 0` / `hardware-flash`).
 * @module @moonweaveai/cantilune-experimental-pack-hardware/templates
 */

import type { CharterDraft, DutyId, DutySpec, PageRef, ScopeRef } from '@moonweaveai/cantilune-experimental-resident/types'

/** Bundled skill names referenced by hardware role and duty templates. */
export const HARDWARE_SKILL_NAMES = [
  'waveform-triage',
  'kicad-review',
  'datasheet-extract',
  'embedded-sim-and-flash',
] as const

/** One bundled hardware skill name. */
export type HardwareSkillName = (typeof HARDWARE_SKILL_NAMES)[number]

/** Deployment references required to instantiate a hardware resident charter. */
export interface HardwareRoleTemplateInput {
  /** Agent preset id containing the hardware pack overlay. */
  readonly presetId: string
  /** Resident persona page reference. */
  readonly personaPage: PageRef
  /** Authorized project and workspace scopes. */
  readonly scopes: readonly ScopeRef[]
}

/** Metadata entry describing a hardware role template. */
export interface HardwareRoleTemplateDescriptor {
  /** Stable template identifier. */
  readonly id: string
  /** Default role title rendered on the resident charter. */
  readonly title: string
  /** Summary of responsibilities. */
  readonly summary: string
  /** Build a fresh {@link CharterDraft} for ordinary approval-gated resident provisioning. */
  readonly build: (input: HardwareRoleTemplateInput) => CharterDraft
}

/** Metadata entry describing a standing hardware duty template. */
export interface HardwareDutyTemplateDescriptor {
  /** Stable duty template identifier. */
  readonly id: string
  /** Summary of what the standing duty checks. */
  readonly summary: string
  /** Build a fresh {@link DutySpec}. */
  readonly build: () => DutySpec
}

function asDutyId(value: string): DutyId {
  return value as DutyId
}

/**
 * Standing duty template for scheduled RTL and virtual firmware regression runs using Verilator,
 * Icarus Verilog, QEMU, and Renode, plus waveform setup/hold checks on failures.
 * @returns fresh {@link DutySpec} for hardware regression patrol.
 */
export function hardwareRegressionDutyTemplate(): DutySpec {
  return {
    id: asDutyId('hardware-regression-patrol'),
    kind: 'patrol',
    triggers: [
      { kind: 'schedule', config: { cron: '0 2 * * *' } },
    ],
    procedure: { skill: 'waveform-triage' },
    output: 'report-page',
    autonomy: 2,
    topicKey: { template: 'hardware:regression:{{date}}' },
    cooldownMs: 3_600_000,
    maxActivationsPerDay: 4,
  }
}

/**
 * Standing duty template for PCB release checks: runs KiCad ERC/DRC JSON validation, Gerber layer
 * completeness checks, and BOM consistency checks before fabrication release.
 * @returns fresh {@link DutySpec} for PCB fabrication release gating.
 */
export function pcbReleaseCheckDutyTemplate(): DutySpec {
  return {
    id: asDutyId('hardware-pcb-release-check'),
    kind: 'routine',
    triggers: [
      { kind: 'space-event', config: { topic: 'hardware.pcb.release-candidate' } },
    ],
    procedure: { skill: 'kicad-review' },
    output: 'report-page',
    autonomy: 2,
    topicKey: { template: 'hardware:pcb-release:{{event.board}}' },
    cooldownMs: 300_000,
    maxActivationsPerDay: 12,
  }
}

/**
 * Build a Hardware Verification & Embedded Engineer charter draft. Virtual simulation, RTL
 * synthesis, waveform inspection, KiCad ERC/DRC, and datasheet header generation run under routine
 * workspace autonomy, whereas `merge-deploy` stays at L0 so physical flashing (`hardware-flash`)
 * always requires explicit human approval.
 * @param input - preset id, persona page, and authorized workspace scopes.
 * @returns fresh {@link CharterDraft}.
 */
export function hardwareVerificationEngineerCharter(input: HardwareRoleTemplateInput): CharterDraft {
  return {
    role: { title: 'hardware-verification-engineer' },
    purpose: 'Verify RTL, circuits, PCB layouts, and embedded firmware on virtual targets, triage waveforms with timing checks, and extract evidence-backed datasheet headers without flashing physical devices without approval.',
    domains: input.scopes.map(scope => ({ ...scope })),
    accountabilities: [
      'Run Verilator, Icarus Verilog, ngspice, Xyce, QEMU, and Renode regressions and pinpoint setup/hold or assertion failures.',
      'Validate KiCad schematics and PCBs with structured ERC/DRC coordinates, Gerber layer completeness, and BOM checks.',
      'Extract pinouts, electrical ratings, timing tables, and C register headers with every value linked to its datasheet page.',
      'Keep physical device flashing gated behind per-Session human approval.',
    ],
    duties: [
      hardwareRegressionDutyTemplate(),
      pcbReleaseCheckDutyTemplate(),
    ],
    autonomy: {
      read: 4,
      'write-domain': 3,
      task: 3,
      'message-agent': 2,
      'message-human': 2,
      'external-send': 0,
      'merge-deploy': 0,
      spend: 1,
      workforce: 0,
    },
    budget: {},
    scopes: input.scopes.map(scope => ({ scope: { ...scope }, access: 'write' })),
    escalation: [],
    quietHours: [],
    presetId: input.presetId,
    personaPage: { ...input.personaPage },
    kpis: [
      { metric: 'rtl_regression_pass_rate', target: 1 },
      { metric: 'kicad_erc_drc_error_count', target: 0 },
    ],
  }
}

/** Catalog of role templates shipped by the hardware pack. */
export const HARDWARE_ROLE_TEMPLATES: readonly HardwareRoleTemplateDescriptor[] = [
  {
    id: 'hardware-verification-engineer',
    title: 'hardware-verification-engineer',
    summary: 'RTL, circuit simulation, waveform triage, KiCad ERC/DRC, datasheet extraction, and virtual embedded testing.',
    build: hardwareVerificationEngineerCharter,
  },
]

/** Catalog of standing duty templates shipped by the hardware pack. */
export const HARDWARE_DUTY_TEMPLATES: readonly HardwareDutyTemplateDescriptor[] = [
  {
    id: 'hardware-regression-patrol',
    summary: 'Nightly RTL and virtual firmware regression patrol with automated waveform setup/hold triage.',
    build: hardwareRegressionDutyTemplate,
  },
  {
    id: 'hardware-pcb-release-check',
    summary: 'Pre-fabrication KiCad ERC/DRC, Gerber layer completeness, and BOM consistency gate.',
    build: pcbReleaseCheckDutyTemplate,
  },
]
