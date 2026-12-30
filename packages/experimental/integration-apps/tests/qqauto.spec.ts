/**
 * Unit tests for Orsus's Windows NTQQ (`qqauto`) live bridge covering `QqautoSupervisor` platform/state
 * contracts, `buildQqApp` `local-qq` integration (priority over Windows Toast previews, remark-first
 * contacts/chats/group members, rich multi-type messages, `observe`, `events.poll`), `presentation.results`,
 * and Cordis plugin injection/disposal.
 */

import { execFileSync } from 'node:child_process'
import { Context } from '@moonweaveai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { createChatApps } from '../src/apps/chat-services.ts'
import { QqautoSupervisor, type QqautoClient, type QqautoEventEntry } from '../src/apps/qqauto-bridge.ts'
import { QQAUTO_WORKER_PY } from '../src/apps/qqauto-worker-source.ts'
import type { WechatautoClient } from '../src/apps/wechatauto-bridge.ts'
import { WindowsChatPreviews } from '../src/apps/windows-chat-preview.ts'
import * as IntegrationApps from '../src/index.ts'
import { findPythonProgram } from './python-program.ts'
import { appContext, run } from './support/app-server.ts'

function createMockQqauto(supported = true) {
  let seq = 0
  let digest = 'qq-dir-v1'
  let groupCount = 2
  let friendCount = 3
  const events: QqautoEventEntry[] = []
  const observers = new Set<() => void>()

  const discoverData = {
    accounts: [{
      uin: '1211095767',
      uid: 'u_owner_uid',
      nickname: 'Chika Komari',
      display: 'Chika Komari (1211095767)',
      dbDir: 'C:\\Users\\demo\\Documents\\Tencent Files\\1211095767\\nt_qq\\nt_db',
      qqRunning: true,
      keysLoaded: 17,
      liveSync: 'active',
    }],
    activeAccount: '1211095767',
    qqRunning: true,
    qqPids: [17396],
    keysLoaded: 17,
    dbTotal: 17,
  }

  const observeSpy = vi.fn<QqautoClient['observe']>((_account, onChanged) => {
    observers.add(onChanged)
    return () => { observers.delete(onChanged) }
  })
  const warmupSpy = vi.fn<QqautoClient['warmup']>(async () => undefined)

  const client: QqautoClient = {
    isSupportedPlatform: vi.fn(() => supported),
    discover: vi.fn(async () => discoverData),
    status: vi.fn(async () => ({
      account: 'Chika Komari (1211095767)',
      uin: '1211095767',
      uid: 'u_owner_uid',
      nickname: 'Chika Komari',
      display: 'Chika Komari (1211095767)',
      qqRunning: true,
      keysLoaded: 17,
      dbTotal: 17,
      listening: true,
      liveSync: 'active',
      latestMessageAt: '2026-12-30T06:30:00Z',
    })),
    listChats: vi.fn(async () => [
      {
        id: 'group:538155594',
        name: 'Orsus Engineering',
        kind: 'group',
        unread: 2,
        preview: 'Alice Lead: [文件: roadmap.pdf]',
        lastSender: 'Alice Lead',
        at: '2026-12-30T06:30:00Z',
      },
      {
        id: 'private:2010741172',
        name: 'Alice Lead',
        kind: 'friend',
        unread: 0,
        preview: 'Looks good!',
        lastSender: 'Alice Lead',
        at: '2026-12-30T06:15:00Z',
      },
    ]),
    listGroups: vi.fn(async () => [
      {
        id: 'group:538155594',
        groupId: '538155594',
        name: 'Orsus Engineering',
        groupName: 'Orsus Eng',
        remark: 'Orsus Engineering',
        memberCount: 125,
      },
      {
        id: 'group:929626995',
        groupId: '929626995',
        name: 'Release Ops',
        groupName: 'Release Ops',
        remark: '',
        memberCount: 28,
      },
    ]),
    listContacts: vi.fn(async () => [
      {
        id: 'private:2010741172',
        userId: '2010741172',
        uid: 'u_alice',
        name: 'Alice Lead',
        remark: 'Alice Lead',
        nickname: 'Alice',
        origNickname: 'Alice',
      },
      {
        id: 'private:3010741173',
        userId: '3010741173',
        uid: 'u_bob',
        name: 'Bob',
        remark: '',
        nickname: 'Bob',
        origNickname: '',
      },
    ]),
    listGroupMembers: vi.fn(async () => [
      {
        id: '1211095767',
        userId: '1211095767',
        name: 'Chika Komari',
        remark: '',
        card: 'Owner',
        nickname: 'Chika Komari',
        origNickname: '',
        role: 'owner',
      },
      {
        id: '2010741172',
        userId: '2010741172',
        name: 'Alice Lead',
        remark: 'Alice Lead',
        card: 'Tech Lead',
        nickname: 'Alice',
        origNickname: 'Alice',
        role: 'admin',
      },
    ]),
    listMessages: vi.fn(async (chat: string) => ({
      chat,
      items: [
        {
          id: '7724989004302842224',
          seq: 22683,
          chat,
          chatName: 'Orsus Engineering',
          group: true,
          senderId: '2010741172',
          author: 'Alice Lead',
          own: false,
          text: '[引用: Check specs] Uploaded [文件: roadmap.pdf]',
          messageType: 'file',
          attachments: [{ kind: 'file', name: 'roadmap.pdf', path: 'C:\\FileRecv\\roadmap.pdf', bytes: 51200, state: 'local' }],
          filePath: 'C:\\FileRecv\\roadmap.pdf',
          fileName: 'roadmap.pdf',
          fileSize: 51200,
          quotedMessageId: '7724980856549384023',
          at: '2026-12-30T06:30:00Z',
        },
        {
          id: '7724989004302842225',
          seq: 22684,
          chat,
          chatName: 'Orsus Engineering',
          group: true,
          senderId: '1211095767',
          author: 'Chika Komari',
          own: true,
          text: 'Thanks!',
          messageType: 'text',
          attachments: [],
          at: '2026-12-30T06:31:00Z',
        },
      ],
    })),
    downloadMedia: vi.fn(async () => ({
      path: 'C:\\FileRecv\\roadmap.pdf',
      exists: true,
      bytes: 51200,
      kind: 'file',
      name: 'roadmap.pdf',
      url: null,
    })),
    startListening: vi.fn(async () => ({ listening: true, seq })),
    pollEvents: vi.fn<QqautoClient['pollEvents']>(async ({ sinceSeq } = {}) => ({
      seq,
      events: sinceSeq === undefined ? [] : events.filter(entry => entry.seq > sinceSeq),
      directory: { digest, groupCount, friendCount },
    })),
    observe: observeSpy,
    discovered: vi.fn(() => discoverData),
    discoveredAccounts: vi.fn(() => ['1211095767']),
    warmup: warmupSpy,
    dispose: vi.fn(),
  }

  return {
    client,
    observeSpy,
    warmupSpy,
    pushEvent(entry: Omit<QqautoEventEntry, 'seq'>) {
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

function createNoopWechatauto(): WechatautoClient {
  return {
    discover: async () => ({
      dbDir: null,
      accounts: [],
      activeAccount: null,
      selfInfo: {},
      weixinRunning: false,
      weixinPids: [],
      keysLoaded: 0,
      dbTotal: 0,
    }),
    status: async () => ({
      account: '',
      accountDir: '',
      wxid: '',
      nickname: '',
      keysLoaded: 0,
      dbTotal: 0,
      unkeyed: [],
      weixinRunning: false,
      listening: false,
      latestMessageAt: null,
    }),
    listChats: async () => [],
    listGroups: async () => [],
    listContacts: async () => [],
    readGroup: async () => [],
    listMessages: async chat => ({ chat, items: [] }),
    downloadMedia: async () => ({ path: null, exists: false, bytes: 0 }),
    listRecalled: async () => [],
    listMoments: async () => [],
    listLabels: async () => ({ items: [] }),
    sendMessage: async ({ chat }) => ({ chat, target: chat, receipt: 'sent' }),
    sendMedia: async ({ chat, paths }) => ({ chat, target: chat, files: paths, receipt: 'sent' }),
    forwardMessage: async ({ to }) => ({ to, receipt: 'ok' }),
    pat: async ({ chat }) => ({ chat, target: chat, receipt: 'ok' }),
    recallLast: async ({ chat }) => ({ chat, target: chat, receipt: 'ok' }),
    interactMoment: async ({ action }) => ({ action, receipt: 'ok' }),
    renameContact: async ({ who, remark }) => ({ who, remark, receipt: 'ok' }),
    pollEvents: async () => ({ seq: 0, events: [], directory: { digest: '', groupCount: 0, friendCount: 0 } }),
    observe: () => () => undefined,
    discoveredAccounts: () => [],
    warmup: async () => undefined,
    dispose: () => undefined,
  }
}

describe('Windows NTQQ (qqauto) live bridge integration', () => {
  it('configures localQqAuth with orsus-ready liveSync=active, omits desktopPreview, and sets remark-first presentation', () => {
    const mock = createMockQqauto(true)
    const previews = new WindowsChatPreviews(async () => [])
    try {
      const qq = createChatApps(() => ({ windowsPreviews: previews }), { qqauto: mock.client })
        .find(item => item.id === 'qq')!
      const localAuth = qq.auth.find(m => m.id === 'local-qq')!
      expect(localAuth.fields.map(f => f.key)).toEqual(['localQqAccount'])
      expect(localAuth.fields[0]?.placeholder).toBe('orsus-ready:1211095767|liveSync=active')
      expect(localAuth.watchOnConnect?.({})).toBe(true)

      expect(qq.presentation?.results).toMatchObject({
        'chats.list': { kind: 'items', title: 'name', details: ['preview', 'id'], at: 'at' },
        'groups.list': { kind: 'items', title: 'name', details: ['groupId', 'memberCount'] },
        'contacts.list': { kind: 'items', title: 'name', details: ['origNickname', 'userId'] },
        'groups.members': { kind: 'items', title: 'name', details: ['origNickname', 'card', 'id', 'role'] },
      })
    } finally {
      previews.dispose()
    }
  })

  it('prefers qqauto before Windows desktop previews and serves chats, groups, contacts, group members, and messages', async () => {
    const mock = createMockQqauto(true)
    const previewRead = vi.fn(async () => [])
    const previews = new WindowsChatPreviews(previewRead, async () => new Map([['1211095767', 'local']]))
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'))
    try {
      const qq = createChatApps(() => ({ windowsPreviews: previews }), { qqauto: mock.client })
        .find(item => item.id === 'qq')!
      const ctx = appContext(qq, {
        method: 'local-qq',
        baseUrl: 'https://local.qq.orsus',
        values: { localQqAccount: '', desktopPreview: 'enabled' },
      })

      expect(await qq.check(ctx)).toEqual({ account: 'Chika Komari (1211095767)' })
      expect(previewRead).not.toHaveBeenCalled()

      expect((await run(qq, 'account.get', {}, ctx)).data).toMatchObject([
        { account: 'Chika Komari (1211095767)', uin: '1211095767', keysLoaded: 17, liveSync: 'active', mode: 'local-qq' },
      ])
      expect((await run(qq, 'chats.list', {}, ctx)).data).toMatchObject([
        {
          id: 'group:538155594',
          name: 'Orsus Engineering',
          preview: 'Alice Lead: [文件: roadmap.pdf]',
          lastSender: 'Alice Lead',
          at: '2026-12-30T06:30:00Z',
        },
        { id: 'private:2010741172', name: 'Alice Lead', kind: 'friend' },
      ])
      expect((await run(qq, 'groups.list', {}, ctx)).data).toEqual([
        { id: 'group:538155594', groupId: '538155594', name: 'Orsus Engineering', memberCount: 125 },
        { id: 'group:929626995', groupId: '929626995', name: 'Release Ops', memberCount: 28 },
      ])
      expect((await run(qq, 'contacts.list', {}, ctx)).data).toEqual([
        {
          id: 'private:2010741172',
          userId: '2010741172',
          name: 'Alice Lead',
          remark: 'Alice Lead',
          nickname: 'Alice',
          origNickname: 'Alice',
        },
        {
          id: 'private:3010741173',
          userId: '3010741173',
          name: 'Bob',
          remark: '',
          nickname: 'Bob',
          origNickname: '',
        },
      ])
      expect((await run(qq, 'groups.members', { chat: 'group:538155594' }, ctx)).data).toEqual([
        {
          id: '1211095767',
          userId: '1211095767',
          name: 'Chika Komari',
          remark: '',
          card: 'Owner',
          nickname: 'Chika Komari',
          origNickname: '',
          role: 'owner',
        },
        {
          id: '2010741172',
          userId: '2010741172',
          name: 'Alice Lead',
          remark: 'Alice Lead',
          card: 'Tech Lead',
          nickname: 'Alice',
          origNickname: 'Alice',
          role: 'admin',
        },
      ])
      expect((await run(qq, 'messages.list', { chat: 'group:538155594' }, ctx)).data).toMatchObject([
        {
          id: '7724989004302842224',
          author: 'Alice Lead',
          own: false,
          messageType: 'file',
          quotedMessageId: '7724980856549384023',
          attachments: [{ kind: 'file', name: 'roadmap.pdf', path: 'C:\\FileRecv\\roadmap.pdf', bytes: 51200, state: 'local' }],
          filePath: 'C:\\FileRecv\\roadmap.pdf',
          fileName: 'roadmap.pdf',
          fileSize: 51200,
        },
        {
          id: '7724989004302842225',
          author: 'Chika Komari',
          own: true,
          messageType: 'text',
        },
      ])
    } finally {
      fetchSpy.mockRestore()
      previews.dispose()
    }
  })

  it('observes push notifications and polls new qqauto messages and directory updates without replaying history', async () => {
    const mock = createMockQqauto(true)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'))
    try {
      const qq = createChatApps(undefined, { qqauto: mock.client }).find(item => item.id === 'qq')!
      const ctx = appContext(qq, {
        method: 'local-qq',
        baseUrl: 'https://local.qq.orsus',
        values: { localQqAccount: '' },
      })

      const woke = vi.fn()
      const disposeObserver = qq.events!.observe!({ account: 'Chika Komari (1211095767)', method: 'local-qq' }, woke)
      expect(mock.observeSpy).toHaveBeenCalledWith('1211095767', woke)

      const seed = await qq.events!.poll!(ctx, undefined)
      expect(seed.events).toEqual([])

      mock.pushEvent({
        kind: 'message',
        data: {
          id: '9001',
          seq: 100,
          chat: 'group:538155594',
          chatName: 'Orsus Engineering',
          group: true,
          senderId: '2010741172',
          author: 'Alice Lead',
          own: false,
          text: '[图片] build-graph.png',
          messageType: 'image',
          attachments: [{ kind: 'image', name: 'build-graph.png', state: 'reference' }],
          at: '2026-12-30T06:35:00Z',
        },
      })
      mock.pushEvent({
        kind: 'message',
        data: {
          id: '9002',
          seq: 101,
          chat: 'group:538155594',
          chatName: 'Orsus Engineering',
          group: true,
          senderId: '1211095767',
          author: 'Chika Komari',
          own: true,
          text: 'own reply echo',
          messageType: 'text',
          attachments: [],
          at: '2026-12-30T06:35:10Z',
        },
      })
      mock.setDirectory('qq-dir-v2', 3, 4)

      expect(woke).toHaveBeenCalledTimes(2)
      const polled = await qq.events!.poll!(ctx, seed.cursor)
      expect(polled.events.map(e => e.trigger)).toEqual(['message.received', 'directory.updated'])
      expect(polled.events[0]).toMatchObject({
        subject: 'group:538155594',
        data: {
          chat: 'group:538155594',
          chatName: 'Orsus Engineering',
          authorName: 'Alice Lead',
          text: '[图片] build-graph.png',
          messageType: 'image',
          group: true,
        },
      })
      expect(polled.events[1]).toMatchObject({
        data: { digest: 'qq-dir-v2', groupCount: 3, friendCount: 4 },
      })
      expect((await qq.events!.poll!(ctx, polled.cursor)).events).toEqual([])
      disposeObserver?.()
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('guards non-Windows platforms cleanly in QqautoSupervisor and keeps embedded Python source backtick-free', async () => {
    expect(QQAUTO_WORKER_PY).not.toContain('`')
    const ops = [
      'discover',
      'status',
      'contacts.list',
      'groups.list',
      'groups.members',
      'chats.list',
      'messages.list',
      'media.download',
      'listen.start',
      'events.poll',
    ]
    for (const op of ops) {
      expect(QQAUTO_WORKER_PY).toContain(`method == "${op}"`)
    }

    // Verify media.download operation and Python rich protobuf/Ark/MultiMsg decoders.
    const mock = createMockQqauto(true)
    const qq = createChatApps(undefined, { qqauto: mock.client }).find(item => item.id === 'qq')!
    const ctx = appContext(qq, { method: 'local-qq', baseUrl: 'https://local.qq.orsus', values: { localQqAccount: '' } })
    const dl = await run(qq, 'media.download', { chat: 'group:538155594', messageId: '7724989004302842224' }, ctx)
    expect(dl.data).toMatchObject({ path: 'C:\\FileRecv\\roadmap.pdf', exists: true, bytes: 51200, kind: 'file' })

    const pyCheck = `
import ast, base64, json, sys
src = sys.stdin.read()
ast.parse(src)
ns = {}
head = src.split("# 1. Isolate protocol stdout", 1)[0] + "\\n" + src.split("_PROTO_LOCK = threading.Lock()", 1)[1].split("class _QqAccountRuntime:", 1)[0]
exec(compile(head, "<qqauto>", "exec"), ns)

def enc_varint(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)

def enc_f(fn, wt, val):
    tag = enc_varint((fn << 3) | wt)
    if wt == 0:
        return tag + enc_varint(val)
    raw = val.encode("utf-8") if isinstance(val, str) else val
    return tag + enc_varint(len(raw)) + raw

def wrap(el_bytes):
    return enc_f(40800, 2, el_bytes)

decode = ns["decode_msg_elements_rich"]
b_img = wrap(enc_f(45002, 0, 2) + enc_f(45402, 2, "demo.png") + enc_f(45405, 0, 12345) + enc_f(45411, 0, 640) + enc_f(45412, 0, 480) + enc_f(45816, 2, "gchat.qpic.cn") + enc_f(45804, 2, "/gchatpic_new/1/img"))
b_file = wrap(enc_f(45002, 0, 3) + enc_f(45402, 2, "design.pptx") + enc_f(45403, 2, "::NTOSFull::C:/Users/demo/design.pptx") + enc_f(45405, 0, 204800))
b_video = wrap(enc_f(45002, 0, 5) + enc_f(45402, 2, "clip.mp4") + enc_f(45405, 0, 1048576) + enc_f(45410, 0, 21) + enc_f(45411, 0, 1280) + enc_f(45412, 0, 720))
b_face = wrap(enc_f(45002, 0, 6) + enc_f(47601, 0, 182))
b_mface = wrap(enc_f(45002, 0, 11) + enc_f(80900, 2, "[观察]"))
b_recall = wrap(enc_f(45002, 0, 8) + enc_f(45003, 0, 1) + enc_f(47707, 2, "u_alice"))
b_nudge = wrap(enc_f(45002, 0, 8) + enc_f(48271, 2, json.dumps({"items": [{"type": "qq", "uid": "u_alice"}, {"type": "nor", "txt": "拍了拍"}, {"type": "qq", "uid": "u_bob"}]})))
mann = {"app": "com.tencent.mannounce", "meta": {"mannounce": {"encode": 1, "title": base64.b64encode("群公告".encode()).decode(), "text": base64.b64encode("请修改群昵称为学号".encode()).decode()}}}
b_mann = wrap(enc_f(45002, 0, 10) + enc_f(47901, 2, json.dumps(mann)))
mini = {"app": "com.tencent.miniapp_01", "meta": {"detail_1": {"title": "哔哩哔哩", "desc": "Orsus 发布会回放", "qqdocurl": "https://b23.tv/demo"}}}
b_mini = wrap(enc_f(45002, 0, 10) + enc_f(47901, 2, json.dumps(mini)))
fwd_xml = '<msg serviceID="35" brief="[聊天记录]"><item><title>群聊的聊天记录</title><title>Alice: 图纸发群里了</title><title>Bob: 收到</title><summary>查看2条转发消息</summary></item></msg>'
b_fwd = wrap(enc_f(45002, 0, 16) + enc_f(48602, 2, fwd_xml))
names = {"u_alice": "Alice", "u_bob": "Bob"}
res = {
    "img": decode(b_img, names),
    "file": decode(b_file, names),
    "video": decode(b_video, names),
    "face": decode(b_face, names),
    "mface": decode(b_mface, names),
    "recall": decode(b_recall, names),
    "nudge": decode(b_nudge, names),
    "mann": decode(b_mann, names),
    "mini": decode(b_mini, names),
    "fwd": decode(b_fwd, names),
}
print(json.dumps(res, ensure_ascii=False))
`
    const out = execFileSync(findPythonProgram(), ['-c', pyCheck], { input: QQAUTO_WORKER_PY, encoding: 'utf8' })
    const dec = JSON.parse(out) as Record<string, [string, string, Record<string, unknown>[], string | null, Record<string, unknown>]>
    expect(dec['img']?.[1]).toBe('image')
    expect(dec['img']?.[2]?.[0]?.['url']).toBe('https://gchat.qpic.cn/gchatpic_new/1/img')
    expect(dec['file']?.[1]).toBe('file')
    expect(dec['file']?.[0]).toContain('design.pptx')
    expect(dec['file']?.[2]?.[0]?.['path']).not.toContain('::NTOSFull::')
    expect(dec['video']?.[1]).toBe('video')
    expect(dec['video']?.[0]).toContain('21秒')
    expect(dec['face']?.[0]).toContain('笑哭')
    expect(dec['mface']?.[0]).toContain('观察')
    expect(dec['recall']?.[1]).toBe('recall')
    expect(dec['recall']?.[0]).toContain('Alice 撤回了一条消息')
    expect(dec['nudge']?.[1]).toBe('pat')
    expect(dec['nudge']?.[0]).toContain('Alice拍了拍Bob')
    expect(dec['mann']?.[1]).toBe('announcement')
    expect(dec['mann']?.[0]).toContain('请修改群昵称为学号')
    expect(dec['mini']?.[1]).toBe('miniapp')
    expect(dec['mini']?.[4]?.['url']).toBe('https://b23.tv/demo')
    expect(dec['fwd']?.[1]).toBe('forward')
    expect(dec['fwd']?.[0]).toContain('图纸发群里了')

    const linuxSup = new QqautoSupervisor({ platform: 'linux', env: { ORSUS_HOME: '/tmp/orsus-test' } })
    expect(linuxSup.isSupportedPlatform()).toBe(false)
    await expect(linuxSup.status()).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    linuxSup.dispose()

    const winSup = new QqautoSupervisor({ platform: 'win32', env: { ORSUS_HOME: 'C:\\demo-orsus' } })
    expect(winSup.isSupportedPlatform()).toBe(true)
    winSup.dispose()
  })

  it('wires injected qqautoClient through IntegrationApps plugin apply() and triggers warmup', async () => {
    const mock = createMockQqauto(true)
    const ctx = new Context()
    const registered: string[] = []
    ctx.provide('integrations' as never, {
      registerApp: (app: { id: string }) => {
        registered.push(app.id)
        return () => undefined
      },
    } as never)
    ctx.provide('wechatautoClient' as never, createNoopWechatauto() as never)
    ctx.provide('qqautoClient' as never, mock.client as never)
    try {
      await ctx.plugin(IntegrationApps)
      expect(registered).toContain('qq')
      expect(mock.warmupSpy).toHaveBeenCalledTimes(1)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
