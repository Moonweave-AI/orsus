import { Context } from '@moonweaveai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HOST_UPDATE_STATUS_GLOBAL,
  UPDATE_CHECK_PATH,
  UPDATE_STATUS_PATH,
  installDesktopUpdateStatusEndpoint,
  isNewerSemver,
  parseSimpleSemver,
} from '../src/update-status.ts'

interface RegisteredRoute {
  readonly kind: string
  readonly path: string
  readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>
}

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) {
    await ctx.fiber.dispose()
  }
})

function mockResponse() {
  let status = 200
  let headers: Record<string, string> = {}
  let body = ''
  const res: ServerResponse = {
    get statusCode() { return status },
    set statusCode(code: number) { status = code },
    writeHead(code: number, nextHeaders?: Record<string, string>) {
      status = code
      headers = nextHeaders ?? {}
    },
    end(chunk?: string) {
      if (chunk !== undefined) body += chunk
    },
  } as never
  return {
    res,
    status: () => status,
    headers: () => headers,
    json: () => JSON.parse(body) as Record<string, unknown>,
  }
}

describe('desktop-host update status endpoint', () => {
  it('compares semantic versions including prereleases cleanly', () => {
    expect(parseSimpleSemver('v0.1.0-beta.2')).toEqual({
      major: 0, minor: 1, patch: 0, prerelease: ['beta', 2],
    })
    expect(isNewerSemver('0.1.0-beta.2', '0.1.0-beta.1')).toBe(true)
    expect(isNewerSemver('0.2.0', '0.1.0-beta.1')).toBe(true)
    expect(isNewerSemver('0.1.0', '0.1.0-beta.1')).toBe(true)
    expect(isNewerSemver('0.1.0-beta.1', '0.1.0')).toBe(false)
    expect(isNewerSemver('0.1.0', '0.1.0')).toBe(false)
  })

  it('serves GET /api/updates/status and POST /api/updates/check with auth enforcement', async () => {
    const routes = new Map<string, RegisteredRoute>()
    const ctx = new Context()
    contexts.push(ctx)
    const authState: { rejection: number | undefined } = { rejection: undefined }
    ctx.provide('connection', {
      requestRejection: () => authState.rejection,
    } as never)
    ctx.provide('webServer', {
      register(route: RegisteredRoute) {
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    } as never)

    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('/releases/latest')) {
        return Response.json({
          tag_name: 'v0.3.0',
          body: '- Fast update check\n- Rollback safety',
          published_at: '2026-12-08T12:00:00Z',
          html_url: 'https://github.com/Moonweave-AI/orsus/releases/tag/v0.3.0',
        })
      }
      return Response.json([])
    }) as typeof fetch

    installDesktopUpdateStatusEndpoint(ctx, {
      currentVersion: '0.1.0-beta.1',
      fetchImpl,
      cacheTtlMs: 60_000,
    })

    const statusRoute = routes.get(UPDATE_STATUS_PATH)
    const checkRoute = routes.get(UPDATE_CHECK_PATH)
    expect(statusRoute).toBeDefined()
    expect(checkRoute).toBeDefined()

    const first = mockResponse()
    await statusRoute?.handler({ method: 'GET' } as IncomingMessage, first.res)
    expect(first.status()).toBe(200)
    expect(first.json()).toMatchObject({
      phase: 'available',
      currentVersion: '0.1.0-beta.1',
      version: '0.3.0',
      notes: ['Fast update check', 'Rollback safety'],
      publishedAt: '2026-12-08T12:00:00Z',
    })

    // Cached GET does not hit network again.
    const cached = mockResponse()
    await statusRoute?.handler({ method: 'GET' } as IncomingMessage, cached.res)
    expect(cached.status()).toBe(200)
    expect(fetchImpl).toHaveBeenCalledTimes(2)

    // Forced POST /api/updates/check refreshes cleanly.
    const forced = mockResponse()
    await checkRoute?.handler({ method: 'POST' } as IncomingMessage, forced.res)
    expect(forced.status()).toBe(200)
    expect(fetchImpl).toHaveBeenCalledTimes(4)

    // Unauthenticated callers are rejected.
    authState.rejection = 401
    const denied = mockResponse()
    await statusRoute?.handler({ method: 'GET' } as IncomingMessage, denied.res)
    expect(denied.status()).toBe(401)
  })

  it('falls back to the host package version when ORSUS_CLIENT_VERSION is unset', async () => {
    vi.stubEnv('ORSUS_CLIENT_VERSION', '')
    vi.stubEnv('npm_package_version', '')
    try {
      const routes = new Map<string, RegisteredRoute>()
      const ctx = new Context()
      contexts.push(ctx)
      ctx.provide('connection', { requestRejection: () => undefined } as never)
      ctx.provide('webServer', {
        register(route: RegisteredRoute) {
          routes.set(route.path, route)
          return () => { routes.delete(route.path) }
        },
      } as never)

      installDesktopUpdateStatusEndpoint(ctx, {
        fetchImpl: (async () => Response.json([])),
      })
      const statusRoute = routes.get(UPDATE_STATUS_PATH)
      const res = mockResponse()
      await statusRoute?.handler({ method: 'GET' } as IncomingMessage, res.res)
      expect(res.status()).toBe(200)
      const payload = res.json()
      expect(typeof payload.currentVersion).toBe('string')
      expect(payload.currentVersion).not.toBe('0.0.0')
      expect(parseSimpleSemver(String(payload.currentVersion))).not.toBeNull()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('injects the host update status capability flag while mounted and removes it on dispose', async () => {
    const ctx = new Context()
    ctx.provide('connection', { requestRejection: () => undefined } as never)
    ctx.provide('webServer', {
      register() { return () => {} },
    } as never)
    installDesktopUpdateStatusEndpoint(ctx, {
      currentVersion: '0.1.0-beta.1',
      fetchImpl: (async () => Response.json([])),
    })

    const mounted: unknown[] = []
    ctx.emit('webserver/index-inject', mounted as never)
    expect(mounted).toEqual([{ kind: 'global', name: HOST_UPDATE_STATUS_GLOBAL, value: true }])

    await ctx.fiber.dispose()
    const disposed: unknown[] = []
    ctx.emit('webserver/index-inject', disposed as never)
    expect(disposed).toEqual([])
  })
})
