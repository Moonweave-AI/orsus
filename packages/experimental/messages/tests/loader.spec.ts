/** Real Loader composition and tool execution, with no live source or model account. */
import { Context } from '@moonweaveai/cordis'
import Loader from '@moonweaveai/cordis-plugin-loader'
import Include from '@moonweaveai/cordis-plugin-include'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import Tools from '@moonweaveai/cantilune-tools'
import LocalSubprocess from '@moonweaveai/cantilune-subprocess-local'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { expect,it } from 'vitest'
import { mkdtemp,readFile,writeFile,rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import * as Messages from '../src/index.ts'

it('boots the plugin from cordis.yml and unregisters model tools on unload',async()=>{
  const source=new URL('./fixtures/cordis.yml',import.meta.url)
  const fixture=await readFile(source,'utf8')
  const root=await mkdtemp(join(tmpdir(),'messages-loader-'))
  const ctx=new Context()
  const config=join(root,'cordis.yml')
  try {
    await writeFile(config,fixture)
    await ctx.plugin(Loader).await()
    ctx.loader.builtins.include=Include
    ctx.loader.builtins['fixture-system-prompt']=SystemPrompt
    ctx.loader.builtins['fixture-tools']=Tools
    ctx.loader.builtins['fixture-subprocess']=LocalSubprocess
    ctx.loader.builtins['fixture-messages']=Messages
    await ctx.loader.create({ name:'cordis:include',config:{ path:pathToFileURL(config).href } })
    await ctx.loader.await()
    const entry=[...ctx.loader.entries()].find(entry=>entry.options.id==='messages')
    if (entry?.fiber === undefined) throw new Error('message fixture did not activate')
    await entry.fiber.await()
    expect(ctx.tools.get('messages_get')).toBeDefined()
    expect(ctx.tools.get('messages_media')).toBeDefined()
    const media = await ctx.tools.execute({ callId: ToolCallId('messages-loader-media'), name: 'messages_media', arguments: { mediaId: 'missing' }, signal: new AbortController().signal })
    expect(media.content).toContainEqual({ type: 'text', text: JSON.stringify({ error: { code: 'media_unavailable', message: 'The attachment storage plugin is unavailable.' } }) })
    const result=await ctx.tools.execute({ callId:ToolCallId('messages-loader-read'),name:'messages_get',arguments:{ limit:10, order:'desc' },signal:new AbortController().signal })
    expect(result.content).toContainEqual({ type:'text',text:'{"items":[],"truncated":false,"hasMore":false,"nextCursor":null,"order":"desc","coverage":{"complete":false,"scope":"captured_records","absenceMeans":"not_observed"}}' })
    expect(entry?.fiber).toBeDefined()
    await entry?.fiber?.dispose()
    expect(ctx.tools.get('messages_get')).toBeUndefined()
    expect(ctx.tools.get('messages_media')).toBeUndefined()
    expect(await readFile(source,'utf8')).toBe(fixture)
  } finally {
    try { await ctx.fiber.dispose() } finally { await rm(root,{ recursive:true,force:true }) }
  }
})
