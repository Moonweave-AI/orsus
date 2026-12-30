/**
 * Verifies local QQ discovery and connection behavior:
 * 1. `candidateOrsusDataRoots` prepends `ORSUS_DATA_DIR` and `ORSUS_HOME` ahead of OS default roots.
 * 2. `createAutoLocalMessageBridge` populates Windows `Tencent Files/<uin>` accounts during `warmup()`
 *    and returns `{ accounts: [...] }` from `runtime.call('list_conversations')` instead of throwing `unreachable`.
 * 3. `checkQq` in `local-qq` mode returns a clean `QQ <uin>` summary when OneBot is not running and a
 *    local QQ account is discovered.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appContext } from './support/app-server.ts'
import { createChatApps } from '../src/apps/chat-services.ts'
import { createAutoLocalMessageBridge, type LocalMessageHost } from '../src/apps/local-message-bridge.ts'
import { candidateOrsusDataRoots } from '../src/apps/qq-silent-bridge.ts'
import { discoverLocalOneBotEndpoints } from '../src/apps/qqbot-v2.ts'

describe('QQ local discovery and connection', () => {
  it('prepends ORSUS_DATA_DIR and ORSUS_HOME ahead of platform data roots', () => {
    const roots = candidateOrsusDataRoots('C:\\Users\\demo', 'win32', {
      ORSUS_DATA_DIR: ' C:\\Custom\\Data ',
      ORSUS_HOME: ' C:\\MonnweaveAI\\orsus\\apps\\desktop\\.desktop-build\\development\\home ',
      LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local',
      APPDATA: 'C:\\Users\\demo\\AppData\\Roaming',
    })
    expect(roots[0]).toBe('C:\\Custom\\Data')
    expect(roots[1]).toBe('C:\\MonnweaveAI\\orsus\\apps\\desktop\\.desktop-build\\development\\home')
    expect(roots).toContain(join('C:\\Users\\demo\\AppData\\Local', 'Orsus'))
  })

  it('discovers Windows Tencent Files UINs during warmup and returns accounts without throwing unreachable', async () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'orsus-qq-win-'))
    try {
      mkdirSync(join(fakeHome, 'Documents', 'Tencent Files', '1211095767', 'nt_qq', 'nt_db'), { recursive: true })
      const bridge = createAutoLocalMessageBridge({
        osHome: fakeHome,
        platform: 'win32',
        execImpl: async () => ({ stdout: '' }),
        fetchImpl: async () => { throw new Error('ECONNREFUSED') },
        env: {
          USERPROFILE: fakeHome,
          LOCALAPPDATA: join(fakeHome, 'AppData', 'Local'),
          APPDATA: join(fakeHome, 'AppData', 'Roaming'),
          ORSUS_HOME: join(fakeHome, 'orsus-home'),
        },
      })
      try {
        await bridge.warmup()
        expect(bridge.discovered().qqAccounts).toContain('1211095767')
        const listed = await bridge.runtime()!.call({
          role: 'query',
          method: 'list_conversations',
          params: { limit: 10 },
        })
        expect(listed).toEqual({
          accounts: [{ accountId: '1211095767', items: [] }],
        })
      } finally {
        bridge.dispose()
      }
    } finally {
      rmSync(fakeHome, { recursive: true, force: true })
    }
  })

  it('returns QQ <uin> from checkQq in local-qq mode when a local account is discovered without OneBot', async () => {
    const host: LocalMessageHost = {
      discovered: () => ({
        wechatAccounts: [],
        qqAccounts: ['1211095767'],
        qqLiveSync: 'history-only',
      }),
      diagnoseQqLive: async () => ({
        liveSync: 'history-only',
        platform: 'win32',
        stockQqRunning: false,
      }),
    }
    const qq = createChatApps(() => host).find(item => item.id === 'qq')!
    const ctx = appContext(qq, {
      method: 'local-qq',
      baseUrl: 'https://local.qq.orsus',
      values: { localQqAccount: '' },
    })
    const result = await qq.check(ctx)
    expect(result.account).toBe('QQ 1211095767')
  })

  it('auto-discovers LLBot v8 ob11.connect[] and Lagrange Implementations[] endpoints from provider and Windows dirs', async () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'orsus-onebot-disc-'))
    try {
      const orsusHome = join(fakeHome, 'orsus-home')
      const appData = join(fakeHome, 'AppData', 'Roaming')
      const localAppData = join(fakeHome, 'AppData', 'Local')

      const llbotDir = join(orsusHome, 'messages', 'qq-provider', 'llbot', 'data')
      mkdirSync(llbotDir, { recursive: true })
      writeFileSync(join(llbotDir, 'default_config.json'), JSON.stringify({
        ob11: {
          connect: [
            { type: 'http', enable: true, host: '127.0.0.1', port: 3005, token: 'llbot-tok' },
            { type: 'http', enable: false, host: '127.0.0.1', port: 3006, token: 'disabled-tok' },
            { type: 'ws', enable: true, host: '127.0.0.1', port: 3007, token: 'ws-tok' },
          ],
        },
      }), 'utf8')

      const lagrangeDir = join(localAppData, 'Lagrange.OneBot')
      mkdirSync(lagrangeDir, { recursive: true })
      writeFileSync(join(lagrangeDir, 'appsettings.json'), JSON.stringify({
        Implementations: [
          { Type: 'Http', Host: '127.0.0.1', Port: 5711, AccessToken: 'lagrange-tok' },
          { Type: 'ForwardWebSocket', Host: '127.0.0.1', Port: 5712, AccessToken: 'ws-only' },
        ],
      }), 'utf8')

      const endpoints = await discoverLocalOneBotEndpoints(fakeHome, 'win32', {
        ORSUS_HOME: orsusHome,
        APPDATA: appData,
        LOCALAPPDATA: localAppData,
      })

      expect(endpoints).toEqual(expect.arrayContaining([
        { baseUrl: 'http://127.0.0.1:3005', token: 'llbot-tok' },
        { baseUrl: 'http://127.0.0.1:5711', token: 'lagrange-tok' },
      ]))
      expect(endpoints.some(ep => ep.baseUrl === 'http://127.0.0.1:3006')).toBe(false)
      expect(endpoints.some(ep => ep.baseUrl === 'http://127.0.0.1:3007')).toBe(false)
      expect(endpoints.some(ep => ep.baseUrl === 'http://127.0.0.1:5712')).toBe(false)
    } finally {
      rmSync(fakeHome, { recursive: true, force: true })
    }
  })

  it('reports onebot-needed on win32 when local QQ has no active OneBot bridge and zero cached conversations', async () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'orsus-qq-onebot-needed-'))
    try {
      mkdirSync(join(fakeHome, 'Documents', 'Tencent Files', '1211095767', 'nt_qq', 'nt_db'), { recursive: true })
      const bridge = createAutoLocalMessageBridge({
        osHome: fakeHome,
        platform: 'win32',
        execImpl: async () => ({ stdout: '' }),
        env: {
          USERPROFILE: fakeHome,
          LOCALAPPDATA: join(fakeHome, 'AppData', 'Local'),
          APPDATA: join(fakeHome, 'AppData', 'Roaming'),
          ORSUS_HOME: join(fakeHome, 'orsus-home'),
        },
        fetchImpl: async () => { throw new Error('ECONNREFUSED') },
      })
      try {
        await bridge.warmup()
        const diag = await bridge.diagnoseQqLive('1211095767')
        expect(diag.liveSync).toBe('onebot-needed')
      } finally {
        bridge.dispose()
      }
    } finally {
      rmSync(fakeHome, { recursive: true, force: true })
    }
  })
})
