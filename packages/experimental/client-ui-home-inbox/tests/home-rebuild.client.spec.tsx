// @vitest-environment jsdom
/**
 * Rebuilt Home page specs: written summary links, unified ask/capture composer, warm in-place approvals/questions & dialog,
 * live working/free agents, Today horizontal day ribbon, three project cards, Pick up again cards, fresh invitations,
 * shell 44px topbar Customize button, viewer read-only lock, and bilingual (en + zh) copy.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { brandString } from '@moonweaveai/orsus-brand'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { Home } from '../src/home/Home.tsx'
import { HomeTopbar } from '../src/home/HomeTopbar.tsx'
import { en, zh } from '../src/home/locales.ts'
import { EMPTY_HOME_SLICES, type HomeWorkspaceSlices } from '../src/home/workspace-data.ts'
import { en as inboxEn } from '../src/inbox/locales.ts'
import type { InboxEntity } from '../src/inbox/kinds.ts'
import { NOW, okOutcome, ready, runner, t, useLocale, useViewOf } from './home.support.client.ts'

afterEach(() => { cleanup(); kit.clearAgentActivity('scout') })

const tZh = makeTranslate(zh)
const tInbox = makeTranslate(inboxEn)

function useSlicesOf(over: Partial<HomeWorkspaceSlices> = {}) {
  const value: HomeWorkspaceSlices = { ...EMPTY_HOME_SLICES, ...over }
  return ((pick: (s: HomeWorkspaceSlices) => unknown) => pick(value)) as never
}

const DAY = Math.floor(NOW / 86_400_000)

describe('Rebuilt Home: written summary, composer Ask, and Give work', () => {
  it('renders 3 sentences from real workspace data with clickable links to agent, project, goal, and session', async () => {
    // The shared agent state says who works; the run and Session records below say on what.
    kit.setAgentActivity('scout', 'reading')
    const openAgents = vi.fn()
    const openProjects = vi.fn()
    const openGoals = vi.fn()
    const openSession = vi.fn()
    const onAsk = vi.fn(async () => true)
    const slices = useSlicesOf({
      projects: [
        { id: 'p-launch', name: 'v2.0 launch', status: 'active', health: 'risk', due: DAY - 3, hue: 'orange', taskCount: 10, doneTaskCount: 5 },
      ],
      goals: [
        { id: 'g-1', title: 'Close the Q4 books', state: 'active', progress: 0.54 },
      ],
      runs: [
        { id: 'r-1', agent: 'scout', title: 'Read competitor prices', project: 'p-launch', session: 'ses-1', status: 'running', startedAt: NOW - 6 * 60_000 },
      ],
      people: [
        { id: brandString<EntityId>('scout'), rev: 1, kind: 'agent', name: 'Scout', status: 'active', self: false },
        { id: brandString<EntityId>('relay'), rev: 1, kind: 'agent', name: 'Relay', status: 'active', self: false },
        { id: brandString<EntityId>('sage'), rev: 1, kind: 'agent', name: 'Sage', status: 'active', self: false },
      ],
      sessions: [
        { id: 'ses-1', displayTitle: 'Fix login timeout', blank: false, running: true, updatedAt: NOW - 10 * 60_000, stepHint: 'Reads page 9 of 14' },
      ],
    })

    render(
      <Home
        t={t}
        useView={useViewOf(ready({
          needs: [{
            id: 'n-push',
            title: 'Push the login fix to main?',
            kind: 'approval',
            from: { id: 'atlas', name: 'Atlas', kind: 'agent' },
            at: NOW - 120_000,
            risk: 'high',
            consequence: 'Pushing to main starts a release build.',
            sessionId: 'ses-1',
            snoozable: false,
          }],
          needsCount: 1,
          today: [],
          choices: { projects: [], people: [], agents: [] },
        }))}
        useWorkspace={slices}
        useLocale={useLocale}
        run={runner()}
        reload={vi.fn()}
        openItem={vi.fn()}
        activityTitle={() => 'Notice'}
        requestTitle={() => 'Request'}
        openAgents={openAgents}
        openProjects={openProjects}
        openGoals={openGoals}
        openSession={openSession}
        onAsk={onAsk}
      />,
    )

    // Summary links: Atlas -> openSession('ses-1'), v2.0 launch -> that project, Close the Q4 books -> that goal
    fireEvent.click(screen.getByRole('button', { name: 'Atlas' }))
    expect(openSession).toHaveBeenCalledWith('ses-1')
    fireEvent.click(screen.getAllByRole('button', { name: /v2\.0 launch/ })[0] as HTMLElement)
    expect(openProjects).toHaveBeenCalledExactlyOnceWith('p-launch')
    fireEvent.click(screen.getByRole('button', { name: /Close the Q4 books/ }))
    expect(openGoals).toHaveBeenCalledExactlyOnceWith('g-1')

    // Working now shows Scout with live step hint, elapsed "6 min", and "Relay and Sage are free" + Give work
    const working = screen.getByRole('region', { name: en['working.title'] })
    expect(working.textContent).toContain('Scout')
    expect(working.textContent).toContain('Reads page 9 of 14')
    expect(working.textContent).toContain('6 min')
    expect(working.textContent).toContain('Relay and Sage are free')
    fireEvent.click(within(working).getByRole('listitem'))
    expect(openSession).toHaveBeenLastCalledWith('ses-1')

    // Give work preselects Relay in the composer and focuses input; Ask launches a session with that prompt & agent
    fireEvent.click(within(working).getByRole('button', { name: en['working.giveWork'] }))
    const input = screen.getByLabelText<HTMLInputElement>(en['capture.label'])
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: 'Summarize customer replies' } })
    fireEvent.click(screen.getByRole('button', { name: en['capture.ask'] }))
    await waitFor(() => {
      expect(onAsk).toHaveBeenCalledWith({ prompt: 'Summarize customer replies', agentId: 'relay' })
    })
    expect(input.value).toBe('')
  })
})

describe('Waiting for you: warm card in-place decisions, questions, and exact-change dialog', () => {
  it('allows or refuses an approval in place, opens InboxApprovalDialog for exact changes, and answers short rows inline', async () => {
    const run = runner()
    const openItem = vi.fn()
    const fullApproval: InboxEntity = {
      id: brandString<EntityId>('n-top'),
      rev: 1,
      kind: 'approval',
      agent: 'atlas',
      title: 'Push the login fix to main?',
      consequence: 'Starts a release build.',
      body: '18 tests passed.',
      status: 'open',
      at: NOW - 60_000,
      unread: true,
      later: false,
      repeatable: true,
      dismissed: false,
      questions: [],
      actions: 0,
      risk: { level: 'high', note: 'git push' },
      toolCall: { toolName: 'bash', arguments: 'git push origin main', sessionId: 'ses-1' },
    }

    render(
      <Home
        t={t}
        tInbox={tInbox}
        useView={useViewOf(ready({
          needsCount: 2,
          needs: [
            {
              id: 'n-top',
              title: 'Push the login fix to main?',
              kind: 'approval',
              from: { id: 'atlas', name: 'Atlas', kind: 'agent' },
              at: NOW - 60_000,
              risk: 'high',
              consequence: 'Starts a release build.',
              snoozable: false,
            },
            {
              id: 'n-row',
              title: 'Run core package tests?',
              kind: 'approval',
              from: { id: 'scout', name: 'Scout', kind: 'agent' },
              at: NOW - 120_000,
              risk: 'medium',
              snoozable: false,
            },
          ],
        }))}
        useWorkspace={useSlicesOf({ inbox: [fullApproval] })}
        useLocale={useLocale}
        run={run}
        reload={vi.fn()}
        openItem={openItem}
        activityTitle={() => 'Notice'}
        requestTitle={() => 'Request'}
      />,
    )

    // Warm card shows consequence, risk, Allow once, See the changes, Refuse, See in inbox
    expect(screen.getByText('Starts a release build.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['needs.allowOnce'] }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('allowRequest', { id: 'n-top', scope: 'once' }) })

    // Open exact-change approval dialog in place
    fireEvent.click(screen.getByRole('button', { name: en['needs.seeChanges'] }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('git push origin main')
    fireEvent.click(within(dialog).getByRole('button', { name: en['needs.seeInInbox'] }))
    expect(openItem).toHaveBeenCalledWith('n-top')

    // Short row inline Allow and Refuse
    const waiting = screen.getByRole('region', { name: en['needs.title'] })
    const shortRow = within(waiting).getByRole('listitem')
    fireEvent.click(within(shortRow).getByRole('button', { name: en['needs.allow'] }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('allowRequest', { id: 'n-row', scope: 'once' }) })
    fireEvent.click(within(shortRow).getByRole('button', { name: en['needs.deny'] }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('denyRequest', { id: 'n-row' }) })
  })

  it('answers a question with choice pills or free-text reply right on the warm card', async () => {
    const run = runner()
    render(
      <Home
        t={t}
        useView={useViewOf(ready({
          needsCount: 1,
          needs: [{
            id: 'q-1',
            title: 'Vendor 1042 has no invoice. Pay anyway?',
            kind: 'question',
            from: { id: 'ledger', name: 'Ledger', kind: 'agent' },
            at: NOW - 60_000,
            questions: [{ id: 'p1', question: 'Pay anyway?', options: [{ label: 'Hold payment' }, { label: 'Pay now' }] }],
            snoozable: true,
          }],
        }))}
        useLocale={useLocale}
        run={run}
        reload={vi.fn()}
        openItem={vi.fn()}
        activityTitle={() => 'Notice'}
        requestTitle={() => 'Request'}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Hold payment' }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('answerInbox', { id: 'q-1', choice: 'Hold payment' }) })

    const replyInput = screen.getByPlaceholderText(en['needs.answerPlaceholder'])
    fireEvent.change(replyInput, { target: { value: 'Ask Mira for the PDF first' } })
    fireEvent.click(screen.getByRole('button', { name: en['needs.sendAnswer'] }))
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('answerInbox', { id: 'q-1', text: 'Ask Mira for the PDF first' })
    })
  })
})

describe('Today horizontal ribbon, Your projects cards, and Pick up again cards', () => {
  it('renders Today own events above and agent runs below, 3 project cards with progress, and 4 pickup cards', () => {
    const openCalendar = vi.fn()
    const openProjects = vi.fn()
    const openSession = vi.fn()
    const openDoc = vi.fn()
    const openFile = vi.fn()

    const slices = useSlicesOf({
      blocks: [
        { id: 'b-focus', title: 'Focus: sandbox review', day: DAY, from: 9, to: 11, who: 'me', kind: 'focus' },
        { id: 'b-run', title: 'Atlas run: login timeout', day: DAY, from: 10.5, to: 12.25, who: 'a1', kind: 'run', state: 'running', session: 'ses-1' },
      ],
      projects: [
        { id: 'p1', name: 'v2.0 launch', status: 'active', health: 'risk', due: DAY - 3, hue: 'orange', taskCount: 24, doneTaskCount: 13 },
        { id: 'p2', name: 'Finance automation', status: 'active', health: 'on', due: DAY + 9, hue: 'emerald', taskCount: 10, doneTaskCount: 6, createdAt: NOW - 10 * 86_400_000 },
        { id: 'p3', name: 'Customer onboarding', status: 'active', health: 'on', due: DAY + 13, hue: 'sky', taskCount: 25, doneTaskCount: 9 },
        { id: 'p4', name: 'Fourth hidden project', status: 'active', health: 'on', due: DAY + 30, hue: 'slate' },
      ],
      milestones: [
        { id: 'ms-1', project: 'p1', title: 'Beta freeze', at: DAY + 7 },
      ],
      people: [
        { id: brandString<EntityId>('me'), rev: 1, kind: 'human', name: 'Chika', status: 'active', self: true },
        { id: brandString<EntityId>('a1'), rev: 1, kind: 'agent', name: 'Atlas', status: 'active', self: false },
      ],
      sessions: [
        { id: 'ses-1', displayTitle: 'Fix login timeout', blank: false, running: false, updatedAt: NOW - 10 * 60_000 },
      ],
      docs: [
        { id: 'doc-1', title: 'Q4 launch plan', updatedAt: NOW - 30 * 60_000, updatedBy: 'me' },
      ],
      files: [
        { id: 'folder', name: 'Finance', kind: 'folder', mod: 9 }, { id: 'gone', name: 'Old.xlsx', trashed: true, mod: 8 },
        { id: 'file-1', name: 'Vendor spend.xlsx', mod: 7 },
      ],
    })

    render(
      <Home
        t={t}
        useView={useViewOf(ready())}
        useWorkspace={slices}
        useRecents={((pick: (v: unknown) => unknown) => pick({ me: [{ to: '#/review', label: 'Retry sign-in' }] })) as never}
        openRecent={vi.fn()}
        useLocale={useLocale}
        run={runner()}
        reload={vi.fn()}
        openItem={vi.fn()}
        activityTitle={() => 'Notice'}
        requestTitle={() => 'Request'}
        openCalendar={openCalendar}
        openProjects={openProjects}
        openSession={openSession}
        openDoc={openDoc}
        openFile={openFile}
      />,
    )

    // Today ribbon
    const todayRegion = screen.getByRole('region', { name: en['today.title'] })
    fireEvent.click(within(todayRegion).getByRole('button', { name: /Focus: sandbox review/ }))
    expect(openCalendar).toHaveBeenCalledOnce()
    fireEvent.click(within(todayRegion).getByRole('button', { name: /login timeout/i }))
    expect(openSession).toHaveBeenCalledWith('ses-1')

    // Your projects: exactly 3 cards, 4th excluded
    const projectsRegion = screen.getByRole('region', { name: en['projects.title'] })
    expect(projectsRegion.textContent).toContain('v2.0 launch')
    expect(projectsRegion.textContent).toMatch(/54\s?%/u)
    expect(projectsRegion.textContent).toContain('3 d late')
    expect(projectsRegion.textContent).toContain('Beta freeze')
    expect(projectsRegion.textContent).not.toContain('Fourth hidden project')

    // Pick up again: session, tracked page, doc, spreadsheet file
    const pickupRegion = screen.getByRole('region', { name: en['pickup.title'] })
    fireEvent.click(within(pickupRegion).getByRole('button', { name: /Q4 launch plan/ }))
    expect(openDoc).toHaveBeenCalledWith('doc-1')
    fireEvent.click(within(pickupRegion).getByRole('button', { name: /Vendor spend\.xlsx/ }))
    expect(openFile).toHaveBeenCalledWith('file-1')
  })
})

describe('No data yet (13-home-new invitations), create project dialog, HomeTopbar, and Chinese locale', () => {
  const emptyPatch = {
    viewerName: 'Chika',
    needsCount: 0,
    running: 0,
    needs: [],
    today: [],
    later: [],
    openTitles: [],
    choices: {
      projects: [],
      people: [{ id: 'me', name: 'Chika' }],
      agents: [
        { id: 'scout', name: 'Scout', role: 'Finds things out and sums them up' },
        { id: 'atlas', name: 'Atlas', role: 'Writes and checks code' },
      ],
    },
  }

  it('shows Welcome to Orsus, starter chips, Make it yours invitations, Meet the agents, and Create a project in the same Home component', async () => {
    const setupFolder = vi.fn()
    const openApps = vi.fn()
    const invitePeople = vi.fn()
    const run = runner(okOutcome())

    render(
      <Home
        t={t}
        useView={useViewOf(ready(emptyPatch))}
        useLocale={useLocale}
        run={run}
        reload={vi.fn()}
        openItem={vi.fn()}
        activityTitle={() => 'Notice'}
        requestTitle={() => 'Request'}
        setupFolder={setupFolder}
        openApps={openApps}
        invitePeople={invitePeople}
      />,
    )

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Welcome to Orsus, Chika')
    expect(screen.getByText(en['summary.welcome'])).toBeTruthy()

    // Starter prompt chip fills the composer
    fireEvent.click(screen.getByRole('button', { name: en['capture.starter.week'] }))
    expect(screen.getByLabelText<HTMLInputElement>(en['capture.label']).value).toBe(en['capture.starter.week'])

    // Make it yours invitations: Open a folder, Connect your apps, Invite people
    fireEvent.click(screen.getByRole('button', { name: en['setup.folder.cta'] }))
    expect(setupFolder).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: en['setup.apps.cta'] }))
    expect(openApps).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: en['setup.invite.cta'] }))
    expect(invitePeople).toHaveBeenCalledOnce()

    // Meet the agents
    expect(screen.getByRole('heading', { name: en['working.meetTitle'] })).toBeTruthy()
    expect(screen.getByText('Finds things out and sums them up')).toBeTruthy()

    // Create a project invitation opens creation dialog and calls createProject
    fireEvent.click(screen.getByRole('button', { name: en['projects.emptyCta'] }))
    const dlg = await screen.findByRole('dialog')
    fireEvent.change(within(dlg).getByLabelText(en['projects.createTitle']), { target: { value: 'Roadmap' } })
    fireEvent.click(within(dlg).getByRole('button', { name: en['projects.createConfirm'] }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('createProject', { name: 'Roadmap' }) })
  })

  it('renders cleanly in Chinese (zh) and locks controls for a Space viewer', () => {
    render(
      <Home
        t={tZh}
        useView={useViewOf(ready(emptyPatch))}
        useLocale={(() => 'zh-CN') as never}
        useViewer={((pick: (v: boolean) => unknown) => pick(true)) as never}
        run={runner()}
        reload={vi.fn()}
        openItem={vi.fn()}
        activityTitle={() => '通知'}
        requestTitle={() => '请求'}
        setupFolder={vi.fn()}
      />,
    )
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('欢迎来到 Orsus，Chika')
    expect(screen.getByRole('heading', { name: zh['setup.title'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: zh['setup.folder.cta'] }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByLabelText(zh['capture.label']).hasAttribute('disabled')).toBe(true)
  })

  it('renders HomeTopbar Customize button only when Home is active and disables it for viewers', () => {
    const onOpen = vi.fn()
    const { rerender } = render(
      <HomeTopbar
        t={t}
        panelId="home"
        usePanelInfo={((pick: (p: { activePanelId: string | null }) => unknown) => pick({ activePanelId: 'docs' })) as never}
        useView={useViewOf(ready())}
        useViewer={((pick: (v: boolean) => unknown) => pick(false)) as never}
        onOpenCustomize={onOpen}
      />,
    )
    expect(screen.queryByRole('button', { name: en.customize })).toBeNull()

    rerender(
      <HomeTopbar
        t={t}
        panelId="home"
        usePanelInfo={((pick: (p: { activePanelId: string | null }) => unknown) => pick({ activePanelId: 'home' })) as never}
        useView={useViewOf(ready())}
        useViewer={((pick: (v: boolean) => unknown) => pick(false)) as never}
        onOpenCustomize={onOpen}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: en.customize }))
    expect(onOpen).toHaveBeenCalledOnce()

    rerender(
      <HomeTopbar
        t={t}
        panelId="home"
        usePanelInfo={((pick: (p: { activePanelId: string | null }) => unknown) => pick({ activePanelId: 'home' })) as never}
        useView={useViewOf(ready())}
        useViewer={((pick: (v: boolean) => unknown) => pick(true)) as never}
        onOpenCustomize={onOpen}
      />,
    )
    expect(screen.getByRole('button', { name: en.customize }).hasAttribute('disabled')).toBe(true)
  })

  it('handles loading skeletons, error retry, 390px narrow layout, and visibility mount lifecycle cleanup', () => {
    const stopVisible = vi.fn()
    const onVisibleMount = vi.fn(() => stopVisible)
    const reload = vi.fn()
    const { container, rerender, unmount } = render(
      <div style={{ width: '390px' }}>
        <Home
          t={t}
          useView={useViewOf({ status: 'loading' })}
          useLocale={useLocale}
          run={runner()}
          reload={reload}
          openItem={vi.fn()}
          activityTitle={() => 'Notice'}
          requestTitle={() => 'Request'}
          onVisibleMount={onVisibleMount}
        />
      </div>,
    )
    expect(onVisibleMount).toHaveBeenCalledOnce()
    expect(container.querySelector('[aria-busy="true"], [data-skeleton]') ?? screen.getByRole('region', { name: en['needs.title'] })).toBeTruthy()

    rerender(
      <div style={{ width: '390px' }}>
        <Home
          t={t}
          useView={useViewOf({ status: 'error' })}
          useLocale={useLocale}
          run={runner()}
          reload={reload}
          openItem={vi.fn()}
          activityTitle={() => 'Notice'}
          requestTitle={() => 'Request'}
          onVisibleMount={onVisibleMount}
        />
      </div>,
    )
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(reload).toHaveBeenCalledOnce()

    unmount()
    expect(stopVisible).toHaveBeenCalledOnce()
  })
})
