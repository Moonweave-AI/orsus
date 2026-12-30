// @vitest-environment jsdom
/**
 * Regressions for InputBar and ConversationContent working-folder integration:
 * pending-location Send gate, pending branch suppression, Choose folder state,
 * device-first slot order, and hero location title derivation.
 */
import './control-row-dom.ts'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import {
  bindSnapshotSelector, makeTranslate, sessionSnapshot as sessionFixture,
} from '@moonweaveai/orsus-client-test-runtime'
import type { SessionListState, SessionSnapshot } from '@moonweaveai/orsus-api-session-controller/client'
import type { WorkspaceSnapshot, WorkspaceView } from '@moonweaveai/orsus-api-workspace-controller/client'
import type { SessionStatusSnapshot } from '@moonweaveai/orsus-client-ui-session/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { WorkspaceId } from '@moonweaveai/orsus-workspace/types'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { SessionInputShell } from '../src/client/input/facade.ts'
import { en } from '../src/client/locales.ts'
import { InputBar, type InputBarProps } from '../src/client/skeleton/InputBar.tsx'
import { ConversationContent } from '../src/client/skeleton/ConversationContent.tsx'
import type { ComposerLocationOwnerProps, ConversationContentProps } from '../src/client/contract/slots.ts'
import type { WorkspaceFolderView } from '../src/client/skeleton/workspace-folder.ts'

const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined })) as GlobalStandardProps['useResource']
Range.prototype.getBoundingClientRect = () => ({
  top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}),
})

afterEach(cleanup)

const SID = 's1' as SessionId
const wid = (id: string) => id as WorkspaceId
const tEn = makeTranslate(en, commonEn)

