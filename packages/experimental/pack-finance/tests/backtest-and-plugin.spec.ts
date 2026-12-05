import { Context } from '@moonweaveai/cordis'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import {
  checkBacktestValidity,
  createFinanceDutyTemplates,
  createFinancePackPlugin,
  createFinanceRoleTemplates,
  FINANCE_BACKTEST_VERIFIER_ID,
  FINANCE_SKILL_NAMES,
  financeBacktestVerifier,
  loadFinanceSkills,
  PackFinanceError,
  toDataVerifierArtifact,
  type FinanceBacktestArtifact,
} from '../src/index.ts'
import { FINANCE_MCP_CONFIG_ENV, FINANCE_MCP_TOOL_NAMES, startFinanceMcpServer } from '../src/mcp.ts'

function validBacktestFixture(): FinanceBacktestArtifact {
  return {
    name: 'clean-pit-factor',
    periodStart: '2023-01-01',
    periodEnd: '2023-12-31',
    asOf: '2023-12-31',
    pointInTimeUniverse: true,
    universe: [
      { id: 'AAPL' },
      { id: 'SIVB', delistedAt: '2023-03-28' },
    ],
    observations: [
      { entity: 'AAPL', decisionAt: '2023-02-15', availableAt: '2023-02-10', filingDate: '2023-02-03', weight: 0.6 },
      { entity: 'SIVB', decisionAt: '2023-02-15', availableAt: '2023-02-10', weight: -0.4 },
    ],
    costs: {
      commissionBps: 5,
      slippageBps: 5,
      hasShortPositions: true,
      borrowFeeBps: 80,
      grossReturn: 0.14,
      netReturn: 0.115,
      annualizedTurnover: 4.2,
      tradeCount: 24,
    },
    split: {
      trainEnd: '2022-12-31',
      testStart: '2023-01-01',
      scalerFitEnd: '2022-12-31',
    },
  }
}

describe('backtest validity checker and finance-backtest verifier', () => {
  it('accepts a clean point-in-time backtest with delisted names and realistic costs', async () => {
    const clean = validBacktestFixture()
    const report = checkBacktestValidity(clean)
    expect(report.valid).toBe(true)
    expect(report.findings).toEqual([])

    const verdict = await financeBacktestVerifier.run(clean, {} as never)
    expect(verdict.status).toBe('supported')

    const dataArtifact = toDataVerifierArtifact(clean)
    expect(dataArtifact.lookahead).toEqual({ decisionColumn: 'decisionAt', availableColumn: 'availableAt' })
    expect(dataArtifact.survivorship?.universe).toHaveLength(2)
  })

  it('catches lookahead bias, cutoff leakage, train/test leakage, survivorship bias, and missing costs', async () => {
    const leaky: FinanceBacktestArtifact = {
      name: 'leaky-strategy',
      periodStart: '2023-01-01',
      periodEnd: '2023-12-31',
      asOf: '2023-10-01',
      pointInTimeUniverse: false,
      universe: [
        { id: 'AAPL' },
        { id: 'SIVB', delistedAt: '2023-03-28' },
      ],
      observations: [
        { entity: 'AAPL', decisionAt: '2023-02-01', availableAt: '2023-02-05', filingDate: '2023-02-10', weight: -0.5 },
        { entity: 'AAPL', decisionAt: '2023-11-15', availableAt: '2023-11-10', weight: 0.5 },
      ],
      costs: {
        commissionBps: 0,
        slippageBps: 0,
        borrowFeeBps: 0,
        grossReturn: 0.30,
        netReturn: 0.30,
        annualizedTurnover: 120,
        tradeCount: 50,
      },
      split: {
        trainEnd: '2023-06-30',
        testStart: '2023-06-01',
        scalerFitEnd: '2023-12-31',
      },
    }
    const report = checkBacktestValidity(leaky)
    expect(report.valid).toBe(false)
    const codes = new Set(report.findings.map(f => f.code))
    expect(codes.has('LOOKAHEAD_BIAS')).toBe(true)
    expect(codes.has('TRAIN_TEST_LEAKAGE')).toBe(true)
    expect(codes.has('CUTOFF_VIOLATION')).toBe(true)
    expect(codes.has('SURVIVORSHIP_BIAS')).toBe(true)
    expect(codes.has('SURVIVORSHIP_UNIVERSE_UNVERIFIED')).toBe(true)
    expect(codes.has('MISSING_TRANSACTION_COSTS')).toBe(true)
    expect(codes.has('MISSING_SLIPPAGE_COSTS')).toBe(true)
    expect(codes.has('MISSING_BORROW_COSTS')).toBe(true)
    expect(codes.has('COST_ACCOUNTING_INCONSISTENT')).toBe(true)
    expect(codes.has('EXCESSIVE_TURNOVER')).toBe(true)

    const verdict = await financeBacktestVerifier.run(leaky, {} as never)
    expect(verdict.status).toBe('contradicted')
  })
})

