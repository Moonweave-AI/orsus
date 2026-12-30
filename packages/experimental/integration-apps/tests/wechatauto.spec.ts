/**
 * Unit tests for Orsus's pure `wechatauto-replica` WeChat integration covering all 17 operations,
 * rich message normalization, daily/group send rate limits, live `observe`, and `events.poll`
 * (`message.received`, `message.recalled`, `directory.updated`).
 */

import { execFileSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { createChatApps } from '../src/apps/chat-services.ts'
import { WechatSendLimit } from '../src/apps/send-limit.ts'
import type { WechatautoClient, WechatautoEventEntry } from '../src/apps/wechatauto-bridge.ts'
import { WECHATAUTO_WORKER_PY } from '../src/apps/wechatauto-worker-source.ts'
import { findPythonProgram } from './python-program.ts'
import { appContext, run } from './support/app-server.ts'

function createMockWechatauto() {
  let seq = 0
  let digest = 'dir-v1'
  let groupCount = 1
  let friendCount = 2
  const events: WechatautoEventEntry[] = []
  const observers = new Set<() => void>()

  const client: WechatautoClient = {
    discover: vi.fn(async () => ({
      dbDir: 'C:\\Users\\demo\\Documents\\xwechat_files',
      accounts: ['wxid_owner_fbcf'],
      activeAccount: 'wxid_owner_fbcf',
      selfInfo: { username: 'wxid_owner', nick_name: 'Chika Komari' },
      weixinRunning: true,
      weixinPids: [4320],
      keysLoaded: 20,
      dbTotal: 20,
    })),
    status: vi.fn(async () => ({
      account: 'Chika Komari (wxid_owner)',
      accountDir: 'wxid_owner_fbcf',
      wxid: 'wxid_owner',
      nickname: 'Chika Komari',
      keysLoaded: 20,
      dbTotal: 20,
      unkeyed: [],
      weixinRunning: true,
      listening: true,
      latestMessageAt: '2026-12-30T05:44:37Z',
    })),
    listChats: vi.fn(async () => [
      {
        id: '10086@chatroom',
        name: 'Orsus Core Dev',
        kind: 'group',
        unread: 2,
        preview: 'Alice: [图片]',
        lastSender: 'wxid_alice',
        at: '2026-12-30T05:44:37Z',
      },
    ]),
    listGroups: vi.fn(async () => [
      { id: '10086@chatroom', name: 'Orsus Core Dev', owner: 'wxid_alice', memberCount: 12, kind: 'group' as const },
    ]),
    listContacts: vi.fn(async () => [
      { id: 'wxid_alice', wxid: 'wxid_alice', name: 'Alice Chen', nickname: 'Alice', remark: 'Alice Chen', origNickname: 'Alice', alias: 'alice_c', kind: 'friend' as const },
    ]),
    readGroup: vi.fn(async () => [
      { id: 'wxid_alice', name: 'Alice Chen', nickname: 'Alice', remark: 'Alice Chen', origNickname: 'Alice', owner: true },
    ]),
    listMessages: vi.fn(async (chat: string) => ({
      chat,
      items: [
        {
          id: `${chat}:message_0.db:101:1798609477000`,
          localId: 101,
          shard: 'message_0.db',
          chat,
          chatName: 'Orsus Core Dev',
          group: true,
          senderId: 'wxid_alice',
          senderName: 'Alice Chen',
          fromSelf: false,
          text: '[文件] roadmap.pdf',
          rawType: '文件/链接/卡片',
          messageType: 'file',
          occurredAt: '2026-12-30T05:44:37Z',
          sortSeq: 1798609477000,
        },
      ],
    })),
    downloadMedia: vi.fn(async () => ({
      path: 'C:\\Users\\demo\\.orsus\\wechatauto\\media\\roadmap.pdf',
      exists: true,
      bytes: 4096,
    })),
    listRecalled: vi.fn(async () => [
      {
        id: 1,
        chat: '10086@chatroom',
        revoke_time: 1798609500,
        revoker: 'Alice Chen',
        original_content: 'secret draft',
      },
    ]),
    listMoments: vi.fn(async () => [
      {
        id: 'mom-1',
        publisher: 'Alice Chen',
        username: 'wxid_alice',
        text: 'Released v2!',
        at: '2026-12-30T05:00:00Z',
        images: ['img-md5-1'],
        likes: ['Chika Komari'],
        comments: [{ author: 'Bob', text: 'Congrats!' }],
      },
    ]),
    listLabels: vi.fn<WechatautoClient['listLabels']>(async () => ({ items: [{ label_id: 1, name: '好朋友', sort_order: 0 }] })),
    sendMessage: vi.fn<WechatautoClient['sendMessage']>(async ({ chat }) => ({ chat, target: 'Orsus Core Dev', receipt: 'sent' })),
    sendMedia: vi.fn<WechatautoClient['sendMedia']>(async ({ chat, paths }) => ({
      chat, target: 'Orsus Core Dev', files: paths, receipt: 'sent',
    })),
    forwardMessage: vi.fn<WechatautoClient['forwardMessage']>(async ({ to }) => ({ to, receipt: 'forwarded' })),
    pat: vi.fn<WechatautoClient['pat']>(async ({ chat }) => ({ chat, target: 'Alice Chen', receipt: 'patted' })),
    recallLast: vi.fn<WechatautoClient['recallLast']>(async ({ chat }) => ({ chat, target: 'Orsus Core Dev', receipt: 'recalled' })),
    interactMoment: vi.fn<WechatautoClient['interactMoment']>(async ({ action }) => ({ action, receipt: 'ok' })),
    renameContact: vi.fn<WechatautoClient['renameContact']>(async ({ who, remark }) => ({ who, remark, receipt: 'updated' })),
    pollEvents: vi.fn<WechatautoClient['pollEvents']>(async ({ sinceSeq } = {}) => ({
      seq,
      events: sinceSeq === undefined ? [] : events.filter(entry => entry.seq > sinceSeq),
      directory: { digest, groupCount, friendCount },
    })),
    observe: vi.fn<WechatautoClient['observe']>((_account, onChanged) => {
      observers.add(onChanged)
      return () => { observers.delete(onChanged) }
    }),
    discoveredAccounts: vi.fn(() => ['wxid_owner_fbcf']),
    warmup: vi.fn(async () => undefined),
    dispose: vi.fn(),
  }

  return {
    client,
    pushEvent(entry: Omit<WechatautoEventEntry, 'seq'>) {
      seq += 1
      events.push({ ...entry, seq })
      for (const notify of observers) notify()
    },
    setDirectory(nextDigest: string, nextGroups: number, nextFriends: number) {
      digest = nextDigest
      groupCount = nextGroups
      friendCount = nextFriends
    },
  }
}

describe('WeChat pure wechatauto-replica integration', () => {
  it('exposes only the wechatauto auth method without legacy Hook, Official Account, or webhook paths', () => {
    const mock = createMockWechatauto()
    const wechat = createChatApps(undefined, { wechatauto: mock.client }).find(item => item.id === 'wechat')!
    expect(wechat.auth.map(m => m.id)).toEqual(['wechatauto'])
    expect(wechat.server).toEqual({ kind: 'fixed', url: 'https://local.wechat.orsus' })
    expect(wechat.events?.webhook).toBeUndefined()
    expect(wechat.auth[0]?.fields[0]?.placeholder).toBe('orsus-ready:wxid_owner_fbcf')
    expect(wechat.operations.map(op => op.id)).toEqual([
      'account.get',
      'chats.list',
      'groups.list',
      'contacts.list',
      'groups.read',
      'messages.list',
      'media.download',
      'recalled.list',
      'moments.list',
      'labels.list',
      'messages.send',
      'messages.media',
      'messages.forward',
      'messages.pat',
      'messages.recall',
      'moments.interact',
      'contacts.remark',
    ])
    expect(wechat.presentation?.results).toMatchObject({
      'chats.list': { kind: 'items', title: 'name', details: ['preview', 'id'], at: 'at' },
      'contacts.list': { kind: 'items', title: 'name', details: ['origNickname', 'alias', 'id'] },
      'groups.read': { kind: 'items', title: 'name', details: ['origNickname', 'id'] },
    })
    expect(WECHATAUTO_WORKER_PY).not.toContain('`')
    expect(WECHATAUTO_WORKER_PY).toContain('@placeholder_foldgroup')
    expect(WECHATAUTO_WORKER_PY).toContain('brandsessionholder_weixingoutong')
    expect(WECHATAUTO_WORKER_PY).toContain('local_type IN (1, 5)')
    expect(WECHATAUTO_WORKER_PY).toContain('delete_flag = 0')
    expect(WECHATAUTO_WORKER_PY).toContain('verify_flag = 0')
  })

  it('executes all 17 read, write, send, and delete operations via wechatauto', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-30T06:00:00Z'))
    try {
      const mock = createMockWechatauto()
      const wechat = createChatApps(undefined, {
        wechatauto: mock.client,
        wechatSendLimit: new WechatSendLimit(),
      }).find(item => item.id === 'wechat')!
      const ctx = appContext(wechat, { method: 'wechatauto', baseUrl: 'https://local.wechat.orsus', values: { account: '' } })

      expect(await wechat.check(ctx)).toEqual({ account: 'Chika Komari (wxid_owner)' })
      expect((await run(wechat, 'account.get', {}, ctx)).data).toMatchObject([
        { account: 'Chika Komari (wxid_owner)', keysLoaded: 20, mode: 'wechatauto' },
      ])
      expect((await run(wechat, 'chats.list', {}, ctx)).data).toMatchObject([
        { id: '10086@chatroom', name: 'Orsus Core Dev', preview: 'Alice: [图片]' },
      ])
      expect((await run(wechat, 'groups.list', { search: 'Orsus' }, ctx)).data).toMatchObject([
        { id: '10086@chatroom', memberCount: 12 },
      ])
      expect((await run(wechat, 'contacts.list', { search: 'Alice' }, ctx)).data).toMatchObject([
        { id: 'wxid_alice', name: 'Alice Chen', origNickname: 'Alice', alias: 'alice_c' },
      ])
      expect((await run(wechat, 'groups.read', { chat: 'Orsus Core Dev' }, ctx)).data).toMatchObject([
        { id: 'wxid_alice', name: 'Alice Chen', origNickname: 'Alice', owner: true },
      ])
      expect((await run(wechat, 'messages.list', { chat: '10086@chatroom' }, ctx)).data).toMatchObject([
        { localId: 101, messageType: 'file', text: '[文件] roadmap.pdf' },
      ])
      expect((await run(wechat, 'media.download', { chat: '10086@chatroom', localId: 101, kind: 'file' }, ctx)).data).toMatchObject({
        exists: true,
        bytes: 4096,
      })
      expect((await run(wechat, 'recalled.list', {}, ctx)).data).toMatchObject([
        { revoker: 'Alice Chen', original_content: 'secret draft' },
      ])
      expect((await run(wechat, 'moments.list', { limit: 5 }, ctx)).data).toMatchObject([
        { id: 'mom-1', publisher: 'Alice Chen', text: 'Released v2!' },
      ])
      expect((await run(wechat, 'labels.list', {}, ctx)).data).toMatchObject([
        { label_id: 1, name: '好朋友' },
      ])

      const sent = await run(wechat, 'messages.send', { chat: '10086@chatroom', text: '收到!', at: 'Alice Chen' }, ctx)
      expect(sent.preview).toContain('收到!')
      expect(sent.data).toMatchObject({ receipt: 'sent' })

      // Per-group 3-second cooldown enforced by WechatSendLimit.
      await expect(run(wechat, 'messages.send', { chat: '10086@chatroom', text: 'too fast' }, ctx)).rejects.toThrow()
      vi.advanceTimersByTime(4_000)
      expect((await run(wechat, 'messages.send', { chat: '10086@chatroom', text: 'after cooldown' }, ctx)).data).toMatchObject({ receipt: 'sent' })

      expect((await run(wechat, 'messages.media', { chat: 'filehelper', paths: ['C:\\tmp\\report.pdf'] }, ctx)).data).toMatchObject({ receipt: 'sent' })
      expect((await run(wechat, 'messages.forward', { to: ['filehelper'], chat: '10086@chatroom', match: 'roadmap' }, ctx)).data).toMatchObject({ receipt: 'forwarded' })
      expect((await run(wechat, 'messages.pat', { chat: 'Alice Chen' }, ctx)).data).toMatchObject({ receipt: 'patted' })
      expect((await run(wechat, 'messages.recall', { chat: '10086@chatroom' }, ctx)).data).toMatchObject({ receipt: 'recalled' })
      expect((await run(wechat, 'moments.interact', { action: 'like', publisher: 'Alice Chen' }, ctx)).data).toMatchObject({ action: 'like', receipt: 'ok' })
      await expect(run(wechat, 'moments.interact', { action: 'comment', publisher: 'Alice Chen' }, ctx)).rejects.toThrow(/Comment text is required/u)
      expect((await run(wechat, 'contacts.remark', { who: 'wxid_alice', remark: 'Alice Lead' }, ctx)).data).toMatchObject({ remark: 'Alice Lead', receipt: 'updated' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('observes push notifications and polls message.received, message.recalled, and directory.updated cleanly', async () => {
    const mock = createMockWechatauto()
    const wechat = createChatApps(undefined, { wechatauto: mock.client }).find(item => item.id === 'wechat')!
    const ctx = appContext(wechat, { method: 'wechatauto', baseUrl: 'https://local.wechat.orsus', values: {} })

    const woke = vi.fn()
    const disposeObserver = wechat.events!.observe!({ account: ctx.connection.account, method: 'wechatauto' }, woke)

    // First poll seeds cursor without replaying history.
    const seed = await wechat.events!.poll!(ctx, undefined)
    expect(seed.events).toEqual([])

    // Push incoming friend message + own echo (skipped) + recall + directory change.
    mock.pushEvent({
      kind: 'message',
      data: {
        id: '10086@chatroom:0:200:1000',
        localId: 200,
        shard: 'message_0.db',
        chat: '10086@chatroom',
        chatName: 'Orsus Core Dev',
        group: true,
        senderId: 'wxid_alice',
        senderName: 'Alice Chen',
        fromSelf: false,
        text: '[语音 5秒]',
        rawType: '语音',
        messageType: 'audio',
        occurredAt: '2026-12-30T05:50:00Z',
        sortSeq: 1000,
      },
    })
    mock.pushEvent({
      kind: 'message',
      data: {
        id: '10086@chatroom:0:201:1001',
        localId: 201,
        shard: 'message_0.db',
        chat: '10086@chatroom',
        chatName: 'Orsus Core Dev',
        group: true,
        senderId: 'wxid_owner',
        senderName: 'Chika Komari',
        fromSelf: true,
        text: 'own message',
        rawType: '文本',
        messageType: 'text',
        occurredAt: '2026-12-30T05:50:05Z',
        sortSeq: 1001,
      },
    })
    mock.pushEvent({
      kind: 'recalled',
      data: {
        id: '10086@chatroom:0:200:1002',
        localId: 200,
        shard: 'message_0.db',
        chat: '10086@chatroom',
        chatName: 'Orsus Core Dev',
        group: true,
        senderId: 'wxid_alice',
        senderName: 'Alice Chen',
        fromSelf: false,
        text: '"Alice Chen" 撤回了一条消息',
        originalText: 'original secret text',
        rawType: '系统消息',
        messageType: 'recall',
        occurredAt: '2026-12-30T05:50:10Z',
        sortSeq: 1002,
      },
    })
    mock.setDirectory('dir-v2', 2, 3)

    expect(woke).toHaveBeenCalledTimes(3)
    const polled = await wechat.events!.poll!(ctx, seed.cursor)
    expect(polled.events.map(e => e.trigger)).toEqual(['message.received', 'message.recalled', 'directory.updated'])
    expect(polled.events[0]).toMatchObject({
      subject: '10086@chatroom',
      data: { text: '[语音 5秒]', messageType: 'audio', authorName: 'Alice Chen', group: true },
    })
    expect(polled.events[1]).toMatchObject({
      subject: '10086@chatroom',
      data: { text: 'original secret text', messageType: 'recall' },
    })
    expect(polled.events[2]).toMatchObject({
      data: { groupCount: 2, friendCount: 3 },
    })

    // Next poll with no new events is empty.
    expect((await wechat.events!.poll!(ctx, polled.cursor)).events).toEqual([])
    disposeObserver?.()
  })

  it('preserves rich attachments and structured metadata in WeChat messages.list and decodes all non-text XML types', async () => {
    expect(WECHATAUTO_WORKER_PY).not.toContain('`')
    const mock = createMockWechatauto()
    mock.client.listMessages = vi.fn<WechatautoClient['listMessages']>(async chat => ({
      chat,
      items: [{
        id: 'c:0:9:9',
        localId: 9,
        shard: 'message_0.db',
        chat,
        chatName: 'Orsus Core Dev',
        group: true,
        senderId: 'wxid_alice',
        senderName: 'Alice Chen',
        fromSelf: false,
        text: '[文件] spec.pdf (2.0 MB)',
        rawType: '文件',
        messageType: 'file',
        occurredAt: '2026-12-30T06:00:00Z',
        sortSeq: 9,
        filePath: 'C:\\media\\spec.pdf',
        fileName: 'spec.pdf',
        fileSize: 2097152,
        url: 'https://example.com/spec',
        title: 'Spec Document',
        description: 'Q4 architecture spec',
        attachments: [{ kind: 'file', name: 'spec.pdf', path: 'C:\\media\\spec.pdf', bytes: 2097152, state: 'local' }],
        forwardedMessages: [{ sender: 'Bob', text: 'Reviewed', kind: 'text' }],
      }],
    }))
    const wechat = createChatApps(undefined, { wechatauto: mock.client }).find(item => item.id === 'wechat')!
    const ctx = appContext(wechat, { method: 'wechatauto', baseUrl: 'https://local.wechat.orsus', values: {} })
    const res = await run(wechat, 'messages.list', { chat: '10086@chatroom' }, ctx)
    expect(res.data).toMatchObject([{
      messageType: 'file',
      filePath: 'C:\\media\\spec.pdf',
      fileName: 'spec.pdf',
      fileSize: 2097152,
      url: 'https://example.com/spec',
      title: 'Spec Document',
      description: 'Q4 architecture spec',
      attachments: [{ kind: 'file', name: 'spec.pdf', path: 'C:\\media\\spec.pdf', bytes: 2097152, state: 'local' }],
      forwardedMessages: [{ sender: 'Bob', text: 'Reviewed', kind: 'text' }],
    }])

    // Validate Python syntax and rich XML decoding across all non-text WeChat message types.
    const pyCheck = `
import ast, json, sys
src = sys.stdin.read()
ast.parse(src)
ns = {}
marker = "class _GuiExecutor:"
head = src.split("# 1. Isolate protocol stdout", 1)[0] + "\\n" + src.split("_PROTO_LOCK = threading.Lock()", 1)[1].split(marker, 1)[0]
exec(compile(head, "<wechatauto>", "exec"), ns)
parse = ns["_parse_rich_content"]
cases = {
    "image": parse('<msg><img md5="aabbccddeeff00112233445566778899" length="45000" cdnthumbwidth="800" cdnthumbheight="600"/></msg>', '图片'),
    "sticker": parse('<msg><emoji md5="11223344" desc="开心" cdnurl="https://emoji.example/a.gif"/></msg>', '动画表情'),
    "voice": parse('<msg><voicemsg voicelength="4500" length="8192"/><voicetrans trantext="下午三点开会"/></msg>', '语音'),
    "video": parse('<msg><videomsg playlength="18" rawlength="1048576" cdnthumbwidth="720" cdnthumbheight="1280"/></msg>', '视频'),
    "card": parse('<msg username="gh_orsus" nickname="Orsus官方" certflag="24" certinfo="技术公众号"/>', '42'),
    "location": parse('<msg><location x="31.23" y="121.47" poiname="人民广场" label="上海市黄浦区"/></msg>', '位置'),
    "file": parse('<msg><appmsg><type>6</type><title>report.pdf</title><appattach><totallen>204800</totallen></appattach></appmsg></msg>', ''),
    "channel": parse('<msg><appmsg><type>51</type><title>当前微信版本不支持展示该内容，请升级至最新版本。</title><url>https://support.weixin.qq.com/cgi-bin/mmsupport-bin/readtemplate</url><finderFeed><nickname>极客公园</nickname><desc>AI Agent实测</desc></finderFeed></appmsg></msg>', ''),
    "miniapp": parse('<msg><appmsg><type>33</type><title>拼团文档</title><des>协作表格</des><sourcedisplayname>腾讯文档</sourcedisplayname><weappinfo><appid>wx123</appid></weappinfo></appmsg></msg>', ''),
    "forward": parse('<msg><appmsg><type>19</type><title>群聊的聊天记录</title><recorditem>&lt;recordinfo&gt;&lt;title&gt;群聊的聊天记录&lt;/title&gt;&lt;datalist&gt;&lt;dataitem datatype="1"&gt;&lt;sourcename&gt;张三&lt;/sourcename&gt;&lt;datadesc&gt;方案已确认&lt;/datadesc&gt;&lt;/dataitem&gt;&lt;dataitem datatype="8"&gt;&lt;sourcename&gt;李四&lt;/sourcename&gt;&lt;datatitle&gt;预算.xlsx&lt;/datatitle&gt;&lt;datasize&gt;10240&lt;/datasize&gt;&lt;/dataitem&gt;&lt;/datalist&gt;&lt;/recordinfo&gt;</recorditem></appmsg></msg>', ''),
    "quote": parse('<msg><appmsg><type>57</type><title>收到马上看</title><refermsg><type>49</type><displayname>王五</displayname><content>&lt;msg&gt;&lt;appmsg&gt;&lt;type&gt;6&lt;/type&gt;&lt;title&gt;合同.docx&lt;/title&gt;&lt;appattach&gt;&lt;totallen&gt;5120&lt;/totallen&gt;&lt;/appattach&gt;&lt;/appmsg&gt;&lt;/msg&gt;</content></refermsg></appmsg></msg>', ''),
    "announcement": parse('<msg><appmsg><type>87</type><textannouncement>明早9点发版</textannouncement></appmsg></msg>', ''),
    "transfer": parse('<msg><appmsg><type>2000</type><wcpayinfo><feedesc>￥88.00</feedesc><pay_memo>聚餐AA</pay_memo></wcpayinfo></appmsg></msg>', ''),
}
print(json.dumps(cases, ensure_ascii=False))
`
    const out = execFileSync(findPythonProgram(), ['-c', pyCheck], { input: WECHATAUTO_WORKER_PY, encoding: 'utf8' })
    const decoded = JSON.parse(out) as Record<string, [string, string, Record<string, unknown>]>
    expect(decoded['image']?.[0]).toBe('image')
    expect(decoded['image']?.[1]).toContain('800x600')
    expect(decoded['sticker']?.[0]).toBe('sticker')
    expect(decoded['sticker']?.[1]).toContain('开心')
    expect(decoded['voice']?.[0]).toBe('voice')
    expect(decoded['voice']?.[1]).toContain('下午三点开会')
    expect(decoded['video']?.[0]).toBe('video')
    expect(decoded['video']?.[1]).toContain('18秒')
    expect(decoded['card']?.[0]).toBe('card')
    expect(decoded['card']?.[1]).toContain('Orsus官方')
    expect(decoded['location']?.[0]).toBe('location')
    expect(decoded['location']?.[1]).toContain('人民广场')
    expect(decoded['file']?.[0]).toBe('file')
    expect(decoded['file']?.[1]).toContain('report.pdf')
    expect(decoded['channel']?.[0]).toBe('channel')
    expect(decoded['channel']?.[1]).toContain('极客公园')
    expect(decoded['channel']?.[1]).not.toContain('不支持')
    expect(decoded['miniapp']?.[0]).toBe('miniapp')
    expect(decoded['miniapp']?.[1]).toContain('腾讯文档')
    expect(decoded['forward']?.[0]).toBe('forward')
    expect(decoded['forward']?.[1]).toContain('方案已确认')
    expect(decoded['forward']?.[1]).toContain('预算.xlsx')
    expect(decoded['quote']?.[0]).toBe('quote')
    expect(decoded['quote']?.[1]).toContain('合同.docx')
    expect(decoded['announcement']?.[0]).toBe('announcement')
    expect(decoded['announcement']?.[1]).toContain('明早9点发版')
    expect(decoded['transfer']?.[0]).toBe('transfer')
    expect(decoded['transfer']?.[1]).toContain('￥88.00')
  })
})
