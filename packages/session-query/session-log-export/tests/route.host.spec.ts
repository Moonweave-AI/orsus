import { Context } from '@moonweaveai/cordis'
import { HostConnectionService } from '@moonweaveai/cantilune-client-connection'
import type { BrowserAuth } from '@moonweaveai/cantilune-client-connection/src/browser-auth.ts'
import { SESSION_FORMAT_VERSION } from '@moonweaveai/cantilune-session'
import type { SessionHeader, SessionId } from '@moonweaveai/cantilune-session'
import { SessionPersistenceNotFoundError, type SessionHandle } from '@moonweaveai/cantilune-session-persistence'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  Config,
  SESSION_LOG_FILENAME,
  SESSION_LOG_EXPORT_PATH,
  PROFILE_EXPORT_PATH,
  apply,
  inject,
} from '../src/index.ts'

const sid = (value: string): SessionId => value as SessionId

const FILE_DIGEST = 'a'.repeat(64)
/** The one Session of the profile fixture that references an image and a generic file. */
const MEDIA_EVENTS = [{
  type: 'user/message', seq: 1, time: 1000,
  data: { content: [
    { type: 'image', attachment: { attachmentId: 'img-1', mediaType: 'image/png', bytes: 4, width: 2, height: 2 } },
    { type: 'file', attachment: { attachmentId: `sha256:${FILE_DIGEST}`, name: 'notes.txt', bytes: 2 } },
  ] },
}]

function readHandle(id: string): SessionHandle {
  const header: SessionHeader = {
    version: SESSION_FORMAT_VERSION,
    id: sid(id),
    createdAt: 1,
    isSeeded: false,
    cwd: '/workspace',
    delegationDepth: 0,
  }
  const handle: SessionHandle = {
    id: header.id,
    header,
    access: 'read',
    read: async () => ({ eventState: 'detached', events: id === 'session-a' ? structuredClone(MEDIA_EVENTS) : [] }),
    close: async () => {},
  } as never
  return handle
}

async function mounted(withServices: boolean): Promise<{
  readonly connection: HostConnectionService
  readonly dispose: () => Promise<void>
}> {
  const ctx = new Context()
  ctx.provide('commands', { register: () => () => {} } as never)
  if (withServices) {
    ctx.provide('sessionQuery', {
      traceSession: async () => ({ descendants: [] }),
    } as never)
    ctx.provide('sessionPersistence', {
      list: async () => ['session-b', 'session-a', 'gone'].map(id => ({ header: { ...readHandle(id).header, createdAt: id === 'session-b' ? 2 : 1 } })),
      stat: async (id: SessionId) => ({ header: readHandle(String(id)).header }),
      open: async (id: SessionId) => {
        if (id === 'gone') throw new SessionPersistenceNotFoundError(id)
        return readHandle(String(id))
      },
    } as never)
    ctx.provide('attachments', {
      readImage: async () => ({ ref: { attachmentId: 'img-1', mediaType: 'image/png', bytes: 4, width: 2, height: 2 }, data: new Uint8Array([1, 2, 3, 4]) }),
      readFileStream: async function* () { yield Uint8Array.of(1, 2) },
    } as never)
  }
  const connection = new HostConnectionService(ctx, [], {} as BrowserAuth)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber
  return { connection, dispose: () => fiber.dispose() }
}

describe('Session log export Fetch route', () => {
  it('registers one GET/HEAD route and removes it with the plugin fiber', async () => {
    const { connection, dispose } = await mounted(true)
    const shared = connection.createSharedFetchHandler('/api')

    const response = await shared.fetch(new Request(
      `http://host${SESSION_LOG_EXPORT_PATH}?sessionId=session-1`,
    ), connection.browserPeer)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/zip')
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()))
    expect(strFromU8(files[SESSION_LOG_FILENAME] as Uint8Array)).toContain('"id":"session-1"')

    const head = await shared.fetch(new Request(
      `http://host${SESSION_LOG_EXPORT_PATH}?sessionId=session-1`, { method: 'HEAD' },
    ), connection.browserPeer)
    expect(head.status).toBe(200)
    expect(head.body).toBeNull()

    await dispose()
    expect((await shared.fetch(new Request(
      `http://host${SESSION_LOG_EXPORT_PATH}?sessionId=session-1`,
    ), connection.browserPeer)).status).toBe(404)
  })

  it('validates the query before reporting missing export services', async () => {
    const { connection, dispose } = await mounted(false)
    const shared = connection.createSharedFetchHandler('/api')
    expect((await shared.fetch(new Request(`http://host${SESSION_LOG_EXPORT_PATH}`), connection.browserPeer)).status).toBe(400)
    expect((await shared.fetch(new Request(
      `http://host${SESSION_LOG_EXPORT_PATH}?sessionId=session-1&includeDescendants=1`,
    ), connection.browserPeer)).status).toBe(400)
    expect((await shared.fetch(new Request(
      `http://host${SESSION_LOG_EXPORT_PATH}?sessionId=session-1`,
    ), connection.browserPeer)).status).toBe(500)
    await dispose()
  })

  it('validates the compression level', () => {
    expect(Config({})).toEqual({ compressionLevel: 6 })
    expect(Config({ compressionLevel: 0 })).toEqual({ compressionLevel: 0 })
    expect(Config({ compressionLevel: 9 })).toEqual({ compressionLevel: 9 })
    for (const compressionLevel of [-1, 10, 1.5]) {
      expect(() => Config({ compressionLevel } as never)).toThrow()
    }
  })

  it('streams every stored Session under sessions/ in creation order, skipping one that vanished', async () => {
    const { connection, dispose } = await mounted(true)
    const shared = connection.createSharedFetchHandler('/api')
    const response = await shared.fetch(new Request(`http://host${PROFILE_EXPORT_PATH}`), connection.browserPeer)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="cantilune-profile-\d{4}-\d{2}-\d{2}\.zip"$/)
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()))
    expect(Object.keys(files)).toEqual([
      `sessions/session-a/${SESSION_LOG_FILENAME}`, `sessions/session-b/${SESSION_LOG_FILENAME}`,
      'media/img-1.png', `files/aa/${FILE_DIGEST}/notes.txt`,
    ])
    expect(files['media/img-1.png']).toEqual(new Uint8Array([1, 2, 3, 4]))
    const head = await shared.fetch(new Request(`http://host${PROFILE_EXPORT_PATH}`, { method: 'HEAD' }), connection.browserPeer)
    expect(head.status).toBe(200)
    expect(head.body).toBeNull()
    await dispose()
  })

  it('reports missing export services for the profile route', async () => {
    const { connection, dispose } = await mounted(false)
    const shared = connection.createSharedFetchHandler('/api')
    expect((await shared.fetch(new Request(`http://host${PROFILE_EXPORT_PATH}`), connection.browserPeer)).status).toBe(500)
    await dispose()
  })
})
