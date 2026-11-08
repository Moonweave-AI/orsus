/** Test-only profile observer. It writes counters and query visibility, never chat text. */
import { writeFile } from 'node:fs/promises'

export const inject = ['messageRuntime', 'tools']

export function apply(ctx, config) {
  let active = true
  let timer
  let wake = () => {}
  const running = (async () => {
    try {
      while (active) {
        const list = await ctx.messageRuntime.control('capture_list', {})
        const status = list?.sources?.[0]?.status
        const state = status?.state
        if (state === 'error' || state === 'blocked') throw new Error('capture_not_ready')
        if (state === 'waiting' && Number(status.last_success_ms) > (config.afterSuccess ?? 0)) {
          const counters = await ctx.messageRuntime.control('capture_audit', { account: config.account })
          const result = await ctx.tools.execute({ callId: 'live-profile-query', name: 'messages_get', arguments: { limit: 100, order: 'desc' }, signal: new AbortController().signal })
          const block = result.content.find(item => item.type === 'text')
          const value = JSON.parse(block?.text ?? '{}')
          const items = value.accounts?.flatMap(account => account.items ?? []).filter(item => item.platform === 'wechat') ?? []
          const names = items.filter(item => item.senderName && item.senderName !== item.senderId).length
          const nicknames = items.filter(item => item.senderLabels?.nickname && item.senderLabels.nickname !== item.senderId).length
          const conversations = items.filter(item => item.conversationName && item.conversationName !== item.conversationId).length
          await writeFile(config.report, JSON.stringify({ counters, visible: items.length > 0, names, nicknames, conversations,
            observations: status.observations, lastSuccess: Number(status.last_success_ms), pid: process.pid }) + '\n')
          return
        }
        await new Promise(resolve => { timer = setTimeout(resolve, 250); wake = () => { clearTimeout(timer); resolve() } })
      }
    } catch {
      if (active) await writeFile(config.report, JSON.stringify({ failed: true }) + '\n')
    }
  })()
  ctx.effect(() => async () => { active = false; wake(); await running; await writeFile(config.disposed, 'disposed\n') })
}
