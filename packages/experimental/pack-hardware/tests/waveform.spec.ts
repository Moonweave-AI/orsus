import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import {
  Config,
  PackHardwareError,
  WaveformServiceImpl,
  detectWaveformFormat,
  parseSpiceRaw,
  parseVcd,
  resolveConfig,
  type FstAdapterPort,
  type WaveformTrace,
} from '../src/index.ts'
import { MCP_CONFIG_ENV, startWaveformMcpServer } from '../src/waveform/mcp-server.ts'

const VCD_FIXTURE_PATH = fileURLToPath(new URL('../eval/fixtures/seeded-setup-violation.vcd', import.meta.url))
const SPICE_FIXTURE_PATH = fileURLToPath(new URL('../eval/fixtures/rc-filter.raw', import.meta.url))

const settings = resolveConfig(Config({}))

describe('waveform parser, timing analysis, and MCP server', () => {
  it('parses VCD hierarchy, detects the seeded setup-time violation, and measures delay and frequency', async () => {
    const service = new WaveformServiceImpl(settings)
    const opened = await service.openFile(VCD_FIXTURE_PATH)
    expect(opened.format).toBe('vcd')
    expect(opened.signalCount).toBe(5)
    expect(opened.startTimePs).toBe(0)
    expect(opened.endTimePs).toBe(40_000)

    const signals = service.listSignals(opened.handle, 'dut.')
    expect(signals.map(signal => signal.path)).toEqual([
      'tb.dut.clk',
      'tb.dut.data_in',
      'tb.dut.data_out',
      'tb.dut.bus_state',
      'tb.dut.assert_fail',
    ])
    expect(signals.find(signal => signal.path === 'tb.dut.bus_state')?.width).toBe(4)

    // Seeded violation: data_in changes at 24800 ps, only 200 ps before rising clk at 25000 ps (required 500 ps).
    const setupHold = service.measureSetupHold(opened.handle, {
      clockSignal: 'tb.dut.clk',
      dataSignal: 'tb.dut.data_in',
      clockEdge: 'rising',
      requiredSetupPs: 500,
      requiredHoldPs: 200,
    })
    expect(setupHold.passed).toBe(false)
    expect(setupHold.violations).toHaveLength(1)
    expect(setupHold.violations[0]).toMatchObject({
      clockTimePs: 25_000,
      lastDataChangeBeforePs: 24_800,
      observedSetupPs: 200,
      setupMarginPs: -300,
      setupViolated: true,
      holdViolated: false,
    })
    expect(setupHold.worstSetupMarginPs).toBe(-300)

    // Find transitions centered around the assertion failure signal.
    const aroundAssert = service.findTransitions(opened.handle, {
      assertionSignal: 'tb.dut.assert_fail',
      assertionValue: '1',
      windowPs: 500,
    })
    expect(aroundAssert.triggerTimePs).toBe(25_050)
    expect(aroundAssert.transitions.some(t => t.signal === 'tb.dut.data_in' && t.timePs === 24_800)).toBe(true)
    expect(aroundAssert.transitions.some(t => t.signal === 'tb.dut.clk' && t.timePs === 25_000 && t.edge === 'rising')).toBe(true)

    // Propagation delay from rising clk to data_out change is exactly 400 ps across all 4 cycles.
    const delay = service.measurePropagationDelay(opened.handle, {
      fromSignal: 'tb.dut.clk',
      toSignal: 'tb.dut.data_out',
      fromEdge: 'rising',
      toEdge: 'change',
    })
    expect(delay.delays).toHaveLength(4)
    expect(delay.minDelayPs).toBe(400)
    expect(delay.maxDelayPs).toBe(400)
    expect(delay.avgDelayPs).toBe(400)

    // Clock period is 10,000 ps = 10 ns -> 100 MHz.
    const freq = service.measureFrequency(opened.handle, { signal: 'tb.dut.clk', edge: 'rising' })
    expect(freq.periodCount).toBe(3)
    expect(freq.avgPeriodPs).toBe(10_000)
    expect(freq.frequencyHz).toBeCloseTo(100_000_000, 1)

    // Export WaveDrom spec compatible with render (kind: 'wavedrom').
    const wavedrom = service.exportWaveDrom(opened.handle, {
      signals: ['tb.dut.clk', 'tb.dut.data_in', 'tb.dut.bus_state'],
      startTimePs: 20_000,
      endTimePs: 30_000,
      samples: 11,
      title: 'Setup Violation Window',
    })
    expect(wavedrom.signal).toHaveLength(3)
    expect(wavedrom.signal[0]?.wave).toHaveLength(11)
    expect(wavedrom.signal[2]?.data).toContain('0x5')
    expect(wavedrom.head?.text).toBe('Setup Violation Window')

    expect(service.close(opened.handle)).toBe(true)
    expect(service.close(opened.handle)).toBe(false)
  })

  it('detects hold violations and supports aliased VCD identifiers and real values', () => {
    const vcd = [
      '$timescale 1ns $end',
      '$scope module top $end',
      '$var wire 1 ! clk $end',
      '$var wire 1 ! clk_alias $end',
      '$var reg 1 " d $end',
      '$var real 64 # vref $end',
      '$upscope $end',
      '$enddefinitions $end',
      '#0',
      '0!',
      '0"',
      'r1.25 #',
      '#10',
      '1!',
      '#10',
      '1"',
      '#12',
      '0"',
      '#20',
      '0!',
    ].join('\n')
    const trace = parseVcd(vcd, 'alias.vcd', settings)
    expect(trace.signals).toHaveLength(4)
    expect(trace.samples.get('top.clk_alias')?.length).toBe(3)
    expect(trace.samples.get('top.vref')?.[0]?.numericValue).toBe(1.25)

    const service = new WaveformServiceImpl(settings)
    const opened = service.openBuffer('alias.vcd', vcd)
    return opened.then((summary) => {
      const check = service.measureSetupHold(summary.handle, {
        clockSignal: 'top.clk',
        dataSignal: 'top.d',
        clockEdge: 'rising',
        requiredSetupPs: 1000,
        requiredHoldPs: 3000,
        ignoreSimultaneousAtClockEdge: false,
      })
      expect(check.passed).toBe(false)
      expect(check.violations[0]?.holdViolated).toBe(true)
      expect(check.violations[0]?.setupViolated).toBe(true)
    })
  })

  it('parses SPICE ASCII and binary raw files and measures analog threshold delay', async () => {
    const service = new WaveformServiceImpl(settings)
    const opened = await service.openFile(SPICE_FIXTURE_PATH)
    expect(opened.format).toBe('spice-raw')
    const delay = service.measurePropagationDelay(opened.handle, {
      fromSignal: 'v(in)',
      toSignal: 'v(out)',
      fromEdge: 'rising',
      toEdge: 'rising',
      threshold: 1.65,
    })
    expect(delay.delays).toHaveLength(1)
    expect(delay.delays[0]?.delayPs).toBeCloseTo(7000, 3)

    // Build a small IEEE-754 binary SPICE raw buffer.
    const header = Buffer.from(
      'Title: Binary test\nFlags: real\nNo. Variables: 2\nNo. Points: 2\nVariables:\n\t0\ttime\ttime\n\t1\tv(n1)\tvoltage\nBinary:\n',
      'utf8',
    )
    const payload = Buffer.alloc(2 * 2 * 8)
    payload.writeDoubleLE(0, 0)
    payload.writeDoubleLE(0.0, 8)
    payload.writeDoubleLE(5e-9, 16)
    payload.writeDoubleLE(3.3, 24)
    const binaryTrace = parseSpiceRaw(Buffer.concat([header, payload]), 'bin.raw', settings)
    expect(binaryTrace.endTimePs).toBeCloseTo(5000, 3)
    expect(binaryTrace.samples.get('v(n1)')?.[1]?.numericValue).toBeCloseTo(3.3, 5)
  })

  it('detects FST files, refuses without an adapter, and delegates when an FstAdapterPort is registered', async () => {
    const fstBytes = new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x01, 0x02, 0x03, 0x04])
    expect(detectWaveformFormat('dump.fst', fstBytes)).toBe('fst')

    const service = new WaveformServiceImpl(settings)
    await expect(service.openBuffer('dump.fst', fstBytes)).rejects.toMatchObject({
      code: 'WAVEFORM_UNSUPPORTED_FORMAT',
    })

    const stubTrace: WaveformTrace = parseVcd(readFileSync(VCD_FIXTURE_PATH, 'utf8'), 'dump.fst', settings)
    const adapter: FstAdapterPort = {
      parseFst: () => ({ ...stubTrace, format: 'fst' }),
    }
    const remove = service.registerFstAdapter(adapter)
    const opened = await service.openBuffer('dump.fst', fstBytes)
    expect(opened.format).toBe('fst')
    expect(opened.signalCount).toBe(5)
    remove()
    await expect(service.openBuffer('dump.fst', fstBytes)).rejects.toBeInstanceOf(PackHardwareError)
  })

  it('serves waveform tools over MCP stdio and rejects invalid MCP config JSON', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    await expect(
      startWaveformMcpServer({ env: { [MCP_CONFIG_ENV]: '{bad' }, stdin, stdout }),
    ).rejects.toMatchObject({ code: 'PACK_HARDWARE_CONFIG' })

    const serverIn = new PassThrough()
    const serverOut = new PassThrough()
    const handle = await startWaveformMcpServer({ env: {}, stdin: serverIn, stdout: serverOut })

    const responses: Record<string, unknown>[] = []
    let buffer = ''
    serverOut.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      for (const line of buffer.split('\n')) {
        const trimmed = line.trim()
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
          try {
            responses.push(JSON.parse(trimmed) as Record<string, unknown>)
          } catch (error: unknown) {
            // Partial JSON line waits for the next chunk.
            void error
          }
        }
      }
      const lastNewline = buffer.lastIndexOf('\n')
      if (lastNewline >= 0) buffer = buffer.slice(lastNewline + 1)
    })

    const send = (message: Record<string, unknown>): void => {
      serverIn.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    }
    const waitForId = async (id: number): Promise<Record<string, unknown>> => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const found = responses.find(entry => entry['id'] === id)
        if (found !== undefined) return found
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      throw new Error(`Timed out waiting for MCP response id=${id}`)
    }

    send({
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } },
    })
    await waitForId(1)
    send({ method: 'notifications/initialized' })

    send({ id: 2, method: 'tools/list', params: {} })
    const listResp = await waitForId(2)
    const listedTools = ((listResp['result'] as { tools: { name: string }[] }).tools).map(t => t.name)
    expect(listedTools).toContain('waveform_open')
    expect(listedTools).toContain('waveform_measure_setup_hold')
    expect(listedTools).toContain('waveform_export_wavedrom')

    send({
      id: 3,
      method: 'tools/call',
      params: { name: 'waveform_open', arguments: { path: VCD_FIXTURE_PATH } },
    })
    const openResp = await waitForId(3)
    const openText = (openResp['result'] as { content: { text: string }[] }).content[0]?.text ?? '{}'
    const opened = JSON.parse(openText) as { handle: string }

    send({
      id: 4,
      method: 'tools/call',
      params: {
        name: 'waveform_measure_setup_hold',
        arguments: {
          handle: opened.handle,
          clockSignal: 'tb.dut.clk',
          dataSignal: 'tb.dut.data_in',
          clockEdge: 'rising',
          requiredSetupPs: 500,
          requiredHoldPs: 200,
        },
      },
    })
    const setupResp = await waitForId(4)
    const setupText = (setupResp['result'] as { content: { text: string }[] }).content[0]?.text ?? '{}'
    const setupResult = JSON.parse(setupText) as { passed: boolean; violations: { setupMarginPs: number }[] }
    expect(setupResult.passed).toBe(false)
    expect(setupResult.violations[0]?.setupMarginPs).toBe(-300)

    await handle.close()
  })
})
