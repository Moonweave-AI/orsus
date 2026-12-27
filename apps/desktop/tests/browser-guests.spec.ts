import { basename, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, session: {}, shell: {} }))
const { DesktopBrowserGuests, downloadPath, guestKeyCommand } = await import('../src/browser-guests.ts')

interface GuestInternals { configureSession(value: object): void }
/** The Session setup that Electron runs for a real page. */
const internalsOf = (guests: object): GuestInternals => guests as GuestInternals

describe('guest keys', () => {
  const key = { type: 'keyDown', code: 'KeyF', control: false, meta: false, alt: false, shift: false }

  it('uses Ctrl on Windows and Cmd on macOS', () => {
    expect(guestKeyCommand({ ...key, control: true }, 'win32')).toBe('find')
    expect(guestKeyCommand({ ...key, meta: true }, 'win32')).toBeUndefined()
    expect(guestKeyCommand({ ...key, meta: true }, 'darwin')).toBe('find')
    expect(guestKeyCommand({ ...key, code: 'ArrowLeft', alt: true }, 'win32')).toBe('back')
    expect(guestKeyCommand(key, 'win32')).toBeUndefined()
  })
})

describe('download file names', () => {
  it('removes characters Windows refuses and never overwrites', () => {
    expect(downloadPath('dl', 'a:b?.txt', () => false)).toBe(join('dl', 'a_b_.txt'))
    expect(downloadPath('dl', 'CON.txt', () => false)).toBe(join('dl', '_CON.txt'))
    expect(downloadPath('dl', '../x', () => false)).toBe(join('dl', 'download.._x'))
    expect(downloadPath('dl', 'a.zip', path => path === join('dl', 'a.zip'))).toBe(join('dl', 'a (1).zip'))
  })

  it('keeps non-Latin names within the file system limit', () => {
    const name = basename(downloadPath('dl', `${'报'.repeat(200)}.pdf`, () => false))
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(240)
    expect(name.endsWith('.pdf')).toBe(true)
    const trimmedReserved = basename(downloadPath('dl', `${'报'.repeat(10)}CON.${'报'.repeat(74)}.pdf`, () => false))
    expect(trimmedReserved.startsWith('_CON.')).toBe(true)
    expect(basename(downloadPath('dl', 'CON .txt', () => false))).toBe('_CON .txt')
    expect(basename(downloadPath('dl', 'COM¹.txt', () => false))).toBe('_COM¹.txt')
  })
})

describe('tabs shared with agents', () => {
  it('holds several at once, each with its own takeover, and unshares a released one', async () => {
    const guests = new DesktopBrowserGuests(() => undefined)
    const sent: unknown[] = []
    const owner = { isDestroyed: () => false, send: (_channel: string, event: unknown) => { sent.push(event) } } as never
    const session = { fromPartition: () => ({}) }
    Object.assign((await import('electron')).session, session)
    vi.spyOn(internalsOf(guests), 'configureSession').mockImplementation(() => {})
    const first = guests.acquire(owner, 'w').lease
    const second = guests.acquire(owner, 'w').lease
    const changes: unknown[] = []
    guests.onShareChanged((change) => { changes.push(change) })
    const idle: string[] = []
    guests.onAgentIdle((sessionId) => { idle.push(sessionId) })
    guests.control(owner, { type: 'share', lease: first, shared: true, busy: ['s'] })
    guests.control(owner, { type: 'share', lease: second, shared: true })
    guests.control(owner, { type: 'take-over', lease: second, taken: true })
    expect(sent.at(-1)).toEqual({ type: 'agents', tabs: [
      { lease: first, takenOver: false, agent: undefined }, { lease: second, takenOver: true, agent: undefined }] })
    await guests.release(owner, first)
    expect(sent.at(-1)).toEqual({ type: 'agents', tabs: [{ lease: second, takenOver: true, agent: undefined }] })
    expect(changes).toEqual([{ added: true, busy: ['s'] }, { added: true, busy: [] }, { added: false, busy: [] }])
    guests.control(owner, { type: 'agent-idle', session: 's' })
    expect(idle).toEqual(['s'])
  })
})

describe('page permissions', () => {
  it('asks before full screen and clipboard writing, once per site', async () => {
    const guests = new DesktopBrowserGuests(() => undefined)
    const sent: { type: string; id?: string; permission?: string }[] = []
    const owner = { isDestroyed: () => false, send: (_channel: string, event: never) => { sent.push(event) } } as never
    let request: (...args: unknown[]) => void = () => {}
    const guest = {}
    Object.assign((await import('electron')).session, { fromPartition: () => ({}) })
    const configure = vi.spyOn(internalsOf(guests), 'configureSession').mockImplementation(() => {})
    const lease = guests.acquire(owner, 'w').lease
    configure.mockRestore()
    Object.assign((guests as never as { leases: Map<string, object> }).leases.get(lease)!, { guest })
    internalsOf(guests).configureSession({
      setPermissionRequestHandler: (handler: typeof request) => { request = handler },
      setPermissionCheckHandler: () => {}, setDevicePermissionHandler: () => {}, setDisplayMediaRequestHandler: () => {},
      on: () => {}, webRequest: { onBeforeRequest: () => {} },
    })
    for (const permission of ['fullscreen', 'clipboard-sanitized-write']) {
      const answer = vi.fn()
      request(guest, permission, answer, { requestingUrl: 'https://example.com/a' })
      expect(sent.at(-1)).toMatchObject({ type: 'permission', permission })
      guests.control(owner, { type: 'permission', id: sent.at(-1)!.id, allow: true })
      expect(answer).toHaveBeenCalledWith(true)
      const asked = sent.length
      request(guest, permission, answer, { requestingUrl: 'https://example.com/b' })
      expect(sent).toHaveLength(asked)
    }
  })
})
