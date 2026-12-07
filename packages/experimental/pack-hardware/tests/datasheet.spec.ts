import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { EvidenceService, SourceInput, SourceRecord } from '@moonweaveai/cantilune-experimental-evidence'
import {
  Config,
  generateRegisterHeader,
  parseDatasheetMarkdown,
  recordDatasheetEvidence,
  resolveConfig,
} from '../src/index.ts'

const DATASHEET_MD = readFileSync(
  fileURLToPath(new URL('../eval/fixtures/sensor-datasheet.md', import.meta.url)),
  'utf8',
)
const settings = resolveConfig(Config({}))

describe('datasheet extraction, evidence linking, and C register header generation', () => {
  it('extracts pinout, abs-max/recommended ratings, timing, and registers with exact page locators', async () => {
    const spec = parseDatasheetMarkdown(DATASHEET_MD, {
      sourceFile: 'datasheets/tmp420_spi.md',
      maxReportBytes: settings.maxReportBytes,
    })

    expect(spec.partNumber).toBe('TMP420_SPI')
    expect(spec.baseAddress).toBe(0x40013000)
    expect(spec.pinout).toHaveLength(8)
    expect(spec.pinout[0]).toMatchObject({
      pin: '1',
      name: 'VDD',
      direction: 'power',
      evidence: { sourceFile: 'datasheets/tmp420_spi.md', page: 4 },
    })

    expect(spec.ratings.filter(r => r.category === 'absolute-max')).toHaveLength(2)
    expect(spec.ratings.filter(r => r.category === 'recommended')).toHaveLength(2)
    expect(spec.ratings[0]?.evidence.page).toBe(7)

    expect(spec.timing).toHaveLength(3)
    expect(spec.timing.find(t => t.symbol === 'tSU')?.minNs).toBe(5)
    expect(spec.timing.find(t => t.symbol === 'tPD')?.maxNs).toBe(12)
    expect(spec.timing[0]?.evidence.page).toBe(9)

    expect(spec.registers).toHaveLength(2)
    expect(spec.registers[0]).toMatchObject({
      name: 'CTRL',
      offset: 0x00,
      resetValue: 0x00000001,
      evidence: { page: 12 },
    })
    expect(spec.registers[1]).toMatchObject({
      name: 'STATUS',
      offset: 0x04,
      resetValue: 0x00000000,
      evidence: { page: 15 },
    })

    const header = generateRegisterHeader(spec, { guardPrefix: settings.registerHeaderGuardPrefix })
    expect(header).toContain('#ifndef DSH_HW_TMP420_SPI_REGS_H')
    expect(header).toContain('#define TMP420_SPI_BASE_ADDR 0x40013000U')
    expect(header).toContain('#define TMP420_SPI_CTRL_OFFSET 0x0000U')
    expect(header).toContain('#define TMP420_SPI_CTRL_RESET 0x00000001U')
    expect(header).toContain('#define TMP420_SPI_CTRL_CLK_DIV_POS (8U)')
    expect(header).toContain('#define TMP420_SPI_CTRL_CLK_DIV_WIDTH (4U)')
    expect(header).toContain('#define TMP420_SPI_CTRL_CLK_DIV_MASK 0x00000F00U')
    expect(header).toContain('#define TMP420_SPI_STATUS_FAULT_MASK 0x0000000CU')
    expect(header).toContain('Page 12')
    expect(header).toContain('Page 15')

    // Record page-linked sources into ctx.evidence.
    const recorded: SourceInput[] = []
    const evidence: Pick<EvidenceService, 'addSource'> = {
      addSource: vi.fn(async (input: SourceInput) => {
        recorded.push(input)
        return {
          ...input,
          id: `src-${recorded.length}` as SourceRecord['id'],
          retrievedAt: 0,
        }
      }),
    }
    const sources = await recordDatasheetEvidence(evidence, spec)
    expect(sources.length).toBeGreaterThanOrEqual(15)
    expect(new Set(recorded.map(item => item.page))).toEqual(new Set([4, 7, 9, 12, 15]))
  })

  it('rejects overlapping register bitfields with DATASHEET_INVALID', () => {
    const overlapping = [
      '# BAD_IC',
      '<!-- page: 3 -->',
      '### Register: CFG (Offset: 0x00, Width: 32)',
      '| Bits | Field | Access | Description |',
      '|---|---|---|---|',
      '| 3:0 | A | RW | Field A |',
      '| 5:2 | B | RW | Overlaps bits 3:2 |',
    ].join('\n')
    expect(() =>
      parseDatasheetMarkdown(overlapping, { sourceFile: 'bad.md', maxReportBytes: settings.maxReportBytes }),
    ).toThrow(/overlaps/)
  })
})
