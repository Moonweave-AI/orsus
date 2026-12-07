/** PlatformAccount principalScope synchronization with LocalCredentialProvider across sign-in, switch, sign-out, and restart. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Authorization from '@moonweaveai/cantilune-authorization'
import { credentialRef } from '@moonweaveai/cantilune-credentials'
import { LocalCredentialProvider } from '@moonweaveai/cantilune-credentials-local'
import PlatformAccount from '../src/index.ts'

const CLIENT = { version: '0.1.0-test', locale: 'en-US', timezoneOffsetSeconds: 0 }

describe('PlatformAccount principalScope integration', () => {
  const dirs: string[] = []
  const contexts: Context[] = []

  async function bootAccount(credFile: string): Promise<Context> {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LocalCredentialProvider, { path: credFile, watch: false }).await()
    await ctx.plugin(Authorization).await()
    await ctx.plugin(PlatformAccount, {}).await()
    return ctx
  }

  afterEach(async () => {
    for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('tracks legacy null -> User A -> signed-out -> User B -> User A and preserves scope across restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'account-principal-scope-'))
    dirs.push(dir)
    const credFile = join(dir, '.credentials.yaml')
    const volcRef = credentialRef('VOLCENGINE_API_KEY')

    const ctx = await bootAccount(credFile)
    const observedAtEvent: Array<{ event: string; scope: string | null }> = []
    ctx.on('cantilune-account/identity-changed', () => {
      observedAtEvent.push({ event: 'identity-changed', scope: ctx.credentials.principalScope() })
    })
    ctx.on('cantilune-account/signed-out', () => {
      observedAtEvent.push({ event: 'signed-out', scope: ctx.credentials.principalScope() })
    })

    // Fresh host with zero registered accounts stays in legacy local-owner mode.
    expect(ctx.cantiluneAccount.principalScope?.()).toBeNull()
    expect(ctx.credentials.principalScope()).toBeNull()

    // Register User A: scope switches before identity-changed fires.
    await ctx.cantiluneAccount.register(CLIENT, 'http://127.0.0.1:4000', 'web', 'alice@example.com', 'password-a-123')
    const alice = await ctx.cantiluneAccount.getActiveIdentity()
    expect(alice).not.toBeNull()
    const aliceScope = `account-${alice!.userId}`
    expect(ctx.cantiluneAccount.principalScope?.()).toBe(aliceScope)
    expect(ctx.credentials.principalScope()).toBe(aliceScope)
    expect(observedAtEvent.at(-1)).toEqual({ event: 'identity-changed', scope: aliceScope })

    await ctx.credentials.set(volcRef, 'alice-volc-key')
    expect(await ctx.credentials.resolve(volcRef)).toEqual({ value: 'alice-volc-key', source: 'file' })

    // Sign out: scope switches to signed-out before signed-out event fires.
    observedAtEvent.length = 0
    await ctx.cantiluneAccount.signOut(CLIENT)
    expect(ctx.cantiluneAccount.principalScope?.()).toBe('signed-out')
    expect(ctx.credentials.principalScope()).toBe('signed-out')
    expect(observedAtEvent[0]).toEqual({ event: 'signed-out', scope: 'signed-out' })
    expect(await ctx.credentials.resolve(volcRef)).toBeUndefined()
    await expect(ctx.credentials.set(volcRef, 'denied')).rejects.toThrow('Sign in required to modify credentials')

    // Restart while signed out: stays in signed-out scope because accounts exist.
    await ctx.fiber.dispose()
    const restartedSignedOut = await bootAccount(credFile)
    expect(restartedSignedOut.cantiluneAccount.principalScope?.()).toBe('signed-out')
    expect(restartedSignedOut.credentials.principalScope()).toBe('signed-out')
    expect(await restartedSignedOut.credentials.resolve(volcRef)).toBeUndefined()

    // Register User B: User A's key is invisible; User B writes their own key.
    await restartedSignedOut.cantiluneAccount.register(CLIENT, 'http://127.0.0.1:4000', 'web', 'bob@example.com', 'password-b-123')
    const bob = await restartedSignedOut.cantiluneAccount.getActiveIdentity()
    expect(bob).not.toBeNull()
    expect(restartedSignedOut.credentials.principalScope()).toBe(`account-${bob!.userId}`)
    expect(await restartedSignedOut.credentials.resolve(volcRef)).toBeUndefined()
    await restartedSignedOut.credentials.set(volcRef, 'bob-volc-key')
    expect(await restartedSignedOut.credentials.resolve(volcRef)).toEqual({ value: 'bob-volc-key', source: 'file' })

    // Direct switch User B -> User A via password sign-in restores User A's vault.
    await restartedSignedOut.cantiluneAccount.signInWithPassword(CLIENT, 'http://127.0.0.1:4000', 'web', 'alice@example.com', 'password-a-123')
    expect(restartedSignedOut.credentials.principalScope()).toBe(aliceScope)
    expect(await restartedSignedOut.credentials.resolve(volcRef)).toEqual({ value: 'alice-volc-key', source: 'file' })

    // Restart while signed in as User A restores User A's scope automatically.
    await restartedSignedOut.fiber.dispose()
    const restartedAlice = await bootAccount(credFile)
    expect(restartedAlice.cantiluneAccount.principalScope?.()).toBe(aliceScope)
    expect(restartedAlice.credentials.principalScope()).toBe(aliceScope)
    expect(await restartedAlice.credentials.resolve(volcRef)).toEqual({ value: 'alice-volc-key', source: 'file' })
  })
})
