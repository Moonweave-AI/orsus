/**
 * Registry tests for `@moonweaveai/orsus-shell-env`: built-in facts, contributor
 * ownership and validation, collection ordering, effect-scoped disposal, and
 * the explicit disposer contract.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import type { Agent } from '@moonweaveai/orsus-agent'
import { SESSION_FORMAT_VERSION } from '@moonweaveai/orsus-session'
import type { ToolExecution } from '@moonweaveai/orsus-tools'
import { ShellEnvRegistry } from '@moonweaveai/orsus-shell-env'
import * as BashEnvPlugin from '@moonweaveai/orsus-shell-env'

const testToolSignal = new AbortController().signal

const isolatedHome = await mkdtemp(join(tmpdir(), 'orsus-shell-env-'))

beforeEach(() => {
  vi.stubEnv('HOME', isolatedHome)
  if (process.platform === 'win32') vi.stubEnv('USERPROFILE', isolatedHome)
  vi.stubEnv('ORSUS_HOME', undefined)
  vi.stubEnv('DSH_HOME', undefined)
})

afterEach(() => vi.unstubAllEnvs())

afterAll(async () => {
  await rm(isolatedHome, { recursive: true, force: true })
})

function execution(sessionId?: string): ToolExecution {
  return {
    signal: testToolSignal,
    token: Symbol('bash-env-test') as ToolExecution['token'],
    callId: ToolCallId('bash-env-call'),
    rootCallId: ToolCallId('bash-env-call'),
    name: 'bash',
    arguments: { command: 'true' },
    ...(sessionId === undefined
      ? {}
      : {
        agent: {
          session: {
            header: { version: SESSION_FORMAT_VERSION, id: sessionId, createdAt: 0, isSeeded: false },
          },
        } as unknown as Agent,
      }),
  }
}

describe('ShellEnvRegistry', () => {
  it('collects unconditional shell facts and the current agent session id', () => {
    const ctx = new Context()
    const registry = new ShellEnvRegistry(ctx, { orsusHome: './test-orsus-home' })

    expect(registry.collect(execution())).toEqual({
      ORSUS_HOME: resolve('./test-orsus-home'),
      ORSUS_SHELL: '1',
    })
    expect(registry.collect(execution('session-a'))).toEqual({
      ORSUS_HOME: resolve('./test-orsus-home'),
      ORSUS_SESSION_ID: 'session-a',
      ORSUS_SHELL: '1',
    })
  })

  it('collects the launcher-provided profile name and directory when a profile context exists', () => {
    const ctx = new Context()
    ctx.provide('profileContext', {
      name: 'web', dir: '/profiles/web', patchPath: '/profiles/web/cordis.patch.yml', installAnchor: '/orsus/package.json',
      cwd: '/work', home: '/home', startedBundles: [], overlays: [], telemetryDisabledEnv: undefined,
    })
    const registry = new ShellEnvRegistry(ctx, { orsusHome: './test-orsus-home' })
    expect(registry.collect(execution())).toMatchObject({ ORSUS_PROFILE: 'web', ORSUS_PROFILE_DIR: '/profiles/web' })
    expect(() => registry.register({
      name: 'profile-claimer',
      variables: { ORSUS_PROFILE: { description: 'Reserved key.' } },
      resolve: () => ({}),
    })).toThrow(/reserved key "ORSUS_PROFILE"/)
  })

  it('resolves ORSUS_HOME from ORSUS_HOME, DSH_HOME, or the user-home default', () => {
    vi.stubEnv('ORSUS_HOME', './ambient-orsus-home')
    vi.stubEnv('DSH_HOME', './ambient-earlier-home')
    const fromOrsus = new ShellEnvRegistry(new Context())
    expect(fromOrsus.collect(execution()).ORSUS_HOME).toBe(resolve('./ambient-orsus-home'))

    vi.stubEnv('ORSUS_HOME', undefined)
    const fromEnvironment = new ShellEnvRegistry(new Context())
    expect(fromEnvironment.collect(execution()).ORSUS_HOME).toBe(resolve('./ambient-earlier-home'))

    vi.stubEnv('DSH_HOME', undefined)
    const fromDefault = new ShellEnvRegistry(new Context())
    expect(fromDefault.collect(execution()).ORSUS_HOME).toBe(join(homedir(), '.orsus'))
  })

  it('collects declared contributor variables and omits unavailable values', () => {
    const ctx = new Context()
    const registry = new ShellEnvRegistry(ctx, { orsusHome: './test-orsus-home' })
    registry.register({
      name: 'optional-session-fact',
      variables: {
        ORSUS_SESSION_OPTIONAL: { description: 'Optional session-scoped test fact.' },
      },
      resolve: exec => exec.agent === undefined ? {} : { ORSUS_SESSION_OPTIONAL: exec.agent.session.header.id },
    })
    registry.register({
      name: 'always-available-fact',
      variables: {
        ORSUS_ALWAYS_AVAILABLE: { description: 'Always-available test fact.' },
      },
      resolve: () => ({ ORSUS_ALWAYS_AVAILABLE: 'yes' }),
    })

    expect(registry.collect(execution())).not.toHaveProperty('ORSUS_SESSION_OPTIONAL')
    expect(registry.collect(execution()).ORSUS_ALWAYS_AVAILABLE).toBe('yes')
    expect(registry.collect(execution('session-b')).ORSUS_SESSION_OPTIONAL).toBe('session-b')
    expect(registry.list()).toEqual([
      {
        contributor: 'always-available-fact',
        description: 'Always-available test fact.',
        key: 'ORSUS_ALWAYS_AVAILABLE',
      },
      {
        contributor: 'optional-session-fact',
        description: 'Optional session-scoped test fact.',
        key: 'ORSUS_SESSION_OPTIONAL',
      },
    ])
  })

  it('rejects duplicate variable ownership at registration time', () => {
    const ctx = new Context()
    const registry = new ShellEnvRegistry(ctx, { orsusHome: './test-orsus-home' })
    registry.register({
      name: 'first',
      variables: { ORSUS_SHARED: { description: 'First owner.' } },
      resolve: () => ({ ORSUS_SHARED: 'first' }),
    })

    expect(() => registry.register({
      name: 'second',
      variables: { ORSUS_SHARED: { description: 'Second owner.' } },
      resolve: () => ({ ORSUS_SHARED: 'second' }),
    })).toThrow(/ORSUS_SHARED.*first.*second|ORSUS_SHARED.*second.*first/)
  })

  it('rejects duplicate contributor names and malformed declarations', () => {
    const registry = new ShellEnvRegistry(new Context(), { orsusHome: './test-orsus-home' })
    registry.register({
      name: 'declared',
      variables: { ORSUS_DECLARED: { description: 'Declared fact.' } },
      resolve: () => ({}),
    })

    expect(() => registry.register({
      name: 'declared',
      variables: { ORSUS_ANOTHER: { description: 'Another fact.' } },
      resolve: () => ({}),
    })).toThrow(/already registered/)
    expect(() => registry.register({
      name: ' ',
      variables: { ORSUS_BLANK_NAME: { description: 'Blank owner.' } },
      resolve: () => ({}),
    })).toThrow(/name must be non-empty/)
    const invalidKey: Record<string, { description: string }> = { orsus_invalid: { description: 'Invalid key.' } }
    expect(() => registry.register({
      name: 'invalid-key',
      variables: invalidKey,
      resolve: () => ({}),
    })).toThrow(/invalid key/)
    expect(() => registry.register({
      name: 'reserved-key',
      variables: { ORSUS_HOME: { description: 'Reserved key.' } },
      resolve: () => ({}),
    })).toThrow(/reserved key/)
    expect(() => registry.register({
      name: 'blank-description',
      variables: { ORSUS_BLANK_DESCRIPTION: { description: ' ' } },
      resolve: () => ({}),
    })).toThrow(/must describe/)
  })

  it('rejects undeclared variables returned by a contributor', () => {
    const ctx = new Context()
    const registry = new ShellEnvRegistry(ctx, { orsusHome: './test-orsus-home' })
    registry.register({
      name: 'drifted-provider',
      variables: { ORSUS_DECLARED: { description: 'Declared fact.' } },
      resolve: () => ({ ORSUS_UNDECLARED: 'bad' }),
    })

    expect(() => registry.collect(execution())).toThrow(/drifted-provider.*ORSUS_UNDECLARED/)
  })

  it('rejects non-string values returned by a contributor', () => {
    const registry = new ShellEnvRegistry(new Context(), { orsusHome: './test-orsus-home' })
    registry.register({
      name: 'wrong-value-type',
      variables: { ORSUS_STRING: { description: 'String fact.' } },
      resolve: () => ({ ORSUS_STRING: 42 }) as unknown as Record<'ORSUS_STRING', string>,
    })

    expect(() => registry.collect(execution())).toThrow(/wrong-value-type.*non-string.*ORSUS_STRING/)
  })

  it('removes an effect-scoped contributor when its plugin is disposed', async () => {
    const ctx = new Context()
    const registry = new ShellEnvRegistry(ctx, { orsusHome: './test-orsus-home' })
    const fiber = await ctx.plugin({
      inject: ['shellEnv'],
      apply(inner: Context) {
        inner.shellEnv.register({
          name: 'temporary',
          variables: { ORSUS_TEMPORARY: { description: 'Temporary fact.' } },
          resolve: () => ({ ORSUS_TEMPORARY: 'present' }),
        })
      },
    })

    expect(registry.collect(execution()).ORSUS_TEMPORARY).toBe('present')
    await fiber.dispose()
    expect(registry.collect(execution())).not.toHaveProperty('ORSUS_TEMPORARY')
  })

  it('returns an explicit contributor disposer', () => {
    const registry = new ShellEnvRegistry(new Context(), { orsusHome: './test-orsus-home' })
    const dispose = registry.register({
      name: 'explicit-disposal',
      variables: { ORSUS_EXPLICIT_DISPOSAL: { description: 'Explicitly disposed fact.' } },
      resolve: () => ({ ORSUS_EXPLICIT_DISPOSAL: 'present' }),
    })

    expect(registry.collect(execution()).ORSUS_EXPLICIT_DISPOSAL).toBe('present')
    dispose()
    expect(registry.collect(execution())).not.toHaveProperty('ORSUS_EXPLICIT_DISPOSAL')
  })

  it('the plugin registers the service with no contributors on load', async () => {
    const ctx = new Context()
    await ctx.plugin(BashEnvPlugin)
    expect(ctx.shellEnv).toBeInstanceOf(ShellEnvRegistry)
    expect(ctx.shellEnv.list()).toEqual([])
  })
})
