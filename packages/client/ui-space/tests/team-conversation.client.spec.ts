// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { brandString } from '@moonweaveai/orsus-brand'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { afterEach, expect, it, vi } from 'vitest'
import type { TeamMember, TeamDispatchRecord } from '@moonweaveai/orsus-space/types'
import { createTeamConversation } from '../src/client/team-conversation.ts'
import { mentionedTeamMembers, parseTeamMemberReferences, teamMemberMention } from '../src/client/team-mentions.ts'

const members: TeamMember[] = [
  { id: 'human', kind: 'human', name: 'Ada', avatar: { kind: 'monogram' }, responsibility: 'Review', roleDescription: 'Review evidence', instructions: null,
    modelId: null, status: 'active', collaboratorIds: [], permissions: { readableScope: 'space', writableScope: 'space', toolPreset: null, role: 'member' } },
  { id: 'ai', kind: 'ai', name: 'Analyst', avatar: { kind: 'monogram' }, responsibility: 'Analyze', roleDescription: 'Analyze evidence', instructions: 'Use evidence',
    modelId: 'provider/model', status: 'active', collaboratorIds: [], permissions: { readableScope: 'space', writableScope: 'space', toolPreset: 'write', role: null } },
]
afterEach(() => { vi.unstubAllGlobals() })

it('parses existing member identities outside code and retains chip identities after a rename', () => {
  expect(mentionedTeamMembers('Ask @Ada and @Analyst. Ignore @Adaline and mail@Ada.', 'space', members, 'Unavailable').map(member => member.id))
    .toEqual(['human', 'ai'])
  expect(mentionedTeamMembers('`@Ada`\n\n```text\n@Analyst\n```', 'space', members, 'Unavailable')).toEqual([])
  const chip = teamMemberMention('space', members[0]!)
  const renamed = members.map(member => member.id === 'human' ? { ...member, name: 'Ada Lovelace' } : member)
  expect(parseTeamMemberReferences(chip)).toHaveLength(1)
  expect(mentionedTeamMembers(chip, 'space', renamed, 'Unavailable')[0]?.name).toBe('Ada Lovelace')
  expect(() => mentionedTeamMembers(chip, 'other', renamed, 'Unavailable')).toThrow('Unavailable')
  expect(() => mentionedTeamMembers('@Ada', 'space', [...members, { ...members[0]!, id: 'another-human' }], 'Ambiguous')).toThrow('Ambiguous')
})

it('discovers members without dispatch and reuses every recipient request id after a partial Send', async () => {
  vi.stubGlobal('crypto', { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) })
  const data = new Map<string, string>()
  const requests: { requestId: string; targetPrincipalId: string; text: string }[] = []
  let failSecond = true
  const journal = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
  }
  const options = { current: () => ({ spaceId: 'space', actorId: 'owner', members }), journal,
    section: 'Members', invalid: 'Unavailable', sent: 'Tasks created', failed: 'Inspect the task',
    onSent: () => undefined,
    async send(request: { requestId: string; targetPrincipalId: string; text: string }): Promise<TeamDispatchRecord & { id: string }> {
      requests.push(request)
      if (request.targetPrincipalId === 'ai' && failSecond) throw new Error('Response interrupted')
      return { id: request.requestId, requestId: request.requestId, spaceId: 'space', actorId: 'owner', targetPrincipalId: request.targetPrincipalId,
        text: request.text, sourceSessionId: null, contextPageIds: [], attachments: [], attachmentPageIds: [], taskPageId: `task-${request.targetPrincipalId}`, runId: null,
        state: 'sent', error: null, createdAt: '2026-10-25T00:00:00Z', updatedAt: '2026-10-25T00:00:00Z' }
    } }
  const first = createTeamConversation(options)
  const candidates = await first.source.candidates({ sessionId: brandString<SessionId>('draft') }, { query: '', position: 'inline', drilled: false, signal: new AbortController().signal })
  expect(candidates.map(candidate => candidate.name)).toEqual(['Ada', 'Analyst'])
  const other = await first.source.candidates({ sessionId: brandString<SessionId>('draft') }, { query: 'gemini', position: 'inline', drilled: false, signal: new AbortController().signal })
  expect(other).toEqual([])
  first.source.onPick({ candidate: candidates[0]!, session: { sessionId: brandString<SessionId>('draft') }, position: 'inline', via: 'menu', action: 'pick', span: { start: 0, end: 0, draftRev: 0 } })
  expect(requests).toEqual([])
  const request = { sessionId: null, text: 'Please @Ada review and @Analyst analyze.', attachmentCount: 0, serializeAttachments: async () => [], mode: 'queue' as const, signal: undefined }
  await expect(first.route(request)).rejects.toThrow('Response interrupted')
  const ids = requests.map(request => request.requestId)
  await first.dispose()
  failSecond = false
  const reopened = createTeamConversation(options)
  expect(await reopened.route(request)).toEqual({ kind: 'success', text: 'Tasks created' })
  expect(requests.slice(2).map(request => request.requestId)).toEqual(ids)
  expect(requests.every(request => request.text === 'Please @Ada review and @Analyst analyze.')).toBe(true)
  expect(data.size).toBe(0)
  expect(reopened.route({ ...request, text: 'Ordinary conversation' })).toBeUndefined()
  await expect(reopened.route({ ...request, attachmentCount: 1, serializeAttachments: async () => [{ type: 'image', mediaType: 'image/png', data: 'AA==', name: 'one.png' }] })).resolves.toEqual({ kind: 'success', text: 'Tasks created' })
  await reopened.dispose()
})
