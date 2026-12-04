/** Resilient model route resolution for resident charters, triage, and workspace sessions. */

import { describe, expect, it, vi } from 'vitest'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import {
  latestSessionModelSelection,
  parseModelRoute,
  primeResidentModelCache,
  resolveResidentCallConfig,
  resolveResidentModel,
  resolveResidentModelAsync,
  TopicKey,
} from '../src/index.ts'
import { approval, charterDraft, provisionRequest } from './harness.ts'
import { bootHost, makeDisk, prompt, stopHost } from './threads-fixtures.ts'

describe('resilient resident model resolution', () => {
  it('parses provider/model routes and ignores bare legacy names', () => {
    expect(parseModelRoute('openai/gpt-4o-mini')).toEqual({ provider: 'openai', model: 'gpt-4o-mini' })
    expect(parseModelRoute('deepseek/deepseek-chat')).toEqual({ provider: 'deepseek', model: 'deepseek-chat' })
    expect(parseModelRoute('Sonnet 5.5')).toBeUndefined()
    expect(parseModelRoute('')).toBeUndefined()
    expect(parseModelRoute(undefined)).toBeUndefined()
  })

  it('falls back from bare legacy or unconfigured models to agentDefaultModel and then configured openai/deepseek providers', async () => {
    const host = await bootHost(await makeDisk())
    const openaiAdapter = new MockAdapter([])
    vi.spyOn(openaiAdapter, 'listModels').mockResolvedValue([
      { provider: 'openai', id: 'gpt-4o-mini', name: 'GPT-4o mini' },
    ])
    const deepseekAdapter = new MockAdapter([])
    vi.spyOn(deepseekAdapter, 'listModels').mockResolvedValue([
      { provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' },
    ])
    host.ctx.llm.registerAdapter(['openai'], openaiAdapter)
    host.ctx.llm.registerAdapter(['deepseek'], deepseekAdapter)

    // Registered explicit model wins.
    expect(resolveResidentModel(host.ctx, 'openai/gpt-4o-mini')).toEqual({ provider: 'openai', model: 'gpt-4o-mini' })
    expect(await resolveResidentModelAsync(host.ctx, 'deepseek/deepseek-chat')).toEqual({
      provider: 'deepseek', model: 'deepseek-chat',
    })

    // Bare legacy name falls back to registered agentDefaultModel (`mock/mock`).
    expect(resolveResidentModel(host.ctx, 'Sonnet 5.5')).toMatchObject({ provider: 'mock', model: 'mock' })
    expect(await resolveResidentModelAsync(host.ctx, 'Sonnet 5.5')).toMatchObject({ provider: 'mock', model: 'mock' })

    // When agentDefaultModel points to unconfigured cantilune-official, prefer configured openai over unconfigured default.
    vi.spyOn(host.ctx.agentDefaultModel, 'currentSelection').mockReturnValue({
      provider: 'cantilune-official', model: 'deepseek-flash',
    })
    await primeResidentModelCache(host.ctx)
    expect(resolveResidentModel(host.ctx, 'Sonnet 5.5')).toEqual({ provider: 'openai', model: 'gpt-4o-mini' })
    expect(await resolveResidentModelAsync(host.ctx, 'cantilune-official/deepseek-flash')).toEqual({
      provider: 'openai', model: 'gpt-4o-mini',
    })
    expect(await resolveResidentCallConfig(host.ctx, {
      provider: 'cantilune-official', model: 'deepseek-flash',
    })).toMatchObject({ provider: 'openai', model: 'gpt-4o-mini' })

    await stopHost(host.ctx)
  })

  it('falls back from registered cantilune-official with zero advertised models to configured openai/deepseek', async () => {
    const host = await bootHost(await makeDisk())
    const officialAdapter = new MockAdapter([])
    vi.spyOn(officialAdapter, 'listModels').mockResolvedValue([])
    const openaiAdapter = new MockAdapter([])
    vi.spyOn(openaiAdapter, 'listModels').mockResolvedValue([
      { provider: 'openai', id: 'gpt-4o-mini', name: 'GPT-4o mini' },
    ])
    host.ctx.llm.registerAdapter(['cantilune-official'], officialAdapter)
    host.ctx.llm.registerAdapter(['openai'], openaiAdapter)
    vi.spyOn(host.ctx.agentDefaultModel, 'currentSelection').mockReturnValue({
      provider: 'cantilune-official', model: 'deepseek-flash',
    })

    await primeResidentModelCache(host.ctx)
    expect(resolveResidentModel(host.ctx, 'Sonnet 5.5')).toEqual({ provider: 'openai', model: 'gpt-4o-mini' })
    expect(resolveResidentModel(host.ctx, 'cantilune-official/deepseek-flash')).toEqual({ provider: 'openai', model: 'gpt-4o-mini' })
    expect(await resolveResidentModelAsync(host.ctx, 'Sonnet 5.5')).toEqual({ provider: 'openai', model: 'gpt-4o-mini' })
    expect(await resolveResidentModelAsync(host.ctx, 'cantilune-official/deepseek-flash')).toEqual({
      provider: 'openai', model: 'gpt-4o-mini',
    })
    expect(await resolveResidentCallConfig(host.ctx, {
      provider: 'cantilune-official', model: 'deepseek-flash',
    })).toMatchObject({ provider: 'openai', model: 'gpt-4o-mini' })

    // Once cantilune-official advertises a model, the default selection is accepted again.
    vi.spyOn(officialAdapter, 'listModels').mockResolvedValue([
      { provider: 'cantilune-official', id: 'deepseek-flash', name: 'DeepSeek Flash' },
    ])
    await primeResidentModelCache(host.ctx)
    expect(resolveResidentModel(host.ctx, 'Sonnet 5.5')).toEqual({
      provider: 'cantilune-official', model: 'deepseek-flash',
    })
    expect(await resolveResidentModelAsync(host.ctx, 'Sonnet 5.5')).toEqual({
      provider: 'cantilune-official', model: 'deepseek-flash',
    })

    await stopHost(host.ctx)
  })

  it('opens a resident thread cleanly with a per-Space workspace cwd even when the charter specifies a bare legacy model name', async () => {
    const host = await bootHost(await makeDisk(), { script: [textResponse('hello from configured model')] })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada', {
      charter: charterDraft({
        capabilities: { model: 'Sonnet 5.5', systemPrompt: '', skills: [], mcpServers: [], plugins: [] },
      }),
    }), approval)
    const agent = await host.ctx.residents.openThread(id, TopicKey('main'))
    expect(agent.session.header.cwd).toContain('/workspaces/')
    await prompt(host.ctx, agent.id, 'Hi Ada')
    expect(host.adapter.requests).toHaveLength(1)
    expect(host.adapter.requests[0]).toMatchObject({ provider: 'mock', model: 'mock' })
    await stopHost(host.ctx)
  })

  it('throws an actionable Settings -> Models error when no provider is configured anywhere', async () => {
    const host = await bootHost(await makeDisk())
    vi.spyOn(host.ctx.llm, 'listProviders').mockReturnValue([])
    await expect(resolveResidentModelAsync(host.ctx, 'Sonnet 5.5')).rejects.toThrow('Settings -> Models')
    await expect(resolveResidentCallConfig(host.ctx, {
      provider: 'cantilune-official', model: 'deepseek-flash',
    })).rejects.toThrow('Settings -> Models')
    await stopHost(host.ctx)
  })

  it('prefers configured openai/anthropic/google providers and skips providers with zero models or missing credentials', async () => {
    const host = await bootHost(await makeDisk())
    const emptyOpenai = new MockAdapter([])
    vi.spyOn(emptyOpenai, 'listModels').mockResolvedValue([])
    const anthropicAdapter = new MockAdapter([])
    vi.spyOn(anthropicAdapter, 'listModels').mockResolvedValue([
      { provider: 'anthropic', id: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
    ])
    const googleAdapter = new MockAdapter([])
    vi.spyOn(googleAdapter, 'listModels').mockResolvedValue([
      { provider: 'google', id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
    ])
    host.ctx.llm.registerAdapter(['openai'], emptyOpenai)
    host.ctx.llm.registerAdapter(['google'], googleAdapter)
    host.ctx.llm.registerAdapter(['anthropic'], anthropicAdapter)
    vi.spyOn(host.ctx.agentDefaultModel, 'currentSelection').mockReturnValue({
      provider: 'openai', model: 'gpt-4o',
    })

    await primeResidentModelCache(host.ctx)
    expect(resolveResidentModel(host.ctx, 'openai/gpt-4o')).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4' })
    expect(await resolveResidentModelAsync(host.ctx, 'openai/gpt-4o')).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4' })
    expect(await resolveResidentCallConfig(host.ctx, { model: '' })).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-4' })
    await stopHost(host.ctx)
  })

  it('carries a non-empty reasoning effort from the latest model/selection and omits an empty one', async () => {
    const host = await bootHost(await makeDisk())
    const session = host.ctx.sessions.create()
    session.append('model/selection', { provider: 'anthropic', model: 'claude-sonnet-4', reasoningEffort: 'high' })
    expect(latestSessionModelSelection(session)).toEqual({
      provider: 'anthropic', model: 'claude-sonnet-4', reasoningEffort: 'high',
    })
    session.append('model/selection', { provider: 'anthropic', model: 'claude-sonnet-4', reasoningEffort: '' })
    expect(latestSessionModelSelection(session)).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4' })
    session.append('model/selection', { provider: 'openai', model: 'gpt-4o-mini' })
    expect(latestSessionModelSelection(session)).toEqual({ provider: 'openai', model: 'gpt-4o-mini' })
    await stopHost(host.ctx)
  })

  it('respects an explicit model/selection event recorded on an opened resident thread', async () => {
    const host = await bootHost(await makeDisk(), { script: [textResponse('first'), textResponse('second')] })
    const altAdapter = new MockAdapter([textResponse('switched')])
    vi.spyOn(altAdapter, 'listModels').mockResolvedValue([
      { provider: 'anthropic', id: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
    ])
    host.ctx.llm.registerAdapter(['anthropic'], altAdapter)
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada', {
      charter: charterDraft({
        capabilities: { model: 'mock/mock', systemPrompt: '', skills: [], mcpServers: [], plugins: [] },
      }),
    }), approval)
    const agent = await host.ctx.residents.openThread(id, TopicKey('main'))
    await prompt(host.ctx, agent.id, 'Hello on charter model')
    expect(host.adapter.requests).toHaveLength(1)

    // User switches the opened thread to anthropic/claude-sonnet-4 via model/selection.
    agent.session.append('model/selection', { provider: 'anthropic', model: 'claude-sonnet-4' })
    await prompt(host.ctx, agent.id, 'Continue on switched model')
    expect(altAdapter.requests).toHaveLength(1)
    expect(altAdapter.requests[0]).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-4' })
    await stopHost(host.ctx)
  })

  it('picks up an amended charter model on an already-open live Resident thread even after an earlier model/selection event', async () => {
    const host = await bootHost(await makeDisk(), { script: [textResponse('first')] })
    const anthropicAdapter = new MockAdapter([textResponse('manual-switch'), textResponse('after-later-switch')])
    vi.spyOn(anthropicAdapter, 'listModels').mockResolvedValue([
      { provider: 'anthropic', id: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
    ])
    const openaiAdapter = new MockAdapter([textResponse('amended-charter')])
    vi.spyOn(openaiAdapter, 'listModels').mockResolvedValue([
      { provider: 'openai', id: 'gpt-4o-mini', name: 'GPT-4o mini' },
    ])
    host.ctx.llm.registerAdapter(['anthropic'], anthropicAdapter)
    host.ctx.llm.registerAdapter(['openai'], openaiAdapter)

    const initialCaps = { model: 'mock/mock', systemPrompt: '', skills: [], mcpServers: [], plugins: [] }
    const resident = await host.ctx.residents.provision(provisionRequest('Ada', {
      charter: charterDraft({ capabilities: initialCaps }),
    }), approval)
    const agent = await host.ctx.residents.openThread(resident.id, TopicKey('chat:ch-live-model'))
    await prompt(host.ctx, agent.id, 'Turn 1 on initial charter model')
    expect(host.adapter.requests).toHaveLength(1)

    // Earlier explicit model/selection switches this thread to anthropic/claude-sonnet-4.
    agent.session.append('model/selection', { provider: 'anthropic', model: 'claude-sonnet-4' })
    await prompt(host.ctx, agent.id, 'Turn 2 on explicit session selection')
    expect(anthropicAdapter.requests).toHaveLength(1)

    // Amending charter.capabilities.model supersedes the earlier model/selection on the very next turn.
    const amended = await host.ctx.residents.amendCharter(
      resident.id,
      { capabilities: { ...initialCaps, model: 'openai/gpt-4o-mini' } },
      resident.charterRevision,
      approval,
    )
    await prompt(host.ctx, agent.id, 'Turn 3 after charter model amendment')
    expect(openaiAdapter.requests).toHaveLength(1)
    expect(openaiAdapter.requests[0]).toMatchObject({ provider: 'openai', model: 'gpt-4o-mini' })

    // A later explicit model/selection after the amendment still takes effect, and a non-model rename preserves it.
    agent.session.append('model/selection', { provider: 'anthropic', model: 'claude-sonnet-4' })
    await host.ctx.residents.rename(resident.id, 'Ada Lovelace', amended.charterRevision, approval)
    await prompt(host.ctx, agent.id, 'Turn 4 after later switch and rename')
    expect(anthropicAdapter.requests).toHaveLength(2)
    await stopHost(host.ctx)
  })
})
