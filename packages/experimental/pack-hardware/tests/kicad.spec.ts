import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  Config,
  parseKicadDrcReport,
  parseKicadErcReport,
  resolveConfig,
  validateBomCsv,
  validateGerberSet,
} from '../src/index.ts'

const ERC_JSON = readFileSync(fileURLToPath(new URL('../eval/fixtures/board-erc.json', import.meta.url)), 'utf8')
const DRC_JSON = readFileSync(fileURLToPath(new URL('../eval/fixtures/board-drc.json', import.meta.url)), 'utf8')
const BOM_CSV = readFileSync(fileURLToPath(new URL('../eval/fixtures/board-bom.csv', import.meta.url)), 'utf8')

const settings = resolveConfig(Config({}))

describe('KiCad ERC/DRC reports, Gerber layer checks, and BOM validation', () => {
  it('parses KiCad ERC JSON reports with exact millimeter coordinates, severities, nets, and references', () => {
    const erc = parseKicadErcReport(ERC_JSON, settings.maxReportBytes)
    expect(erc.source).toBe('erc')
    expect(erc.passed).toBe(false)
    expect(erc.errorCount).toBe(1)
    expect(erc.warningCount).toBe(1)
    expect(erc.findings[0]).toMatchObject({
      rule: 'pin_not_connected',
      severity: 'error',
      sheet: '/',
      xMm: 45.72,
      yMm: 63.5,
      nets: ['NRST'],
    })
    expect(erc.findings[0]?.items[0]?.reference).toBe('U1')
  })

  it('parses KiCad DRC JSON reports including clearance violations and unconnected items and converts mils to mm', () => {
    const drc = parseKicadDrcReport(DRC_JSON, settings.maxReportBytes)
    expect(drc.source).toBe('drc')
    expect(drc.passed).toBe(false)
    expect(drc.errorCount).toBe(2)
    expect(drc.findings[0]).toMatchObject({
      rule: 'clearance',
      severity: 'error',
      xMm: 112.5,
      yMm: 48.25,
      nets: ['VCC_3V3', 'GND'],
    })
    expect(drc.findings[1]).toMatchObject({
      rule: 'unconnected_items',
      nets: ['SPI_MOSI'],
      xMm: 120,
      yMm: 55,
    })

    const milsReport = JSON.stringify({
      source: 'mils-board.kicad_pcb',
      kicad_version: '8.0.0',
      coordinate_units: 'mils',
      violations: [
        {
          type: 'shorting_items',
          description: 'Items shorting two nets',
          severity: 'error',
          items: [{ description: 'Via [GND]', pos: { x: 1000, y: 2000 } }],
        },
      ],
    })
    const converted = parseKicadDrcReport(milsReport, settings.maxReportBytes)
    expect(converted.findings[0]?.xMm).toBe(25.4)
    expect(converted.findings[0]?.yMm).toBe(50.8)
  })

  it('validates Gerber and Excellon drill layer completeness and reports missing layers', () => {
    const complete = validateGerberSet(
      [
        'board-F_Cu.gbr',
        'board-B_Cu.gbr',
        'board-F_Mask.gbr',
        'board-B_Mask.gbr',
        'board-F_Silkscreen.gbr',
        'board-Edge_Cuts.gbr',
        'board-PTH.drl',
        'README.txt',
      ],
      settings.requiredGerberLayers,
    )
    expect(complete.passed).toBe(true)
    expect(complete.missingLayers).toEqual([])
    expect(complete.unclassifiedFiles).toEqual(['README.txt'])

    const incomplete = validateGerberSet(['board.gtl', 'board.gbl', 'board.gm1'], settings.requiredGerberLayers)
    expect(incomplete.passed).toBe(false)
    expect(incomplete.missingLayers).toEqual(['F.Mask', 'B.Mask', 'F.SilkS', 'Drill'])
  })

  it('validates clean BOM CSV and flags missing footprint, duplicate reference, and quantity mismatch', () => {
    const ok = validateBomCsv(BOM_CSV, settings.maxReportBytes)
    expect(ok.passed).toBe(true)
    expect(ok.totalPopulatedParts).toBe(5)
    expect(ok.issues).toEqual([])

    const brokenBom = [
      'Reference,Value,Footprint,Qty',
      '"R1, R2",10k,Resistor_SMD:R_0603,1',
      'R2,10k,,1',
    ].join('\n')
    const broken = validateBomCsv(brokenBom, settings.maxReportBytes)
    expect(broken.passed).toBe(false)
    const kinds = broken.issues.map(issue => issue.kind)
    expect(kinds).toContain('quantity-mismatch')
    expect(kinds).toContain('missing-footprint')
    expect(kinds).toContain('duplicate-reference')
  })
})
