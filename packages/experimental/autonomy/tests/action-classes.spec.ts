import { describe, expect, it } from 'vitest'
import { STAGE2_ACTION_CLASSES, STAGE2_ACTION_POLICIES, isStage2ActionClass, stage2ClassOf } from '../src/action-classes.ts'
import { AutonomyNeverClassChanged, AutonomySensitiveClassRelaxed } from '../src/errors.ts'
import { DEFAULT_MERGE_DEPLOY_PATTERNS } from '../src/classifier.ts'
import { AutonomyServiceImpl } from '../src/service.ts'
import { agentOf, boot, charter, textOf, turnToken } from './harness.ts'

describe('Stage 2 action classes', () => {
  it('without a registered policy keeps never classes closed and holds the others for approval', () => {
    const service = new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true)
    expect(service.actionClassPolicy('trade')).toEqual(STAGE2_ACTION_POLICIES.trade)
    expect(service.actionClassPolicy('publish')).toEqual({ kind: 'sensitive', charterClass: 'workforce' })
  })

  it('names a policy for every class and recognizes only those', () => {
    for (const actionClass of STAGE2_ACTION_CLASSES) expect(STAGE2_ACTION_POLICIES[actionClass]).toBeDefined()
    expect(isStage2ActionClass('publish')).toBe(true)
    expect(isStage2ActionClass('spend')).toBe(false)
  })

  it('maps the tools of the identifiers table, narrowing by argument', () => {
    expect(stage2ClassOf('environment', { action: 'request_change' })).toBe('environment-widen')
    expect(stage2ClassOf('environment', { action: 'status' })).toBeUndefined()
    expect(stage2ClassOf('environment', 'not an object')).toBeUndefined()
    expect(stage2ClassOf('image_generate', {})).toBe('media-generate')
    expect(stage2ClassOf('campaign', { action: 'package' })).toBe('publish')
    expect(stage2ClassOf('read', {})).toBeUndefined()
  })

  it('bounds routine classes by their charter class and keeps never classes at level zero', async () => {
    const host = await boot()
    const { service } = host
    expect(service.actionClassPolicy('spend')).toEqual({ kind: 'routine', charterClass: 'spend' })
    expect(service.actionClassPolicy('media-generate').charterClass).toBe('spend')
    expect(service.actionClassPolicy('payment').kind).toBe('never')
    const agent = agentOf('p1', host.ctx)
    host.bind(agent, charter({ spend: 3 }))
    agent.session.append('turn/start', { turn: 1 })
    service.noteInput(agent.session, turnToken(service, agent.session), 'verified')
    expect(service.evaluate(agent, 'image_generate', {}, charter({ spend: 3 })).effectiveLevel).toBe(3)
    service.declare('wire', 'transfer')
    expect(service.evaluate(agent, 'wire', {}, charter({ spend: 4 })).effectiveLevel).toBe(0)
  })

  it('fails closed for an unregistered class, and restores a replaced policy on dispose', async () => {
    const host = await boot()
    const { service } = host
    const dispose = service.registerActionClass('publish', { kind: 'never', charterClass: undefined })
    expect(service.actionClassPolicy('publish').kind).toBe('never')
    dispose()
    dispose()
    expect(service.actionClassPolicy('publish')).toEqual(STAGE2_ACTION_POLICIES.publish)
    const first = service.registerActionClass('publish', { kind: 'never', charterClass: undefined })
    const second = service.registerActionClass('publish', { kind: 'sensitive', charterClass: 'merge-deploy' })
    first()
    expect(service.actionClassPolicy('publish').charterClass).toBe('merge-deploy')
    second()
    expect(service.actionClassPolicy('publish').kind).toBe('never')
    first()
    expect(() => service.registerActionClass('trade', { kind: 'sensitive', charterClass: 'workforce' })).toThrow(AutonomyNeverClassChanged)
  })

  it('refuses to relax a sensitive class to routine, so no plugin can remove the decision of one call', async () => {
    const { service } = await boot()
    for (const actionClass of STAGE2_ACTION_CLASSES.filter(candidate => STAGE2_ACTION_POLICIES[candidate].kind === 'sensitive')) {
      expect(() => service.registerActionClass(actionClass, { kind: 'routine', charterClass: 'read' })).toThrow(AutonomySensitiveClassRelaxed)
      expect(service.actionClassPolicy(actionClass).kind).toBe('sensitive')
    }
    // A routine class stays replaceable, and a sensitive class may change its bounding charter class.
    const dispose = service.registerActionClass('media-generate', { kind: 'routine', charterClass: 'read' })
    expect(service.actionClassPolicy('media-generate').charterClass).toBe('read')
    dispose()
  })

  it('treats external-send as a sensitive charter class that keeps its own level bound, registered or not', () => {
    const service = new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true)
    expect(service.actionClassPolicy('external-send')).toEqual({ kind: 'sensitive', charterClass: 'external-send' })
    expect(isStage2ActionClass('external-send')).toBe(true)
    expect(service.actionClassPolicy('message-human')).toEqual({ kind: 'routine', charterClass: 'message-human' })
  })

  it('refuses a never class and asks per call for a sensitive class even at level 4 and in full mode', async () => {
    const host = await boot({}, ['environment'])
    const agent = agentOf('p2', host.ctx)
    host.bind(agent, charter({ workforce: 4 }))
    agent.session.append('turn/start', { turn: 1 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
    // No inbox is mounted, so a sensitive call that needs a human is refused instead of running.
    const asked = await host.run(agent, 'environment', { action: 'request_change' })
    expect(asked.error?.info?.code).toBe('AUTONOMY_NO_INBOX')
    expect(textOf(asked)).toContain('needs a human approval')
    // A tool nothing classifies is an external send, which also needs a decision of its own, so it is refused without an inbox.
    const fallback = await host.run(agent, 'environment', { action: 'status' })
    expect(fallback.error?.info?.code).toBe('AUTONOMY_NO_INBOX')
    host.service.declare('buy', 'purchase-confirm')
    host.ctx.tools.register({
      name: 'buy', description: 'x', parameters: {}, output: { schema: { type: 'string' }, render: () => [] },
      execute: () => Promise.resolve('ran'),
    })
    expect((await host.run(agent, 'buy')).error?.info?.code).toBe('AUTONOMY_NEVER_CLASS')
  })

  it('exposes no activation to a foreground turn or a Session without a turn', async () => {
    const host = await boot()
    const agent = agentOf('p3', host.ctx)
    expect(host.service.activationOf(agent.session)).toBeUndefined()
    agent.session.append('turn/start', { turn: 1 })
    expect(host.service.activationOf(agent.session)).toBeUndefined()
  })
})
