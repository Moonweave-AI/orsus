/**
 * OSWorld-style smoke tasks on a real desktop in a container: edit a document, move a file in a file manager, and fill
 * a form, then check the idle stop. Builds a small test-only image from a digest-pinned base, labels every container and
 * image it creates, removes them, and skips without a Docker engine. LibreOffice and Chromium do not fit the size budget
 * of the test image, so a GTK text editor, a GTK3 file manager, and a zenity form stand in for them.
 */
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import ComputerUseRegistry from '@moonweaveai/orsus-computer-use'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { InputLeaseController, type EnvironmentBinding, type EnvironmentId,
  type EnvironmentInputOperation } from '@moonweaveai/orsus-experimental-environment'
import type { ToolDefinition, ToolRunContext } from '@moonweaveai/orsus-tools'
import { systemClock } from '@moonweaveai/orsus-util-time'
import { docker, dockerAvailable, dockerExecRuntime, E2E_LABEL } from '../../browser-use-env/tests/support/docker-exec.ts'
import { Config, createComputerEnvironmentPlugin } from '../src/index.ts'

const BASE = 'debian@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e'
const run = randomUUID().slice(0, 8)
const container = `orsus-s2-3-${run}`
const image = `orsus-s2-3-e2e:${run}`
const LONG_RUNNING = ['Xvfb', 'openbox', 'x11vnc', 'dbus-daemon']

const DOCKERFILE = `FROM ${BASE}
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \\
      xvfb x11vnc openbox xdotool imagemagick dbus dbus-x11 at-spi2-core python3-gi gir1.2-atspi-2.0 \\
      libgtk-3-bin mousepad thunar zenity procps adwaita-icon-theme \\
    && rm -rf /var/lib/apt/lists/* \\
    && printf '[Desktop Entry]\\nType=Application\\nName=Contact form\\nExec=sh -c "zenity --forms --title=Contact --add-entry=Name > /tmp/form.txt"\\n' > /usr/share/applications/contact-form.desktop \\
    && useradd -m agent
USER agent
WORKDIR /home/agent
`

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

