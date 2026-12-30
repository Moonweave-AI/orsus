/** Windows desktop conversations obtained without activating a chat or inventing message times. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { createChatApps } from '../src/apps/chat-services.ts'
import { chatTimestamp, inferStructuredMessageType } from '../src/apps/local-message-bridge.ts'
import { readWindowsNotificationMessages, type WindowsNotificationApp, type WindowsNotificationMessage } from '../src/apps/windows-notification-reader.ts'
import { appContext, run } from './support/app-server.ts'
import { WindowsChatPreviews } from '../src/apps/windows-chat-preview.ts'

const now = new Date(2026, 11, 30, 6, 0)
const time = (hour: number, minute: number) => new Date(2026, 11, 30, hour, minute).toISOString()
function notifications(app: WindowsNotificationApp): WindowsNotificationMessage[] {
  return [
    { source: 'notification', app, id: 'a', conversationId: 'preview_a', conversationName: '项目群', senderName: '小李', text: '[图片]', occurredAt: time(3, 12) },
    { source: 'notification', app, id: 'b', conversationId: 'preview_b', conversationName: '文件传输助手', senderName: '文件传输助手', text: '[文件] 计划.pdf', occurredAt: time(2, 46) },
    { source: 'notification', app, id: 'c', conversationId: 'preview_c', conversationName: '老同学', senderName: '老同学', text: '上次的消息', occurredAt: time(1, 0) },
  ]
}

describe('QQ and WeChat desktop notifications', () => {
  it('coalesces requests, retains distinct updates with the same timestamp and discards work on disposal', async () => {
    const rows = notifications('wechat')
    const read = vi.fn(async () => rows)
    const previews = new WindowsChatPreviews(read)
    const [first, second] = await Promise.all([previews.read('wechat', 'wxid_a'), previews.read('wechat', 'wxid_a')])
    expect(first).toEqual(second)
    expect(read).toHaveBeenCalledTimes(1)
    read.mockResolvedValueOnce([{ ...rows[0]!, id: 'd', text: '[语音]' }])
    const updated = await previews.read('wechat', 'wxid_a', true)
    expect(updated.filter(row => row.conversationId === first[0]?.conversationId).map(row => row.text)).toEqual(['[语音]', '[图片]'])
    expect(await previews.read('wechat', 'wxid_b')).toEqual(rows)
    previews.dispose()
    await expect(previews.read('wechat', 'wxid_a')).rejects.toThrow()
  })

  it('reads only genuine chat notifications with valid arrival times and fails for an unreadable database', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orsus-toasts-'))
    const dbPath = join(dir, 'notifications.db')
    try {
      const db = new DatabaseSync(dbPath)
      try {
        db.exec(`
          CREATE TABLE NotificationHandler (RecordId INTEGER, PrimaryId TEXT);
          CREATE TABLE Notification (Id INTEGER PRIMARY KEY, HandlerId INTEGER, Payload BLOB, ArrivalTime TEXT);
          INSERT INTO NotificationHandler VALUES (1,'QQ'), (2,'Tencent.Weixin'), (3,'OtherQQ'), (4,'QQMail');
        `)
        const insert = db.prepare('INSERT INTO Notification(HandlerId,Payload,ArrivalTime) VALUES (?,?,?)')
        const ticks = String((BigInt(Date.parse(time(2, 46))) + 11_644_473_600_000n) * 10_000n)
        const toast = (name: string, text: string) => Buffer.from(`<toast><text>${name}</text><text>${text}</text></toast>`)
        insert.run(2, toast('文件传输助手', '[文件] 计划.pdf'), ticks)
        insert.run(1, toast('组会', 'a &amp; b &#x1f44d;'), ticks)
        insert.run(1, toast('新邮件来自 XX', '邮件'), ticks)
        insert.run(1, toast('只有日期', '内容'), '0')
        insert.run(1, toast('未来', '内容'), '999999999999999999')
        insert.run(3, toast('无关', '内容'), ticks)
        insert.run(4, toast('邮箱', '内容'), ticks)
      } finally {
        db.close()
      }
      const opts = { dbPath, platform: 'win32' as const }
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(now)
      const qq = await readWindowsNotificationMessages('qq', opts)
      expect(qq).toHaveLength(1)
      expect(qq[0]).toMatchObject({ conversationName: '组会', text: 'a & b 👍', occurredAt: time(2, 46) })
      expect(await readWindowsNotificationMessages('qq', { dbPath, platform: 'linux' })).toEqual([])
      const wx = await readWindowsNotificationMessages('wechat', opts)
      expect(wx).toHaveLength(1)
      expect(wx[0]).toMatchObject({ conversationName: '文件传输助手', text: '[文件] 计划.pdf' })
      await expect(readWindowsNotificationMessages('qq', { ...opts, dbPath: join(dir, 'missing.db') })).rejects.toThrow('Windows notifications')
    } finally {
      vi.useRealTimers()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([['qq', 'nt_msg.db-wal'], ['wechat', 'message_0.db']] as const)(
    'watches the %s message directory, coalesces writes and stops on release',
    async (app, filename) => {
      const dir = mkdtempSync(join(tmpdir(), 'orsus-observe-'))
      const registered = Promise.withResolvers<undefined>()
      const changed = vi.fn()
      const previews = new WindowsChatPreviews(async () => [], async () => {
        registered.resolve(undefined)
        return new Map([['owner', dir]])
      }, 25)
      try {
        const release = previews.observe(app, 'owner', changed)
        await registered.promise
        await new Promise(resolve => setImmediate(resolve))
        writeFileSync(join(dir, 'unrelated.txt'), 'metadata')
        await new Promise(resolve => setTimeout(resolve, 80))
        expect(changed).not.toHaveBeenCalled()
        for (let i = 0; i < 3; i++) writeFileSync(join(dir, filename), String(i))
        await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(1) })
        release()
        writeFileSync(join(dir, filename), 'after release')
        await new Promise(resolve => setTimeout(resolve, 80))
        expect(changed).toHaveBeenCalledTimes(1)
      } finally {
        previews.dispose()
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )

  it('checks the qq account before reading and never treats a preview as incoming', async () => {
    const app = 'qq' as const
    const id = '12345678'
    const account = 'QQ 12345678'
    const profiles = new Map([[id, 'only']])
    const read = vi.fn(async () => notifications(app))
    const previews = new WindowsChatPreviews(read, async () => profiles)
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no bridge'))
    try {
      const product = createChatApps(() => ({ windowsPreviews: previews })).find(item => item.id === app)!
      const method = 'local-qq'
      const options = { baseUrl: 'https://local.qq.orsus', method }
      const before = appContext(product, options)
      await expect(product.check(before)).rejects.toThrow()
      expect(read).not.toHaveBeenCalled()
      const context = appContext(product, { ...options, values: { desktopPreview: 'enabled' } })
      expect(await product.check(context)).toEqual({ account })
      const bound = { ...context, connection: { ...context.connection, account } }
      const [first] = notifications(app)
      expect((await run(product, 'chats.list', {}, bound)).data).toMatchObject([
        { name: '项目群', preview: '[图片]', previewOnly: true }, { name: '文件传输助手' }, { name: '老同学' },
      ])
      expect((await run(product, 'messages.list', { chat: first?.conversationId }, bound)).data).toMatchObject([
        { text: '[图片]', messageType: 'image', previewOnly: true, source: 'notification' },
      ])
      const seed = await product.events!.poll!(bound, undefined)
      expect(seed.events).toEqual([])
      read.mockResolvedValue([{ ...first!, id: 'd', conversationId: 'preview_d', conversationName: '新会话', text: '[视频]' }])
      const next = await product.events!.poll!(bound, seed.cursor)
      expect(next.events).toMatchObject([{ trigger: 'preview.updated', data: { messageType: 'video' } }])
      expect((await product.events!.poll!(bound, next.cursor)).events).toEqual([])
      profiles.set('other', 'second')
      await expect(run(product, 'chats.list', {}, bound)).rejects.toThrow('Cannot identify one local')
      profiles.delete(id)
      await expect(run(product, 'chats.list', {}, bound)).rejects.toThrow('Cannot identify one local')
      expect(read).toHaveBeenCalledTimes(4)
      previews.forget(context.connection.id)
      expect(await previews.read(app, id, false, context.connection.id)).toHaveLength(1)
    } finally {
      previews.dispose()
      fetch.mockRestore()
    }
  })

  it('uses a matching local OneBot for recent QQ conversations and never carries a changed login across accounts', async () => {
    const previews = new WindowsChatPreviews(async () => [], async () => new Map())
    let id = 12345678
    const second = Math.trunc(now.getTime() / 1000)
    const message = { message_id: 9, time: second, user_id: 456789, sender: { nickname: '小杨' },
      message: [{ type: 'reply', data: { id: 5 } }, { type: 'image', data: { file: 'photo.jpg' } }] }
    const requests: string[] = []
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const path = new URL(url instanceof Request ? url.url : url).pathname
      requests.push(path)
      if (init?.redirect !== 'error') throw new Error('Only loopback requests are expected')
      const data = path === '/get_login_info' ? { user_id: id, nickname: '本机' }
        : path === '/get_recent_contact' ? [{ peerUin: '7654321', chatType: 2, peerName: '技术组', msgTime: String(second), lastestMsg: message }]
          : path === '/get_group_msg_history' ? { messages: [message] } : []
      return Response.json({ status: 'ok', retcode: 0, data })
    })
    try {
      const app = createChatApps(() => ({ windowsPreviews: previews })).find(item => item.id === 'qq')!
      const ctx = appContext(app, { method: 'local-qq', baseUrl: 'https://local.qq.orsus', values: { desktopPreview: 'enabled' } })
      const account = '本机 (12345678)'
      expect(await app.check(ctx)).toEqual({ account })
      const bound = { ...ctx, connection: { ...ctx.connection, account } }
      expect((await run(app, 'chats.list', {}, bound)).data).toMatchObject([
        { id: 'group:7654321', name: '技术组', at: now.toISOString(), preview: '[引用消息 #5] [图片: photo.jpg]' },
      ])
      expect((await run(app, 'messages.list', { chat: 'group:7654321' }, bound)).data).toMatchObject([
        { id: '9', at: now.toISOString(), messageType: 'image', quotedMessageId: '5', attachments: [{ kind: 'image', name: 'photo.jpg' }] },
      ])
      id = 87654321
      await expect(run(app, 'messages.list', { chat: 'group:7654321' }, bound)).rejects.toThrow()
      expect(requests.filter(path => path === '/get_group_msg_history')).toHaveLength(1)
    } finally {
      previews.dispose()
      fetch.mockRestore()
    }
  })

  it('uses real per-chat history times on a QQ reader without the recent contacts extension', async () => {
    const previews = new WindowsChatPreviews(async () => [], async () => new Map())
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const path = new URL(url instanceof Request ? url.url : url).pathname
      if (path === '/get_recent_contact') return Response.json({ status: 'failed', retcode: 1404 })
      if (path.endsWith('_msg_history')) {
        const request: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
        expect(request).toMatchObject({ count: 1 })
      }
      const data = path === '/get_login_info' ? { user_id: 12345678 }
        : path === '/get_group_list' ? [{ group_id: 123456, group_name: '夜班' }]
          : path === '/get_friend_list' ? [{ user_id: 876543, nickname: '小林' }]
            : path === '/get_group_msg_history' ? { messages: [{ message_id: 9, raw_message: '无时间' }] }
              : { messages: [{ message_id: 10, raw_message: '收到了', time: now.getTime() / 1000 }] }
      return Response.json({ status: 'ok', retcode: 0, data })
    })
    try {
      const app = createChatApps(() => ({ windowsPreviews: previews })).find(item => item.id === 'qq')!
      const ctx = appContext(app, { method: 'local-qq', baseUrl: 'https://local.qq.orsus', values: { desktopPreview: 'enabled' } })
      const result = await run(app, 'chats.list', {}, ctx)
      expect(result.data).toEqual([
        { id: 'private:876543', name: '小林', at: now.toISOString(), preview: '收到了' },
        { id: 'group:123456', name: '夜班', at: '', preview: '无时间' },
      ])
    } finally {
      fetch.mockRestore()
      previews.dispose()
    }
  })

  it('only accepts explicit source timestamps and keeps missing or invalid times empty', () => {
    expect(chatTimestamp(now.getTime() / 1000)).toBe(now.toISOString())
    expect(chatTimestamp(String(now.getTime()))).toBe(now.toISOString())
    expect(chatTimestamp(now.toISOString())).toBe(now.toISOString())
    for (const value of [undefined, null, '', 'today', 0, -1, Infinity, Number.NaN]) expect(chatTimestamp(value)).toBe('')
  })

  it('identifies an empty QQ notification source as waiting, without filling it with history', async () => {
    const previews = new WindowsChatPreviews(async () => [], async () => new Map([['12345678', 'local']]))
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no bridge'))
    try {
      const product = createChatApps(() => ({ windowsPreviews: previews })).find(item => item.id === 'qq')!
      const context = appContext(product, { baseUrl: 'https://local.qq.orsus', method: 'local-qq', values: { desktopPreview: 'enabled' } })
      expect(await product.check(context)).toEqual({ account: 'QQ 12345678' })
      expect((await run(product, 'account.get', {}, context)).data).toMatchObject([{ liveSync: 'waiting-notifications', latestMessageAt: null }])
      expect((await run(product, 'chats.list', {}, context)).data).toEqual([])
    } finally {
      fetch.mockRestore()
      previews.dispose()
    }
  })

  it('recognizes desktop labels without claiming to have retrieved their contents', () => {
    const types = {
      图片: 'image', 语音: 'audio', 视频: 'video', 文件: 'file', 表情: 'sticker', 动画表情: 'sticker',
      位置: 'location', 链接: 'link', 名片: 'contact', 聊天记录: 'forward', 视频号: 'channel', 红包: 'redpacket',
      转账: 'transfer', 小程序: 'miniprogram', 音乐: 'music', 视频通话: 'voip', 引用: 'reply', 拍一拍: 'pat',
      群公告: 'announcement', 投票: 'poll', 屏幕共享: 'screen-share', 戳一戳: 'poke', 礼物: 'gift', 系统消息: 'system',
    }
    for (const [label, type] of Object.entries(types)) expect(inferStructuredMessageType(`[${label}]`)).toBe(type)
  })
})
