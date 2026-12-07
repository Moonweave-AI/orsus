import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { CredentialProvider } from '@moonweaveai/cantilune-credentials'
import type { CredentialInfo, CredentialKey, CredentialRecord, CredentialRecordInfo, CredentialRef, ResolvedCredential } from '@moonweaveai/cantilune-credentials'
import LlmRuntime, { LlmAdapter } from '@moonweaveai/cantilune-llm'
import type { GenerateOptions, LlmConfigurableProvider, StreamChunk } from '@moonweaveai/cantilune-llm'

/** The smallest provider the usage registry can mount on; storage is irrelevant here. */
class NullCredentials extends CredentialProvider {
  protected override resolveCredential(_ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    return Promise.resolve(undefined)
  }

  override describe(_ref: CredentialRef): Promise<CredentialInfo> {
    return Promise.resolve({ configured: false, writable: false })
  }

  override set(): Promise<void> { return Promise.resolve() }
  override unset(): Promise<void> { return Promise.resolve() }
  protected override readCredentialRecord(_key: CredentialKey): Promise<CredentialRecord | undefined> {
    return Promise.resolve(undefined)
  }

  override describeRecord(): Promise<CredentialRecordInfo> { return Promise.resolve({ configured: false, writable: false }) }
  override listRecords(): Promise<[]> { return Promise.resolve([]) }
  protected override modifyCredentialRecord(): Promise<undefined> { return Promise.resolve(undefined) }
  override deleteRecord(): Promise<void> { return Promise.resolve() }
}

class IdleAdapter extends LlmAdapter {
  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    await Promise.resolve()
    yield * []
  }
}

const entry = (provider: string, credentialRefs?: string[]): LlmConfigurableProvider => ({
  provider,
  displayName: `Name of ${provider}`,
  settingsNs: 'llm-test',
  settingsPath: [provider],
  ...credentialRefs === undefined ? {} : { credentialRefs },
})

describe('credential usage of provider routes', () => {
  it('reports each declared route as a dependent of the references its profile names', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerConfigurableProviders([entry('openai', ['OPENAI_API_KEY']), entry('azure', ['AZURE_KEY', 'OPENAI_API_KEY']), entry('local')])
    expect(ctx.llm.credentialUsage()).toEqual([
      { credential: 'OPENAI_API_KEY', consumer: { kind: 'llm-route', id: 'openai', label: 'Name of openai' } },
      { credential: 'AZURE_KEY', consumer: { kind: 'llm-route', id: 'azure', label: 'Name of azure' } },
      { credential: 'OPENAI_API_KEY', consumer: { kind: 'llm-route', id: 'azure', label: 'Name of azure' } },
    ])
  })

  it('registers itself with the credentials seam once that service exists, and withdraws with it', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerConfigurableProviders([entry('openai', ['OPENAI_API_KEY'])])
    const credentials = ctx.plugin(NullCredentials)
    await credentials
    expect(await ctx.credentials.usageOf('OPENAI_API_KEY')).toEqual([
      { kind: 'llm-route', id: 'openai', label: 'Name of openai' },
    ])
    await credentials.dispose()
    expect(ctx.get('credentials')).toBeUndefined()
  })

  it('detaches the credential reference list from the registered entry', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const refs = ['A']
    ctx.llm.registerConfigurableProviders([entry('p', refs)])
    refs.push('B')
    const [listed] = ctx.llm.listConfigurableProviders()
    expect(listed!.credentialRefs).toEqual(['A'])
    listed!.credentialRefs = ['mutated']
    expect(ctx.llm.listConfigurableProviders()[0]!.credentialRefs).toEqual(['A'])
  })
})

describe('removal impact with shared credentials', () => {
  it('lists the references the route names and the other routes that share them', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['openai', 'azure', 'local'], new IdleAdapter())
    ctx.llm.registerConfigurableProviders([entry('openai', ['KEY']), entry('azure', ['KEY', 'OTHER']), entry('local', ['UNRELATED']), entry('bare')])
    expect(ctx.llm.removalImpact('openai')).toEqual({
      provider: 'openai',
      credentialRefs: ['KEY'],
      users: [{ kind: 'llm-route', id: 'azure', label: 'Name of azure' }],
      fallbackProvider: 'azure',
    })
    expect(ctx.llm.removalImpact('bare').users).toEqual([])
    expect(ctx.llm.removalImpact('bare').credentialRefs).toEqual([])
  })
})
