/**
 * Verification of Google Colab integration: definition invariants, XSSI-prefixed `/tun/m/ccu-info` live CCU balance &
 * hourly burn rate, `/tun/m/assignments`, approval-gated GPU/TPU startup naming the accelerator, zero-CCU refusal,
 * Drive permission check, reclaimed runtime detection, and automatic idle runtime teardown.
 */

import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ColabIdleMonitor, createColabApp, parseColabJson } from '../src/apps/colab.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const xssi = (payload: unknown): string => `)]}'\n${JSON.stringify(payload)}`

describe('Google Colab integration', () => {
  it('satisfies every AppDefinition & bilingual presentation contract', () => {
    const app = createColabApp()
    expect(app.id).toBe('colab')
    expect(app.mark).toBe('colab')
    expect(app.summary.en.trim()).not.toBe('')
    expect(app.summary.zh.trim()).not.toBe('')
    expect(app.examples.length).toBeGreaterThanOrEqual(2)
    expect(app.auth[0]?.kind).toBe('oauth2')
    expect(app.auth[0]?.scopes).toContain('https://www.googleapis.com/auth/colaboratory')
    expect(app.auth[0]?.scopes).toContain('https://www.googleapis.com/auth/drive.file')
    for (const op of app.operations) {
      expect(op.id).toMatch(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/u)
      expect(op.title.en.trim()).not.toBe('')
      expect(op.title.zh.trim()).not.toBe('')
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
      if (op.effect !== 'read') expect(typeof op.preview).toBe('function')
      if (op.effect === 'read') expect(app.presentation?.results[op.id]).toBeDefined()
    }
    const startOp = app.operations.find(op => op.id === 'runtimes.start')
    expect(startOp?.requireApproval).toBe(true)
  })

  it('strips XSSI prefixes, reads live CCU balance & hourly rate, requires GPU-named approval, auto-stops idle runtimes, and detects Colab reclamation', async () => {
    let activeEndpoints = ['ep-gpu-01']
    const unassigned: string[] = []
    let balance = 95.5
    let driveStatus = 200

    const server = await appServer((req) => {
      if (req.path === '/tun/m/ccu-info') {
        return {
          body: xssi({
            currentBalance: balance,
            consumptionRateHourly: 1.96,
            assignmentsCount: activeEndpoints.length,
            eligibleGpus: ['T4', 'L4', 'A100'],
            eligibleTpus: ['V5E1'],
          }),
        }
      }
      if (req.path === '/tun/m/assignments') {
        return {
          body: xssi({
            assignments: activeEndpoints.map(ep => ({
              endpoint: ep,
              accelerator: 'A100',
              shape: 'HM',
              createdAt: '2026-12-28T06:00:00Z',
            })),
          }),
        }
      }
      if (req.path === '/tun/m/assign' && req.method === 'POST') {
        activeEndpoints = [...activeEndpoints, 'ep-a100-new']
        return { body: xssi({ endpoint: 'ep-a100-new', accelerator: 'A100' }) }
      }
      if (req.path.startsWith('/tun/m/unassign/') && req.method === 'POST') {
        const ep = req.path.slice('/tun/m/unassign/'.length)
        unassigned.push(ep)
        if (!activeEndpoints.includes(ep)) return { status: 404, json: { error: 'not found' } }
        activeEndpoints = activeEndpoints.filter(item => item !== ep)
        return { status: 204, body: '' }
      }
      if (req.path === '/drive/v3/about') {
        if (driveStatus !== 200) return { status: driveStatus, json: { error: 'forbidden' } }
        return { json: { user: { displayName: 'Researcher', emailAddress: 'researcher@example.invalid' } } }
      }
      return undefined
    })

    const monitor = new ColabIdleMonitor()
    const colab = createColabApp(monitor)
    const ctx = appContext(colab, { baseUrl: server.url, values: { accessToken: 'fake-google-token' } })

    // 1. Check & live CCU info read from Google's source (not hardcoded).
    const checked = await colab.check(ctx)
    expect(checked.account).toBe('Google Colab')
    expect(checked.detail?.en).toContain('95.5 CCU')

    const usage = await run(colab, 'usage.read', {}, ctx)
    expect(usage.data).toMatchObject([{
      balance: 95.5,
      consumptionRateHourly: 1.96,
      activeAssignmentsCount: 1,
      eligibleGpus: 'T4, L4, A100',
    }])

    // 2. Starting GPU runtime requires approval whose preview explicitly names the GPU kind.
    const started = await run(colab, 'runtimes.start', { accelerator: 'A100', highRam: true, idleTimeoutMinutes: 15 }, ctx)
    expect(started.preview).toContain('A100')
    expect(started.preview).toContain('High-RAM')
    expect(started.preview).toContain('15 min')
    expect(started.data).toMatchObject({ endpoint: 'ep-a100-new', accelerator: 'A100', hourlyRateCcu: 1.96 })
    expect(monitor.list(ctx.connection.id)).toHaveLength(1)

    // 3. When Google Colab takes a runtime away, runtimes.list detects reclamation.
    activeEndpoints = activeEndpoints.filter(ep => ep !== 'ep-a100-new')
    const listedAfterReclaim = await run(colab, 'runtimes.list', {}, ctx)
    expect(listedAfterReclaim.data).toContainEqual(expect.objectContaining({
      endpoint: 'ep-a100-new',
      status: 'reclaimed-by-colab',
    }))

    // 4. Stopping an already reclaimed runtime gives a clear reclaimed error.
    await expect(run(colab, 'runtimes.stop', { endpoint: 'ep-a100-new' }, ctx)).rejects.toThrow(/ORSUS_COLAB_RUNTIME_RECLAIMED/)

    // 5. Stopping an active runtime succeeds.
    const stopped = await run(colab, 'runtimes.stop', { endpoint: 'ep-gpu-01' }, ctx)
    expect(stopped.data).toEqual({ endpoint: 'ep-gpu-01', stopped: true })
    expect(unassigned).toContain('ep-gpu-01')

    // 6. Zero CCU refuses starting an ineligible paid GPU.
    balance = 0
    await expect(run(colab, 'runtimes.start', { accelerator: 'H100', highRam: false, idleTimeoutMinutes: 10 }, ctx))
      .rejects.toThrow(/ORSUS_COLAB_NO_CCU/)

    // 7. Drive permission check detects when Drive scope was not ticked (HTTP 403).
    expect((await run(colab, 'drive.check', {}, ctx)).data).toMatchObject([{ driveAccess: 'granted' }])
    driveStatus = 403
    await expect(run(colab, 'drive.check', {}, ctx)).rejects.toThrow(/ORSUS_COLAB_NO_DRIVE_SCOPE/)
    driveStatus = 401
    await expect(run(colab, 'drive.check', {}, ctx)).rejects.toThrow(/ORSUS_COLAB_SIGNIN_EXPIRED/)

    // 8. Verify idle auto-stop fires when timer elapses.
    const idleStop = vi.fn(async () => {})
    monitor.track({
      connectionId: 'conn-idle',
      endpoint: 'ep-idle-1',
      accelerator: 'T4',
      highRam: false,
      startedAt: Date.now(),
      idleTimeoutMinutes: 0.001,
      lastActiveAt: Date.now(),
    }, idleStop)
    await vi.waitFor(() => { expect(idleStop).toHaveBeenCalledTimes(1) })
    monitor.disposeAll()

    // 9. Malformed Colab response fails loudly with structured error.
    expect(() => parseColabJson(")]}'\n{not-json")).toThrow(/unreadable answer/i)
  })
})