function makeWorkspace(id: string, path: string, title: string, location?: WorkspaceView['location']): WorkspaceView {
  return {
    workspaceId: wid(id),
    path,
    title,
    sessionIds: [SID],
    ...(location === undefined ? {} : { location }),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

describe('InputBar working-folder gating and git branch tracking', () => {
  it('disables Send and Enter while location is pending or has no folder, hides old branch while pending, and enables once ready', async () => {
    const sink = vi.fn(async () => ({ kind: 'success' as const }))
    const shell = new SessionInputShell({
      actx: {} as Context,
      defaultSink: sink,
      commandAttachments: {
        serialize: async () => [],
        release: () => {},
        unsupportedNotice: token => token,
      },
    })
    shell.setDraft('deploy model')

    const folderStore = createSnapshotStore<WorkspaceFolderView | undefined>({
      location: { kind: 'ssh', profileId: 'gpu-1', hostLabel: 'gpu-box' },
      path: '/mnt/data2/webapp',
      workspaceId: wid('ws-gpu'),
      phase: 'pending',
      started: false,
      switching: true,
    })

    const sessionStore = createSnapshotStore<SessionSnapshot>(sessionFixture(SID))
    const sessionsStore = createSnapshotStore<SessionListState>({
      ids: [SID],
      byId: {
        [SID]: {
          id: SID,
          displayTitle: 'New',
          running: false,
          blank: true,
          updatedAt: 0,
          cwd: '/Users/alice/old-local',
          retainedBy: {},
        },
      },
      phase: 'ready',
      projectionsBySession: {},
    })
    const workspacesStore = createSnapshotStore<WorkspaceSnapshot>({
      items: [
        makeWorkspace('ws-local', '/Users/alice/old-local', 'old-local', { kind: 'host' }),
        makeWorkspace('ws-gpu', '/mnt/data2/webapp', 'webapp', { kind: 'ssh', profileId: 'gpu-1', hostLabel: 'gpu-box' }),
      ],
      archivedSessionIds: [],
      pinnedSessionIds: [],
      state: 'idle',
      phase: 'ready',
      error: null,
    })

    const readProjectGit = vi.fn<NonNullable<InputBarProps['readProjectGit']>>(async id => ({
      repository: true,
      branch: id === wid('ws-gpu') ? 'feat/remote' : 'stale-local',
      detached: false,
      ahead: 0,
      behind: 0,
      staged: 0,
      unstaged: 0,
      untracked: 0,
      conflicted: 0,
    }))

    const observedLocationOwners: ComposerLocationOwnerProps[] = []
    const footerOrder: string[] = []

    const view = render(
      <InputBar
        sessionId={SID}
        variant="composer"
        SessionProvider={({ children }) => children}
        t={tEn}
        useResource={useResource}
        useSession={bindSnapshotSelector(sessionStore)}
        useSessions={bindSnapshotSelector(sessionsStore)}
        useWorkspaces={bindSnapshotSelector(workspacesStore)}
        useWorkspaceFolder={bindSnapshotSelector(folderStore)}
        useConversation={() => undefined}
        useProjection={() => undefined}
        usePanelInfo={selector => selector({ activePanelId: null })}
        useRemoteAccess={() => true}
        useSessionAccess={() => true}
        useWorkspaceAccess={() => true}
        useSessionRetainInfo={() => undefined}
        useSessionStatus={bindSnapshotSelector(createSnapshotStore<SessionStatusSnapshot>(new Map()))}
        useAccess={() => true}
        useInput={bindSnapshotSelector(shell.state)}
        inputActions={shell.actions}
        keyboard={shell}
        addFiles={() => null}
        removeAttachment={() => {}}
        resolveDraftAttachments={() => []}
        retryFileUpload={undefined}
        toggleCommandMenu={() => {}}
        stop={() => {}}
        readProjectGit={readProjectGit}
        useSpaceScope={bindSnapshotSelector(createSnapshotStore({}))}
        useBusyEnter={bindSnapshotSelector(createSnapshotStore('queue' as const))}
        useAgentName={bindSnapshotSelector(createSnapshotStore<string | undefined>(undefined))}
        useFileUploads={bindSnapshotSelector(createSnapshotStore({}))}
        useNotices={bindSnapshotSelector(shell.notices)}
        useLexicon={bindSnapshotSelector(shell.lexicon)}
        useMenuLauncher={bindSnapshotSelector(createSnapshotStore<string | null>(null))}
        useStopShortcut={bindSnapshotSelector(createSnapshotStore<readonly string[]>([]))}
        renderSlot={((key: string, owner: unknown, opts?: { fallback?: ReactNode }) => {
          if (key === 'conversation.composer.location') {
            footerOrder.push('location')
            const locOwner = owner as ComposerLocationOwnerProps
            observedLocationOwners.push(locOwner)
            return (
              <>
                <div data-session-seat="target">SSH: gpu-box</div>
                {(locOwner.refreshProjectGit !== undefined || locOwner.projectGit !== undefined) && (
                  <div data-session-seat="branch">{(locOwner.projectGit?.repository === true ? locOwner.projectGit.branch : undefined) ?? 'loading'}</div>
                )}
              </>
            )
          }
          if (key === 'conversation.composer.project') {
            footerOrder.push('project')
            return opts?.fallback ?? null
          }
          return null
        }) as InputBarProps['renderSlot']}
      />,
    )

    // 1. Order: location (device) renders before project (folder).
    expect(footerOrder.slice(0, 2)).toEqual(['location', 'project'])

    // 2. Folder label uses locationOf.path ('webapp'), never stale session summary cwd ('old-local').
    expect(view.container.querySelector('[data-session-seat="project"]')?.textContent).toContain('webapp')

    // 3. While pending, git status is NOT read and old branch is hidden.
    expect(readProjectGit).not.toHaveBeenCalled()
    expect(view.container.querySelector('[data-session-seat="branch"]')).toBeNull()

    // 4. Send button is disabled and Enter does not submit while pending.
    const sendButton = view.getByRole('button', { name: 'Send' }) as HTMLButtonElement
    expect(sendButton.disabled).toBe(true)
    const editor = view.getByRole('textbox')
    fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter' })
    expect(sink).not.toHaveBeenCalled()

    // 5. Missing folder ("Choose folder") also shows localized Choose folder and keeps Send disabled.
    act(() => {
      folderStore.set({
        location: { kind: 'ssh', profileId: 'fresh', hostLabel: 'fresh-box' },
        phase: 'pending',
        started: false,
      })
    })
    expect(view.container.querySelector('[data-session-seat="project"]')?.textContent).toContain('Choose folder')
    expect((view.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true)

    // 6. Once settled to ready with a path and workspaceId, Send + Enter re-enable and remote branch loads.
    act(() => {
      folderStore.set({
        location: { kind: 'ssh', profileId: 'gpu-1', hostLabel: 'gpu-box' },
        path: '/mnt/data2/webapp',
        workspaceId: wid('ws-gpu'),
        phase: 'ready',
        started: false,
      })
    })

    await waitFor(() => {
      expect(readProjectGit).toHaveBeenCalledWith(wid('ws-gpu'), expect.any(AbortSignal))
      expect(view.container.querySelector('[data-session-seat="branch"]')?.textContent).toBe('feat/remote')
    })

    expect((view.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(view.getByRole('button', { name: 'Send' }))
    await waitFor(() => {
      expect(sink).toHaveBeenCalledTimes(1)
    })
  })
})

describe('ConversationContent hero folder derivation', () => {
  it('derives the hero workspace heading from locationOf.path and matches workspace titles by location + path', () => {
    const sshLoc = { kind: 'ssh' as const, profileId: 'gpu-1', hostLabel: 'gpu-box' }
    const folderStore = createSnapshotStore<WorkspaceFolderView | undefined>({
      location: sshLoc,
      path: '/srv/shared',
      phase: 'pending',
      started: false,
    })
    const workspacesStore = createSnapshotStore<WorkspaceSnapshot>({
      items: [
        // Host workspace with identical path '/srv/shared' must NOT leak its custom title onto SSH.
        makeWorkspace('ws-host-same-path', '/srv/shared', 'Host Shared Title', { kind: 'host' }),
      ],
      archivedSessionIds: [],
      pinnedSessionIds: [],
      state: 'idle',
      phase: 'ready',
      error: null,
    })
    const sessionsStore = createSnapshotStore<SessionListState>({
      ids: [SID],
      byId: {
        [SID]: {
          id: SID,
          displayTitle: 'New',
          running: false,
          blank: true,
          updatedAt: 0,
          cwd: '/Users/alice/local',
          retainedBy: {},
        },
      },
      phase: 'ready',
      projectionsBySession: {},
    })
    const observedHeroWorkspaces: string[] = []

    render(
      <ConversationContent
        sessionId={SID}
        variant="main"
        SessionProvider={({ children }) => children}
        phase="hero"
        hero
        t={tEn}
        useResource={useResource}
        useSession={bindSnapshotSelector(createSnapshotStore(sessionFixture(SID)))}
        useSessions={bindSnapshotSelector(sessionsStore)}
        useSessionStatus={bindSnapshotSelector(createSnapshotStore<SessionStatusSnapshot>(new Map()))}
        useWorkspaces={bindSnapshotSelector(workspacesStore)}
        useWorkspaceFolder={bindSnapshotSelector(folderStore)}
        useProjection={() => undefined}
        useAccess={() => true}
        useUnfiledSession={bindSnapshotSelector(createSnapshotStore({}))}
        useComposerBlock={bindSnapshotSelector(createSnapshotStore(undefined))}
        useHeroLocale={bindSnapshotSelector(createSnapshotStore({ active: 'en' }))}
        useSessionUnavailable={bindSnapshotSelector(createSnapshotStore(false))}
        openRecent={() => {}}
        restoreSession={async () => {}}
        selectWorkspace={async () => {}}
        useFactorySlot={(() => () => null) as ConversationContentProps['useFactorySlot']}
        renderFactorySlot={() => null}
        usePanelInfo={selector => selector({ activePanelId: null })}
        useRemoteAccess={() => true}
        useSessionAccess={() => true}
        useWorkspaceAccess={() => true}
        useSessionRetainInfo={() => undefined}
        useConversation={() => undefined}
        useInput={() => undefined}
        inputActions={undefined}
        renderSlotChain={((_key, _owner, opts) => opts?.fallback ?? null) as ConversationContentProps['renderSlotChain']}
        renderSlot={((key: string, owner: unknown, opts?: { fallback?: ReactNode }) => {
          if (key === 'conversation.hero.heading') {
            observedHeroWorkspaces.push((owner as { workspace: string }).workspace)
          }
          return opts?.fallback ?? null
        }) as ConversationContentProps['renderSlot']}
      />,
    )

    expect(observedHeroWorkspaces.at(-1)).toBe('shared')

    // Missing path renders localized "Choose folder" in hero heading too.
    act(() => {
      folderStore.set({
        location: sshLoc,
        phase: 'pending',
        started: false,
      })
    })
    expect(observedHeroWorkspaces.at(-1)).toBe('Choose folder')
  })
})
