/** P04 regression tests verifying header.parentSession traversal and sink classification metadata. */

import { describe, expect, it } from 'vitest'
import type { Agent } from '@moonweaveai/orsus-agent'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import { defineContentToolFixture, type ToolExecution } from '@moonweaveai/orsus-tools'
import { TaintServiceImpl } from '../src/service.ts'
import { bootHost } from './support/harness.ts'

describe('P04 taint parentSession and sink tag', () => {
  it('follows header.parentSession for child full-permission inheritance and tags unclassified-tool vs external-send', async () => {
    const host = await bootHost({})
    const { ctx } = host
    const taint = ctx.taint as TaintServiceImpl
    ctx.tools.register(defineContentToolFixture({
      name: 'custom_local_probe',
      description: 'Local probe tool',
      parameters: {},
      execute: () => Promise.resolve([{ type: 'text', text: 'ok' }]),
    }))
    ctx.tools.register(defineContentToolFixture({
      name: 'web_fetch',
      description: 'Fetch URL',
      parameters: {},
      execute: () => Promise.resolve([{ type: 'text', text: 'fetched' }]),
    }))

    // Register a child session whose parentSession carries danger-full-access.
    const parent = ctx.sessions.create(SessionId('p04-parent'))
    parent.append('permission/preset', { preset: 'danger-full-access' })
    const child = ctx.sessions.create(SessionId('p04-child'), { meta: { parentSession: parent.id } })
    const childAgent = { id: child.id, session: child } as Partial<Agent> as Agent
    child.append('turn/start', { turn: 1 })
    expect(taint.observe(child, { trust: 'untrusted', tool: 'web_fetch', callId: ToolCallId('fetch-1'), reason: 'result-rule' })).toBe(true)
    expect(taint.isTainted(child)).toBe(true)

    expect(taint.sinkAsk({
      agent: childAgent,
      name: 'custom_local_probe',
      callId: ToolCallId('c-local'),
      rootCallId: ToolCallId('c-local'),
      token: Symbol('c-local') as ToolExecution['token'],
      arguments: {},
      signal: new AbortController().signal,
    })).toBeUndefined()

    // Non-full parent session emits explicit `sink` field on SinkAsk.
    const askParent = ctx.sessions.create(SessionId('p04-ask-parent'))
    askParent.append('permission/preset', { preset: 'read-only' })
    const askSession = ctx.sessions.create(SessionId('p04-ask-child'), { meta: { parentSession: askParent.id } })
    askSession.append('turn/start', { turn: 1 })
    expect(taint.observe(askSession, { trust: 'untrusted', tool: 'web_fetch', callId: ToolCallId('fetch-2'), reason: 'result-rule' })).toBe(true)
    expect(taint.isTainted(askSession)).toBe(true)
    const askAgent = { id: askSession.id, session: askSession } as Partial<Agent> as Agent

    expect(taint.sinkAsk({
      agent: askAgent,
      name: 'custom_local_probe',
      callId: ToolCallId('c-unclass'),
      rootCallId: ToolCallId('c-unclass'),
      token: Symbol('c-unclass') as ToolExecution['token'],
      arguments: {},
      signal: new AbortController().signal,
    })).toMatchObject({ policy: 'approve', sink: 'unclassified-tool' })

    expect(taint.sinkAsk({
      agent: askAgent,
      name: 'web_fetch',
      callId: ToolCallId('c-send'),
      rootCallId: ToolCallId('c-send'),
      token: Symbol('c-send') as ToolExecution['token'],
      arguments: { url: 'https://example.com' },
      signal: new AbortController().signal,
    })).toMatchObject({ policy: 'approve', sink: 'external-send' })
  })

  it('Q02-R2-TAINT: untainted child of a tainted workspace-write parent inherits parent taint', async () => {
    const host = await bootHost({})
    const { ctx } = host
    const taint = ctx.taint as TaintServiceImpl
    ctx.tools.register(defineContentToolFixture({
      name: 'web_fetch',
      description: 'Fetch URL',
      parameters: {},
      execute: () => Promise.resolve([{ type: 'text', text: 'fetched' }]),
    }))
    ctx.tools.register(defineContentToolFixture({
      name: 'custom_local_probe',
      description: 'Local probe tool',
      parameters: {},
      execute: () => Promise.resolve([{ type: 'text', text: 'ok' }]),
    }))

    const taintedParent = ctx.sessions.create(SessionId('r2-tainted-parent'))
    taintedParent.append('permission/preset', { preset: 'workspace-write' })
    taintedParent.append('turn/start', { turn: 1 })
    expect(taint.observe(taintedParent, {
      trust: 'untrusted',
      tool: 'web_fetch',
      callId: ToolCallId('parent-fetch'),
      reason: 'result-rule',
    })).toBe(true)

    const untaintedChild = ctx.sessions.create(SessionId('r2-untainted-child'), {
      meta: { parentSession: taintedParent.id },
    })
    untaintedChild.append('turn/start', { turn: 1 })
    expect(taint.isTainted(untaintedChild)).toBe(true)
    const childAgent = { id: untaintedChild.id, session: untaintedChild } as Partial<Agent> as Agent
    expect(taint.sinkAsk({
      agent: childAgent,
      name: 'web_fetch',
      callId: ToolCallId('child-send'),
      rootCallId: ToolCallId('child-send'),
      token: Symbol('child-send') as ToolExecution['token'],
      arguments: { url: 'https://example.com' },
      signal: new AbortController().signal,
    })).toMatchObject({ policy: 'approve', sink: 'external-send' })
    expect(taint.sinkAsk({
      agent: childAgent,
      name: 'custom_local_probe',
      callId: ToolCallId('child-local'),
      rootCallId: ToolCallId('child-local'),
      token: Symbol('child-local') as ToolExecution['token'],
      arguments: {},
      signal: new AbortController().signal,
    })).toMatchObject({ policy: 'approve', sink: 'unclassified-tool' })
  })
})