describe.skipIf(!dockerAvailable())('environment desktop in a container', () => {
  let ctx: Context
  let tool: ToolDefinition | undefined
  let agent: Agent
  let sizeMb = 0
  const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

  const inside = (command: string): string => docker('exec', container, 'sh', '-c', command).trim()
  // The container's init is `sleep`, which never reaps, so exited processes stay as zombies.
  const count = (name: string): number => Number(inside(`ps -eo stat=,comm= | awk '$1 !~ /^Z/ && $2 == "${name}"' | wc -l`))
  const cua = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    if (tool === undefined) throw new Error('tool not registered')
    return await tool.execute({ method, params }, fakeOf<ToolRunContext>({ agent, signal: new AbortController().signal }))
  }
  const stateOf = async (appHandle: string): Promise<{ snapshotId: string; tree: string }> =>
    await cua('getState', { appHandle }) as { snapshotId: string; tree: string }
  const waitFor = async (what: string, ready: () => Promise<boolean>): Promise<void> => {
    const deadline = Date.now() + 60_000
    while (!await ready()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
      await pause(500)
    }
  }
  const treeHas = (appHandle: string, pattern: RegExp) => async (): Promise<boolean> => pattern.test((await stateOf(appHandle)).tree)
  const indexOf = (tree: string, pattern: RegExp): number => {
    const line = tree.split('\n').find(candidate => pattern.test(candidate))
    if (line === undefined) throw new Error(`no element matching ${String(pattern)} in:\n${tree}`)
    return Number(/\[(\d+)\]/u.exec(line)?.[1])
  }

  beforeAll(async () => {
    const build = spawnSync('docker', ['build', '-q', '--label', `${E2E_LABEL}=${run}`, '-t', image, '-'], { input: DOCKERFILE, encoding: 'utf8' })
    if (build.status !== 0) throw new Error(`image build failed: ${build.stderr}`)
    docker('run', '-d', '--name', container, '--label', `${E2E_LABEL}=${run}`, '--shm-size=256m', '--entrypoint', 'sleep', image, 'infinity')
    sizeMb = Number(docker('exec', container, 'sh', '-c', 'du -sxm / | cut -f1').trim())
    docker('exec', container, 'sh', '-c', 'mkdir -p /tmp/inbox /tmp/outbox && echo moved > /tmp/inbox/report.txt')
    const runtime = dockerExecRuntime(container, argv => LONG_RUNNING.includes(argv[0] ?? '') ? ['pkill', '-TERM', '-x', argv[0] ?? ''] : undefined)
    const live = new Map<string, Agent>()
    agent = fakeOf<Agent>({ id: brandString<SessionId>('smoke'), ctx: new Context(), session: { requestHeader: () => undefined }, options: {} })
    live.set('smoke', agent)
    ctx = new Context()
    ctx.provide('agents', fakeOf<Context['agents']>({ get: (id: SessionId) => live.get(id) }))
    // The test container has no on-demand services of its own, so the desktop starts its display.
    const inputLeases = new InputLeaseController(systemClock)
    ctx.provide('environments', fakeOf<Context['environments']>({
      acquireInputLease: (id: EnvironmentId, operation: EnvironmentInputOperation) => inputLeases.acquireInputLease(id, operation),
      ensureGui: () => Promise.reject(Object.assign(new Error('no on-demand services'), { code: 'ENVIRONMENT_GUI_UNAVAILABLE' })),
    }))
    ctx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({}))
    ctx.provide('environmentBindings', fakeOf<Context['environmentBindings']>({
      current: () => fakeOf<EnvironmentBinding>({ data: {
        environmentId: brandString<EnvironmentId>('env-e2e'), isolation: 'container', workspacePath: '/tmp',
      } }),
    }))
    ctx.provide('tools', fakeOf<Context['tools']>({
      register: (definition: ToolDefinition) => { tool = definition; return () => {} },
      attestEffect: () => () => {},
    }))
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({ getSectionOrder: () => 1, section: () => () => {} }))
    await ctx.plugin(ComputerUseRegistry)
    await ctx.plugin(createComputerEnvironmentPlugin({
      worlds: () => Promise.resolve({ subprocess: runtime, workspace: '/tmp', close: () => Promise.resolve() }),
    }), Config({
      sessionCommand: 'openbox', width: 1024, height: 768, runtimeDir: '/tmp/orsus-desktop',
      startTimeoutMs: 90_000, commandTimeoutMs: 60_000, launchTimeoutMs: 90_000, idleStopMs: 15_000, pollIntervalMs: 500,
    }))
  }, 900_000)

  afterAll(async () => {
    await ctx.fiber.dispose()
    docker('rm', '-f', container)
    spawnSync('docker', ['rmi', '-f', image])
  }, 120_000)

  it('keeps the test image under the size budget and starts nothing before the first call', () => {
    expect(sizeMb).toBeLessThan(1000)
    expect(count('Xvfb')).toBe(0)
  })

  it('edits a document: types text into the editor and saves it', async () => {
    const app = await cua('getApp', { selector: 'org.xfce.mousepad' }) as { appHandle: string }
    expect(count('Xvfb')).toBe(1)
    expect(count('x11vnc')).toBe(1)
    await waitFor('the editor window', treeHas(app.appHandle, /Untitled 1 - Mousepad/u))
    await cua('typeText', { appHandle: app.appHandle, text: 'quarterly report' })
    await waitFor('the edit', treeHas(app.appHandle, /\*Untitled 1 - Mousepad/u))
    await cua('pressKey', { appHandle: app.appHandle, key: 's', modifiers: ['control'] })
    await waitFor('the save dialog', async () => {
      const windows = await cua('listWindows', { appHandle: app.appHandle }) as { title: string }[]
      return windows.some(window => window.title === 'Save As')
    })
    // The dialog is listed before its name entry takes keyboard focus, and keystrokes sent earlier go nowhere. The
    // dialog's state is read with details so the entry's `focused` state is visible.
    let dialogTree = ''
    const nameEntry = async (): Promise<string | undefined> => {
      // While the dialog builds, the accessibility registry can name an object that is gone; the next poll reads again.
      const { tree } = await cua('getState', { appHandle: app.appHandle, details: true }).catch(() => ({ tree: '' })) as { tree: string }
      dialogTree = tree
      // The name entry is the focused editable text after the "Save As" file chooser; the editor's text view comes before it.
      const lines = tree.split('\n')
      const dialog = lines.findIndex(line => /\] file chooser "Save As"/u.test(line))
      return dialog < 0 ? undefined : lines.slice(dialog + 1)
        .find(line => /\] text ""/u.test(line) && /\{[^}]*\beditable\b[^}]*\bfocused\b/u.test(line))
    }
    await waitFor('the save dialog name entry to have focus', async () => await nameEntry() !== undefined).catch((error: unknown) => { throw new Error(`${String(error)}\n${dialogTree}`) })
    await cua('typeText', { appHandle: app.appHandle, text: '/tmp/outbox/note.txt' })
    await waitFor('the typed path in the name entry', async () => (await nameEntry())?.includes('= "/tmp/outbox/note.txt"') === true)
    await cua('pressKey', { appHandle: app.appHandle, key: 'Return' })
    await expect.poll(() => inside('cat /tmp/outbox/note.txt 2>/dev/null || true'), { timeout: 30_000 }).toBe('quarterly report')
  }, 300_000)

  it('moves a file in the file manager with cut and paste', async () => {
    const app = await cua('getApp', { selector: 'thunar' }) as { appHandle: string }
    const goto = async (path: string, title: string): Promise<void> => {
      await cua('pressKey', { appHandle: app.appHandle, key: 'l', modifiers: ['control'] })
      await cua('typeText', { appHandle: app.appHandle, text: path })
      await cua('pressKey', { appHandle: app.appHandle, key: 'Return' })
      await waitFor(`the ${title} folder`, treeHas(app.appHandle, new RegExp(`"${title} - Thunar"`, 'u')))
    }
    const focusFiles = async (): Promise<void> => {
      const { snapshotId, tree } = await stateOf(app.appHandle)
      await cua('click', { appHandle: app.appHandle, snapshotId, elementIndex: indexOf(tree, /directory pane "Icon view"/u) })
    }
    await waitFor('the file manager window', treeHas(app.appHandle, /- Thunar"/u))
    await goto('/tmp/inbox', 'inbox')
    await pause(1000)
    await focusFiles()
    await cua('pressKey', { appHandle: app.appHandle, key: 'a', modifiers: ['control'] })
    await cua('pressKey', { appHandle: app.appHandle, key: 'x', modifiers: ['control'] })
    await goto('/tmp/outbox', 'outbox')
    await pause(1000)
    await focusFiles()
    await cua('pressKey', { appHandle: app.appHandle, key: 'v', modifiers: ['control'] })
    await expect.poll(() => inside('cat /tmp/outbox/report.txt 2>/dev/null || true'), { timeout: 30_000 }).toBe('moved')
    expect(inside('ls /tmp/inbox')).toBe('')
  }, 300_000)

  it('fills a form: writes a value into the dialog entry and confirms it', async () => {
    const app = await cua('getApp', { selector: 'contact-form' }) as { appHandle: string }
    await waitFor('the form', treeHas(app.appHandle, /dialog "Contact"/u))
    const { snapshotId, tree } = await stateOf(app.appHandle)
    await cua('setValue', { appHandle: app.appHandle, snapshotId, elementIndex: indexOf(tree, /\] text ""/u), value: 'Ada Lovelace' })
    await cua('click', { appHandle: app.appHandle, snapshotId, elementIndex: indexOf(tree, /push button "OK"/u) })
    await expect.poll(() => inside('cat /tmp/form.txt 2>/dev/null || true'), { timeout: 30_000 }).toBe('Ada Lovelace')
  }, 300_000)

  it('stops the display stack after the idle time and starts it again on the next call', async () => {
    await expect.poll(() => count('Xvfb'), { timeout: 60_000, interval: 1000 }).toBe(0)
    expect(count('x11vnc')).toBe(0)
    await cua('listApps')
    expect(count('Xvfb')).toBe(1)
  }, 180_000)

  it('stops everything when the plugin is disposed', async () => {
    await ctx.fiber.dispose()
    expect(count('Xvfb')).toBe(0)
    expect(count('dbus-daemon')).toBe(0)
  }, 60_000)
})