describe('pack-finance Cordis plugin, bundled skills, templates, and MCP server', () => {
  it('loads all four bundled skills and exposes research-only role and duty templates', () => {
    const skills = loadFinanceSkills()
    expect(skills.map(skill => skill.name)).toEqual([...FINANCE_SKILL_NAMES])
    for (const skill of skills) {
      expect(skill.source).toBe('bundled')
      expect(skill.content.length).toBeGreaterThan(100)
    }

    const roles = createFinanceRoleTemplates()
    expect(roles.map(r => r.id)).toEqual(['equity-analyst', 'quant-researcher', 'risk-analyst'])
    for (const role of roles) {
      expect(role.prohibitedActions).toEqual(['trade', 'payment', 'transfer'])
    }
    const duties = createFinanceDutyTemplates()
    expect(duties.length).toBe(3)
    expect(duties.every(d => d.duty.output === 'report-page')).toBe(true)
  })

  it('mounts services, verifiers, skills, autonomy classifier, and pre-execute barrier, and refuses trading keys before registration', async () => {
    // Load-time refusal prevents any registration.
    const badCtx = new Context()
    let loadError: unknown
    try {
      const plugin = createFinancePackPlugin({ env: { ALPACA_API_SECRET: 'secret-value' } })
      plugin.apply(badCtx, {})
    } catch (error: unknown) {
      loadError = error
    }
    expect(loadError).toBeInstanceOf(PackFinanceError)
    expect((loadError as PackFinanceError).code).toBe('FINANCE_TRADING_KEY_REFUSED')
    expect(badCtx.get('financeMarketData')).toBeUndefined()
    expect(badCtx.get('financePack')).toBeUndefined()

    // Clean mount attaches all optional integrations cleanly.
    const ctx = new Context()
    const registeredVerifiers: string[] = []
    const registeredSkills: string[] = []
    const classifiers: Array<(call: { toolName: string; input: unknown }) => unknown> = []
    const sinkGates: Array<(exec: { name: string; arguments: unknown }) => unknown> = []

    ctx.provide('verifiers', {
      register(id: string) {
        registeredVerifiers.push(id)
        return () => {}
      },
    } as never)
    ctx.provide('skills', {
      register(skill: { name: string }) {
        registeredSkills.push(skill.name)
        return () => {}
      },
    } as never)
    ctx.provide('autonomy', {
      registerClassifier(fn: (call: { toolName: string; input: unknown }) => unknown) {
        classifiers.push(fn)
        return () => {}
      },
      registerSinkGate(fn: (exec: { name: string; arguments: unknown }) => unknown) {
        sinkGates.push(fn)
        return () => {}
      },
    } as never)

    const fork = ctx.plugin(createFinancePackPlugin({ env: {} }), {})
    await fork

    expect(ctx.get('financeMarketData')).toBeDefined()
    expect(ctx.get('financePack')).toBeDefined()
    expect(registeredVerifiers).toEqual([FINANCE_BACKTEST_VERIFIER_ID])
    expect(registeredSkills).toEqual([...FINANCE_SKILL_NAMES])
    expect(classifiers).toHaveLength(1)
    expect(sinkGates).toHaveLength(1)
    expect(classifiers[0]?.({ toolName: 'place_order', input: {} })).toEqual({ kind: 'class', actionClass: 'trade' })
    expect(sinkGates[0]?.({ name: 'transfer_funds', arguments: {} })).toMatchObject({ policy: 'refuse' })

    // Verify tools/pre-execute waterfall hard-refuses trade/payment/transfer and delegates benign calls via next().
    const denied = await ctx.waterfall(
      'tools/pre-execute',
      { name: 'place_order', arguments: { symbol: 'AAPL', qty: 10 } } as never,
      async () => ({ kind: 'allow' as const }),
    )
    expect(denied).toMatchObject({
      kind: 'deny',
      info: { name: 'PackFinanceError', code: 'FINANCE_NEVER_ACTION_REFUSED' },
    })

    const allowed = await ctx.waterfall(
      'tools/pre-execute',
      { name: 'market_data_sec_xbrl', arguments: { cik: '320193', asOf: '2025-03-15' } } as never,
      async () => ({ kind: 'allow' as const }),
    )
    expect(allowed).toEqual({ kind: 'allow' })

    await fork.dispose()
    await ctx.fiber.dispose()
  })

  it('starts the read-only market-data MCP stdio server, refuses trading keys at startup, and lists all 11 tools', async () => {
    const stdinFail = new PassThrough()
    const stdoutFail = new PassThrough()
    await expect(startFinanceMcpServer({
      env: {
        [FINANCE_MCP_CONFIG_ENV]: JSON.stringify({ configuredKeys: [{ provider: 'binance', scopes: ['trade'], readOnly: false }] }),
      },
      stdin: stdinFail,
      stdout: stdoutFail,
    })).rejects.toMatchObject({ code: 'FINANCE_TRADING_KEY_REFUSED' })

    const stdin = new PassThrough()
    const stdout = new PassThrough()
    let output = ''
    stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8') })

    const handle = await startFinanceMcpServer({
      env: { [FINANCE_MCP_CONFIG_ENV]: JSON.stringify({ inspectProcessEnvKeys: false }) },
      stdin,
      stdout,
    })

    const sendRpc = (msg: unknown): void => {
      stdin.write(`${JSON.stringify(msg)}\n`)
    }
    sendRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } },
    })
    sendRpc({ jsonrpc: '2.0', method: 'notifications/initialized' })
    sendRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })

    await new Promise(resolve => setTimeout(resolve, 60))
    const lines = output.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { id?: number; result?: { tools?: Array<{ name: string }> } })
    const listResponse = lines.find(line => line.id === 2)
    const toolNames = listResponse?.result?.tools?.map(tool => tool.name) ?? []
    expect(toolNames).toEqual([...FINANCE_MCP_TOOL_NAMES])
    expect(toolNames).toHaveLength(11)

    await handle.close()
  })
})
