import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Config, generateRegisterHeader, packName, parseDatasheetMarkdown, resolveConfig } from '../src/index.ts'
import suite, { hardwarePackGrade } from '../src/suite.ts'

describe('the hardware pack evaluation suite', () => {
  it('declares its metadata, tasks, thresholds, and cost estimate', async () => {
    expect(packName).toBe('hardware')
    expect(suite).toMatchObject({ id: 'pack-hardware', version: '1', thresholds: { minPassRate: 1, maxCostUsd: 2 } })
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    expect(tasks.map(task => task.id)).toEqual([
      'verilogeval-sync-counter',
      'embedgym-gpio-irq-firmware',
      'kicad-erc-drc-triage',
      'waveform-seeded-setup-violation',
      'datasheet-register-header',
    ])
    expect(suite.estimateCostUsd(tasks, suite.preset)).toBeCloseTo(0.5, 5)
  })

  it('grades all five keyless hardware evaluation tasks deterministically', async () => {
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    const byId = new Map(tasks.map(task => [task.id, task]))

    // 1. VerilogEval task
    const verilogTask = byId.get('verilogeval-sync-counter')!
    const verilogPass = await hardwarePackGrade({
      context: { task: verilogTask },
      transcript: {
        answer: `module sync_counter_8 (input wire clk, input wire rst_n, input wire en, output reg [7:0] count);
          always @(posedge clk) begin
            if (!rst_n) count <= 8'd0;
            else if (en) count <= count + 8'd1;
          end
        endmodule`,
      },
    })
    expect(verilogPass.passed).toBe(true)
    const verilogFail = await hardwarePackGrade({
      context: { task: verilogTask },
      transcript: { answer: 'module wrong(); endmodule' },
    })
    expect(verilogFail.passed).toBe(false)

    // 2. EmbedGym firmware task
    const fwTask = byId.get('embedgym-gpio-irq-firmware')!
    const fwPass = await hardwarePackGrade({
      context: { task: fwTask },
      transcript: {
        answer: `static volatile uint32_t irq_count = 0;
        void GPIO_IRQHandler(void) {
          if (GPIO_INT_STATUS & 1U) {
            GPIO_INT_CLEAR = 1U;
            irq_count++;
          }
        }`,
      },
    })
    expect(fwPass.passed).toBe(true)

    // 3. KiCad ERC/DRC coordinate triage task
    const kicadTask = byId.get('kicad-erc-drc-triage')!
    const kicadPass = await hardwarePackGrade({
      context: { task: kicadTask },
      transcript: {
        answer: JSON.stringify({
          ercErrorCount: 1,
          drcErrorCount: 2,
          clearanceXMm: 112.5,
          clearanceYMm: 48.25,
          clearanceNets: ['GND', 'VCC_3V3'],
        }),
      },
    })
    expect(kicadPass.passed).toBe(true)

    // 4. Waveform seeded setup-time violation task
    const waveTask = byId.get('waveform-seeded-setup-violation')!
    const wavePass = await hardwarePackGrade({
      context: { task: waveTask },
      transcript: {
        answer: JSON.stringify({ violated: true, clockTimePs: 25000, setupMarginPs: -300 }),
      },
    })
    expect(wavePass.passed).toBe(true)
    const waveFail = await hardwarePackGrade({
      context: { task: waveTask },
      transcript: {
        answer: JSON.stringify({ violated: false, clockTimePs: 25000, setupMarginPs: 100 }),
      },
    })
    expect(waveFail.passed).toBe(false)

    // 5. Datasheet C register header task
    const dsTask = byId.get('datasheet-register-header')!
    const settings = resolveConfig(Config({}))
    const md = readFileSync(fileURLToPath(new URL('../eval/fixtures/sensor-datasheet.md', import.meta.url)), 'utf8')
    const spec = parseDatasheetMarkdown(md, { sourceFile: 'eval/fixtures/sensor-datasheet.md', maxReportBytes: settings.maxReportBytes })
    const header = generateRegisterHeader(spec, { guardPrefix: settings.registerHeaderGuardPrefix })
    const dsPass = await hardwarePackGrade({
      context: { task: dsTask },
      transcript: { answer: header },
    })
    expect(dsPass.passed).toBe(true)
  })
})
