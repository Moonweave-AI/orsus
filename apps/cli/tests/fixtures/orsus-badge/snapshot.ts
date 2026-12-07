import { fileURLToPath } from 'node:url'
import { agentEvents, type Agent } from '@moonweaveai/orsus-agent'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { boot, loadOverlayPatches } from '@moonweaveai/orsus-app-boot'
import { SessionId } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-skill'
import type {} from '@moonweaveai/orsus-tools'
import { unsupportedInbox } from '@moonweaveai/orsus-agent-loop-testkit'

const overlayPath = process.argv[2]
if (overlayPath === undefined) throw new Error('orsus-badge snapshot requires an overlay path')
const rootConfigPath = fileURLToPath(new URL('../../../../../packages/bundle/base/tests/fixtures/root.cordis.yml', import.meta.url))
const basePatchPath = fileURLToPath(new URL('../../../../../packages/bundle/base/cordis.patch.yml', import.meta.url))
// The fixture owns the optional provider; the base bundle has no dependency on it.
const overlays = loadOverlayPatches('orsus-badge-snapshot', overlayPath).map(patch => patch.insert === undefined ? patch : {
  ...patch,
  insert: patch.insert.map(row => row.name === '@moonweaveai/orsus-skill-badge'
    ? { ...row, name: import.meta.resolve('@moonweaveai/orsus-skill-badge') }
    : row),
})
const ctx = await boot('orsus-badge-snapshot', rootConfigPath, [
  ...loadOverlayPatches('orsus-badge-snapshot', basePatchPath),
  ...overlays,
])

try {
  const agentId = SessionId('orsus-badge-snapshot')
  const session = ctx.sessions.create(agentId, { meta: { cwd: process.cwd() } })
  const agent: Agent = {
    ctx,
    id: agentId,
    options: {},
    session,
    inbox: unsupportedInbox(),
    status: 'idle',
    send: () => {},
    followup: () => {},
    steer: () => {},
    inject: () => { throw new Error('orsus-badge snapshot must receive the catalog at the step boundary') },
    cancel: () => {},
    runMaintenance: job => job(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  const decision = await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    { messages: [], turn: 1, step: 1, signal: new AbortController().signal },
    () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
  )
  const catalog = decision.kind === 'enter'
    ? decision.messages.find(message => message.role === 'user'
      && message.source.kind === 'skill-catalog')?.content
    : undefined
  const summary = (await ctx.skills.list()).find(skill => skill.name === 'orsus-badge')
  const result = await ctx.tools.execute({
    callId: ToolCallId('orsus-badge-snapshot'),
    name: 'skill',
    arguments: { name: 'orsus-badge' },
    signal: new AbortController().signal,
  })
  process.stdout.write(`${JSON.stringify({ catalog: catalog ?? null, summary: summary ?? null, result })}\n`)
} finally {
  await ctx.fiber.dispose()
}
