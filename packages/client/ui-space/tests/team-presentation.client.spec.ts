/** The translated Teams view preserves actual operation facts and user-authored details. */
import { expect, it } from 'vitest'
import { TaskEvidenceCandidateId } from '@moonweaveai/cantilune-space'
import { teamActivityText, teamActivitySummary, teamTaskLabel } from '../src/client/team-presentation.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { en, zh } from '../src/client/locales.ts'
import { api } from './space-api.ts'

it('keeps completed, cancelled, and reopened task labels separate from historical progress', async () => {
  const tasks = [
    { status: 'done', stage: 'Awaiting acceptance' },
    { status: 'cancelled', stage: 'Reviewing source material' },
    { status: 'queued', stage: 'Awaiting acceptance' },
    { status: 'rework', stage: 'Accepted' },
    { status: 'running', stage: 'Checking source citations' },
    { status: 'review', stage: null },
    { status: 'review', stage: null, acceptanceReason: 'recheck_required' },
    { status: 'review', stage: null, acceptanceReason: 'artifact_changed' },
    { status: 'review', stage: null, acceptanceReason: 'evidence_missing' },
    { status: 'review', stage: null, acceptanceReason: 'recheck_required',
      historicalAcceptance: { accepted: true, acceptedAt: '2026-10-30T00:00:00Z', acceptedBy: 'owner', decisionId: 'original' } },
    { status: 'review', stage: null, acceptanceReason: 'artifact_changed',
      historicalAcceptance: { accepted: true, acceptedAt: '2026-10-30T00:00:00Z', acceptedBy: 'owner', decisionId: 'original' } },
    { status: 'review', stage: null, acceptanceReason: 'evidence_missing',
      historicalAcceptance: { accepted: true, acceptedAt: '2026-10-30T00:00:00Z', acceptedBy: 'owner', decisionId: 'original' } },
    { status: 'cancelled', stage: null, verificationFor: { projectRunId: 'previous-project-run', projectId: 'project',
      kind: 'milestone', milestoneId: 'review' } },
    { status: 'review', stage: 'Checking retained final delivery', verificationFor: { projectRunId: 'current-project-run',
      projectId: 'project', kind: 'delivery', milestoneId: null } },
    { status: 'done', stage: null, workingCopy: { candidateId: TaskEvidenceCandidateId('selected-evidence'),
      changed: false, outputPageIds: [], inputPageIds: [] } },
    { status: 'done', stage: null, workingCopy: { candidateId: TaskEvidenceCandidateId('selected-evidence'),
      changed: true, outputPageIds: ['shared-report'], inputPageIds: [] } },
    { status: 'done', stage: null, workingCopy: { candidateId: TaskEvidenceCandidateId('selected-evidence'),
      changed: true, outputPageIds: [], inputPageIds: ['fixed-feedback'] } },
  ] as const
  const labels = [zh, en].map(dictionary => tasks.map(task => teamTaskLabel(task, key => dictionary[key])))
  expect(labels[0]).toEqual([zh['status.done'], zh['status.cancelled'], zh['status.queued'], zh['status.rework'],
    'Checking source citations', zh['status.review'], zh['teams.acceptance.recheck_required'],
    zh['teams.acceptance.artifact_changed'], zh['teams.acceptance.evidence_missing'],
    zh['teams.acceptance.historical.recheck_required'], zh['teams.acceptance.historical.artifact_changed'],
    zh['teams.acceptance.historical.evidence_missing'], `${zh['teams.verification.milestone']} · ${zh['status.cancelled']}`,
    `${zh['teams.verification.delivery']} · Checking retained final delivery`, zh['teams.acceptance.selectedAccepted'],
    zh['teams.acceptance.workingChanged'], zh['teams.acceptance.selectedAccepted']])
  expect(labels[1]).toEqual([en['status.done'], en['status.cancelled'], en['status.queued'], en['status.rework'],
    'Checking source citations', en['status.review'], en['teams.acceptance.recheck_required'],
    en['teams.acceptance.artifact_changed'], en['teams.acceptance.evidence_missing'],
    en['teams.acceptance.historical.recheck_required'], en['teams.acceptance.historical.artifact_changed'],
    en['teams.acceptance.historical.evidence_missing'], `${en['teams.verification.milestone']} · ${en['status.cancelled']}`,
    `${en['teams.verification.delivery']} · Checking retained final delivery`, en['teams.acceptance.selectedAccepted'],
    en['teams.acceptance.workingChanged'], en['teams.acceptance.selectedAccepted']])
  await expect(JSON.stringify(labels, null, 2) + '\n').toMatchFileSnapshot('./expected/team-task-status.txt')
})

