/** Offline D-Bus peer for the actual Python Wayland worker. No session bus or desktop is used. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { resolveConfig } from '../src/config.ts'
import { createLiveWaylandPortalBackend, InMemoryRestoreTokenStore, LinuxWaylandHostScreenDriver } from '../src/drivers/linux/index.ts'

const mockGio = String.raw`#!/usr/bin/env python3
import sys, os, time, base64
from types import SimpleNamespace as NS

def record(method):
    with open(os.environ['TRACE'], 'a') as f:
        print(os.getpid(), method, file=f)

class Variant:
    def __init__(self, signature, args):
        self.args = args
        self.signature = signature
    def unpack(self):
        return self.args

class MainLoop:
    active = True
    def run(self):
        while self.active:
            if not GLib.callback(None, GLib.IO_IN):
                break
    def quit(self):
        self.active = False

class Bus:
    def signal_subscribe(self, dest, iface, signal, path, match, flags, callback):
        if signal == 'Response':
            self.response = callback
        else:
            self.revoked = callback
        return 1
    def signal_unsubscribe(self, ident):
        pass
    def get_unique_name(self):
        return ':1.2'
    def call_with_unix_fd_list_sync(self, dest, path, iface, method, params, *_):
        assert params.unpack()[0] == self.session
        assert method == 'OpenPipeWireRemote'
        record(method)
        self.fd = os.open(os.devnull, os.O_RDONLY)
        return Variant('(h)', (0,)), NS(get=lambda idx: self.fd)

    def call_sync(self, dest, path, iface, method, params, *_):
        record(method)
        if method == 'Close':
            return Variant('', ())
        if method.startswith('Notify'):
            if os.environ['MODE'] == 'revoke':
                self.revoked()
            assert params.unpack()[0] == self.session
            if method == 'NotifyPointerMotionAbsolute':
                assert params.signature == '(oa{sv}udd)'
                assert params.unpack()[2] == 81
            return Variant('', ())
        opts = params.unpack()[-1]
        request = path + '/request/1_2/' + opts['handle_token'].unpack()
        results = {}
        code = 0
        if method == 'CreateSession':
            self.control = iface.endswith('RemoteDesktop')
            self.session = path + '/session/1_2/' + str(os.getpid())
            results['session_handle'] = self.session
        if method == 'Start':
            mode = os.environ['MODE']
            if mode == 'block':
                time.sleep(30)
            code = 1 if mode == 'decline' else 0
            results['devices'] = 1 if mode == 'partial' else 3
            results['streams'] = [(81 if self.control else 42, {'size': (640, 480), 'position': (0, 0)})]
            results['restore_token'] = 'renewed'
        self.response(self, None, request, None, None, Variant('', (code, results)))
        return Variant('', (request,))

class Pipeline:
    def __init__(self, description):
        assert 'pipewiresrc' in description and 'appsink' in description
        self.props = {}
    def get_by_name(self, name):
        return self
    def set_property(self, name, value):
        self.props[name] = value
    def set_state(self, state):
        if state == 'playing':
            os.fstat(self.props['fd'])
            assert self.props['path'] == '42'
        record(state)
    def emit(self, action, timeout):
        assert action == 'try-pull-sample'
        png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=')
        return NS(get_buffer=lambda: NS(get_size=lambda: len(png), extract_dup=lambda start, end: png[start:end]))

def add_watch(source, condition, callback):
    GLib.callback = callback

GLib = NS(Variant=Variant, MainLoop=MainLoop, io_add_watch=add_watch, IO_IN=1, IO_HUP=2)
Gio = NS(bus_get_sync=lambda *_: Bus(), BusType=NS(SESSION=1), DBusCallFlags=NS(NONE=0), DBusSignalFlags=NS(NONE=0))
sys.modules['gi'] = NS(require_version=lambda *_: None)
Gst = NS(State=NS(PLAYING='playing', NULL='stopped'), MSECOND=1000000, init=lambda _: None, parse_launch=Pipeline)
sys.modules['gi.repository'] = NS(Gio=Gio, GLib=GLib, Gst=Gst)
assert sys.argv[1:3] == ['-u', '-c'] and len(sys.argv) == 4
exec(sys.argv[3])
`

async function fixture(mode = 'normal') {
  const root = await mkdtemp(join(tmpdir(), 'wayland-offline-'))
  const pythonExecutable = join(root, 'fake-python')
  const trace = join(root, 'trace')
  await writeFile(pythonExecutable, mockGio, { mode: 0o700 })
  await writeFile(trace, '')
  const backend = createLiveWaylandPortalBackend(resolveConfig({ graceMs: 500 }), {
    pythonExecutable,
    env: { PATH: process.env.PATH, MODE: mode, TRACE: trace },
  })
  onTestFinished(async () => {
    await backend.dispose()
    await rm(root, { recursive: true, force: true })
  })
  return { backend, readTrace: () => readFile(trace, 'utf8') }
}

describe.skipIf(process.platform === 'win32')('Wayland portal worker', () => {
  it('uses the same bus owner from the grant through queued input, then closes exactly once', async () => {
    const { backend, readTrace } = await fixture()
    const grant = await backend.openRemoteDesktopSession({ restoreToken: 'private' })
    expect(grant.restoreToken).toBe('renewed')
    expect(grant.streams?.[0]?.nodeId).toBe(81)
    const id = grant.sessionHandle
    await expect(backend.notifyPointerMotionAbsolute(id, 42, 1, 2)).rejects.toMatchObject({ code: 'DISPLAY_NOT_FOUND' })
    await Promise.all([
      backend.notifyPointerMotionAbsolute(id, 81, 10, 20),
      backend.notifyPointerButton(id, 'left', true),
      backend.notifyPointerButton(id, 'left', false),
      backend.notifyPointerAxis(id, 2, 3),
      backend.notifyKeyboardKeysym(id, 65, true),
      backend.notifyKeyboardKeysym(id, 65, false),
    ])
    await backend.closeRemoteDesktopSession(id)
    await backend.closeRemoteDesktopSession(id)
    expect(grant.closed?.aborted).toBe(true)
    const lines = (await readTrace()).trim().split('\n').map(line => line.split(' '))
    expect(new Set(lines.map(([pid]) => pid)).size).toBe(1)
    expect(lines.map(([, method]) => method)).toEqual([
      'CreateSession', 'SelectDevices', 'SelectSources', 'Start', 'NotifyPointerMotionAbsolute',
      'NotifyPointerButton', 'NotifyPointerButton', 'NotifyPointerAxisDiscrete', 'NotifyPointerAxisDiscrete',
      'NotifyKeyboardKeysym', 'NotifyKeyboardKeysym', 'Close',
    ])
    await expect(backend.notifyKeyboardKeysym(id, 65, true)).rejects.toMatchObject({ code: 'DISPLAY_UNAVAILABLE' })
  })

  it.each(['decline', 'partial'])('stops when the portal returns %s without injecting input', async (mode) => {
    const { backend, readTrace } = await fixture(mode)
    await expect(backend.openRemoteDesktopSession({})).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(await readTrace()).not.toContain('Notify')
  })

  it('rejects input on a screen-only connection', async () => {
    const { backend, readTrace } = await fixture()
    const grant = await backend.openScreenCastSession({})
    await expect(backend.notifyKeyboardKeysym(grant.sessionHandle, 65, true)).rejects.toMatchObject({ code: 'DISPLAY_UNAVAILABLE' })
    await backend.dispose()
    expect(grant.closed?.aborted).toBe(true)
    expect(await readTrace()).toContain('Close')
    expect(await readTrace()).not.toContain('Notify')
  })

  it('routes a capture through the granted remote descriptor and keeps screen and input streams separate', async () => {
    const { backend, readTrace } = await fixture()
    const fields = ['password-text', 'text']
    const driver = new LinuxWaylandHostScreenDriver(resolveConfig({ captureFormat: 'png' }), {
      restoreTokenStore: new InMemoryRestoreTokenStore(),
      backend: {
        ...backend,
        checkPortals: async () => ({
          screenCast: true, remoteDesktop: true, globalShortcuts: false, accessibility: true, sessionLocked: false,
        }),
        inspectTargetAt: async () => ({ app: {}, role: 'text', isSecureField: false }),
        inspectFocusedTarget: async () => {
          const role = fields.pop()
          return role === undefined ? undefined : { app: {}, role, isSecureField: false }
        },
      },
    })
    onTestFinished(() => driver.dispose())
    const frame = await driver.captureDisplay()
    expect(frame.pixelWidth).toBe(1)
    await driver.dispatchInput(frame.displayId, { kind: 'hover', x: 1, y: 2 })
    await expect(driver.dispatchInput(frame.displayId, {
      kind: 'setValue', x: 10, y: 10, value: 'private', preferredTier: 3,
    })).rejects.toMatchObject({ code: 'SECURE_FIELD_REFUSED' })
    expect(fields).toHaveLength(0)
    await expect(driver.dispatchInput(frame.displayId, { kind: 'typeText', text: 'private' }))
      .rejects.toMatchObject({ code: 'SECURE_FIELD_REFUSED' })
    await driver.captureDisplay()
    const log = await readTrace()
    expect(log.match(/OpenPipeWireRemote/g)).toHaveLength(2)
    expect(log.match(/stopped/g)).toHaveLength(2)
    expect(log).toContain('NotifyPointerMotionAbsolute')
    expect(log).not.toContain('NotifyKeyboardKeysym')
    await driver.dispose()
  })

  it('terminates an outstanding prompt when cancelled', async () => {
    const { backend, readTrace } = await fixture('block')
    const controller = new AbortController()
    const pending = backend.openScreenCastSession({}, controller.signal)
    try {
      await expect.poll(readTrace, { timeout: 10_000 }).toContain('Start')
    } finally {
      controller.abort()
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    }
  })

  it('invalidates a revoked grant without retrying input or reopening the portal', async () => {
    const { backend, readTrace } = await fixture('revoke')
    const grant = await backend.openRemoteDesktopSession({})
    await expect(backend.notifyKeyboardKeysym(grant.sessionHandle, 65, true)).rejects.toMatchObject({ code: 'DISPLAY_UNAVAILABLE' })
    expect(grant.closed?.aborted).toBe(true)
    expect((await readTrace()).match(/CreateSession/g)).toHaveLength(1)
  })
})