it('localizes real audit operations, outcomes, and the local actor while retaining names and notes', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Activity presentation')
    await store.createPage('content', 'Source evidence')
    await store.save('The original evidence remains in the document.')
    await store.saveAgent({ name: 'Evidence partner', duty: 'Review sources', instructions: 'Retain source links.',
      modelId: 'provider/model', avatar: { kind: 'monogram' }, toolPreset: 'workspace-write' })
    const spaceId = store.getSnapshot().spaceId!
    await host.space.recordTeamActivity(spaceId, 'owner', 'member-responsibility', null, 'Check the original source before approval.')
    const person = await host.space.inviteMember(spaceId, 'owner', 'Source reviewer', 'member', 'isolated-password')
    await host.space.recordTeamActivity(spaceId, person.principalId, 'human-task-submit', null, 'Verified source page 12.')
    const items = host.space.teamActivity({ spaceId, actorId: 'owner', limit: 100, cursor: null }).items
    const visible = items.filter(item => ['agent-saved', 'create-page', 'append-revision', 'member-responsibility', 'human-task-submit'].includes(item.action))
      .toSorted((left, right) => left.action.localeCompare(right.action))
    const lines = [zh, en].map(dictionary => visible.map(item => teamActivityText(item, key => dictionary[key])))
    await expect(JSON.stringify(lines, null, 2)+'\n').toMatchFileSnapshot('./expected/team-activity.txt')
  } finally { await host.dispose() }
})

it('localizes persisted read, write, and assignment activity without exposing generated revision IDs or changing notes', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Agent page activity')
    await store.createPage('content', 'Source page')
    await store.save('Actual saved document')
    const state = store.getSnapshot()
    const spaceId = state.spaceId!
    const pageId = state.pageId!
    const revisionId = state.snapshot!.pages.find(page => page.id === pageId)!.headRevisionId
    const generated = `Saved revision ${revisionId}`
    for (const [action, detail] of [['write-page', generated], ['read-page', `Read revision ${revisionId}`],
      ['collaborator-task', 'Review the source before accepting.'], ['write-page', `failed: ${generated}`],
      ['write-page', `${generated}: keep this note`], ['collaborator-message', generated]]) {
      await host.space.recordTeamActivity(spaceId, 'owner', action!, pageId, detail!)
    }
    const items = host.space.teamActivity({ spaceId, actorId: 'owner', limit: 100, cursor: null }).items
    const visible = items.filter(item => ['write-page', 'read-page', 'collaborator-task', 'collaborator-message'].includes(item.action))
      .toSorted((left, right) => left.action.localeCompare(right.action) || left.detail.localeCompare(right.detail))
    const labels = [zh, en].map(dictionary => visible.map(item => teamActivityText(item, key => dictionary[key])))
    for (const dictionary of [zh, en]) {
      const write = visible.find(item => item.action === 'write-page' && item.detail === generated)!
      expect(teamActivityText(write, key => dictionary[key])).toMatchObject({ action: dictionary['teams.action.revision'],
        detail: dictionary['teams.action.revision'] })
      expect(teamActivitySummary(write, key => dictionary[key])).toBe(dictionary['teams.action.revision'])
      for (const item of visible.filter(item => item.action === 'collaborator-message' || item.detail.includes(':'))) {
        expect(teamActivityText(item, key => dictionary[key]).detail).toBe(item.detail)
        expect(teamActivitySummary(item, key => dictionary[key])).toContain(item.detail)
      }
    }
    const stable = labels.map(language => language.map(label => ({ ...label, detail: label.detail.replaceAll(revisionId, '<revision>') })))
    await expect(JSON.stringify(stable, null, 2) + '\n').toMatchFileSnapshot('./expected/team-page-activity.txt')
  } finally { await host.dispose() }
})

it('presents only the generated execution confirmation preview as waiting, retaining other denied and failed details', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Execution confirmation activity')
    const spaceId = store.getSnapshot().spaceId!
    for (const action of ['run', 'start-run']) {
      for (const detail of ['denied: confirm', 'denied: Confirmation rejected by reviewer', 'failed: Execution host unavailable']) {
        await host.space.recordTeamActivity(spaceId, 'owner', action, null, detail)
      }
    }
    const items = host.space.teamActivity({ spaceId, actorId: 'owner', limit: 100, cursor: null }).items
      .filter(item => item.action === 'run' || item.action === 'start-run')
    for (const dictionary of [zh, en]) {
      for (const item of items) {
        const label = teamActivityText(item, key => dictionary[key])
        if (item.detail === 'denied: confirm') {
          expect(label.action).toBe(dictionary['teams.action.executionRequested'])
          expect(label.detail).toBe(dictionary['teams.detail.waitingConfirm'])
        } else {
          expect(label.action).toBe(dictionary['teams.action.started'])
          expect(label.detail).toContain(item.detail.split(': ')[1])
          expect(label.detail).not.toBe(dictionary['teams.detail.waitingConfirm'])
        }
      }
    }
    const labels = items.toSorted((left, right) => left.action.localeCompare(right.action) || left.detail.localeCompare(right.detail))
    await expect(JSON.stringify([zh, en].map(dictionary => labels.map(item => teamActivityText(item, key => dictionary[key]))), null, 2) + '\n')
      .toMatchFileSnapshot('./expected/team-execution-confirmation.txt')
  } finally { await host.dispose() }
})
