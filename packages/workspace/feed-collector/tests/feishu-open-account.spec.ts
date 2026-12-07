import { Context } from '@moonweaveai/cordis'
import { credentialKey } from '@moonweaveai/cantilune-credentials'
import type { registerApp } from '@larksuiteoapi/node-sdk'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { FeishuOpenAccount } from '../src/feishu-open-account.ts'
import { feishuWorkspaceSelection } from '../src/feishu-selection.ts'
import { feishuWorkspaceScope, readFeishuWorkspace } from '../src/feishu-workspace-feed.ts'

const key = credentialKey('feed-collector', 'feishu-workspace')
const base = 'https://tenant.feishu.cn/base/BaseData001?table=tblScope123&view=vewVisible1'
const doc = 'https://tenant.feishu.cn/docx/DocumentToken1|history/ou_selectededitor'
const record = 'https://tenant.feishu.cn/base/BaseData001?table=tblScope123|history/recVisible01'
const scope = 'docx:document:readonly base:record:read base:history:read offline_access'
const registrationUrl = 'https://open.feishu.cn/page/launcher?user_code=approved-fixture'
const consentUrl = 'https://accounts.feishu.cn/oauth/v1/device/verify?user_code=FEED-TEST'

it('registers a minimal app then verifies user consent, reads exact resources, rotates and revokes locally', async () => {
  let now = Date.UTC(2026, 10, 6, 10)
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  const ctx = new Context()
  const lifetime = new AbortController()
  let approve: ((result: Awaited<ReturnType<typeof registerApp>>) => void) | undefined
  let devicePolls = 0
  let refreshes = 0
  let revocations = 0
  let rejection: 'scope' | 'early-expiry' | undefined
  const register: typeof registerApp = vi.fn<typeof registerApp>(async (options) => {
    expect(options.createOnly).toBe(true)
    expect(options.addons).toEqual({ preset: false, scopes: { user: scope.split(' ') } })
    options.onQRCodeReady({ url: registrationUrl, expireIn: 600 })
    return new Promise<Awaited<ReturnType<typeof registerApp>>>((resolve) => { approve = resolve })
  })
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL((typeof input === 'string' ? input : input instanceof URL ? input.href : input.url))
    const headers = new Headers(init?.headers)
    expect(init?.redirect).toBe('error')
    if (url.origin === 'https://accounts.feishu.cn') {
      const form = Object.fromEntries(init?.body as URLSearchParams)
      switch (url.pathname) {
        case '/oauth/v1/device_authorization':
          expect(headers.get('authorization')).toBe('Basic ' + Buffer.from('cli_registered123:private-app-secret').toString('base64'))
          expect(form).toEqual({ client_id: 'cli_registered123', scope })
          return Response.json({ device_code: 'private-device-code', user_code: 'FEED-TEST', verification_uri_complete: consentUrl,
            expires_in: 180, interval: 1 })
        case '/oauth/v3/token':
          expect(form.client_id).toBe('cli_registered123')
          expect(form.client_secret).toBe('private-app-secret')
          if (form.grant_type === 'refresh_token') {
            expect(form.refresh_token).toBe('private-refresh')
            refreshes++
            return Response.json({ access_token: 'private-access-two', token_type: 'Bearer', expires_in: 7200,
              refresh_token: 'private-refresh-two', refresh_token_expires_in: 86400 })
          }
          expect(form.grant_type).toBe('urn:ietf:params:oauth:grant-type:device_code')
          expect(form.device_code).toBe('private-device-code')
          if (++devicePolls === 1) return Response.json({ error: 'slow_down' }, { status: 400 })
          return Response.json({ access_token: 'private-access', token_type: 'Bearer', scope,
            expires_in: 120, refresh_token: 'private-refresh', refresh_token_expires_in: 86400 })
        case '/oauth/v1/revoke':
          revocations++
          expect(form.token).toBe('private-refresh-two')
          expect(form.token_type_hint).toBe('refresh_token')
          return new Response(null, { status: 204 })
        default: throw new Error('Unexpected Feishu Accounts route')
      }
    }
    expect(url.origin).toBe('https://open.feishu.cn')
    if (url.pathname !== '/open-apis/authen/v1/user_info' && headers.get('authorization') === 'Bearer private-access') {
      if (rejection === 'scope') return Response.json({ code: 99991676 })
      if (rejection === 'early-expiry') return Response.json({ code: 99991677 })
    }
    expect(headers.get('authorization')).toBe('Bearer ' + (refreshes ? 'private-access-two' : 'private-access'))
    expect(init?.method).toBe('GET')
    if (url.pathname === '/open-apis/authen/v1/user_info') return Response.json({ code: 0, data: {
      open_id: 'ou_selectedactor', name: 'Workspace owner',
    } })
    if (url.pathname === '/open-apis/base/v3/bases/BaseData001/tables/tblScope123/records') {
      expect(Object.fromEntries(url.searchParams)).toEqual({ limit: '20', offset: '0', view_id: 'vewVisible1' })
      return Response.json({ code: 0, data: {
        fields: ['Title', 'Media'], field_id_list: ['fldTitle', 'fldMedia'], field_type_list: ['text', 'attachment'],
        record_id_list: ['recVisible01'], data: [['Authorized row', [{ file_token: 'unnecessary-download-credential' }]]],
      } })
    }
    if (url.pathname === '/open-apis/docs_ai/v1/documents/DocumentToken1/histories') {
      expect(url.searchParams.get('page_size')).toBe('20')
      return Response.json({ code: 0, data: { has_more: false, entries: [
        { history_version_id: '17', revision_id: 42, edit_time: '2026-11-06T10:01:00Z', editor_ids: ['ou_othereditor1'], name: 'Other revision' },
        { history_version_id: '18', revision_id: 43, edit_time: '2026-11-06T10:02:00Z', editor_ids: ['ou_selectededitor'], name: 'Selected revision' },
      ] } })
    }
    expect(url.pathname).toBe('/open-apis/base/v3/bases/BaseData001/record_history')
    expect(url.searchParams.get('record_id')).toBe('recVisible01')
    expect(url.searchParams.get('table_id')).toBe('tblScope123')
    return Response.json({ code: 0, data: { items: [{ version: 42, activity_type: 'update', create_time: 1793959200,
      operator: 'An editor', field_changes: [
        { field_name: 'Title', field_type: 'text', before: 'Draft', after: 'Published' },
        { field_name: 'Media', field_type: 'attachment', before: null, after: [{ file_token: 'private-history-attachment' }] },
      ],
    }] } })
  })
  try {
    await ctx.plugin(MemoryCredentials)
    const host = new FeishuOpenAccount(ctx.credentials, lifetime.signal, 300_000, 1_000, fetcher, register)
    const table = feishuWorkspaceSelection('F2', base)!
    const revisions = feishuWorkspaceSelection('F5', doc)!
    const changes = feishuWorkspaceSelection('F5', record)!
    const followedDoc = feishuWorkspaceSelection('F2', doc.split('/ou_')[0])!
    const followedRecord = feishuWorkspaceSelection('F2', record)!
    expect(feishuWorkspaceSelection('F2', base.replace('tenant.feishu.cn', 'tenant.feishu.cn.example'))).toBeUndefined()
    expect(feishuWorkspaceSelection('F2', base + '&table=tblOther')).toBeUndefined()
    expect(feishuWorkspaceSelection('F2', doc)).toBeUndefined()
    expect(feishuWorkspaceSelection('F2', record + '\n')).toBeUndefined()
    expect(await host.accountKey(table)).toBeNull()
    const first = await host.begin(false)
    expect(first).toMatchObject({ ok: true, value: { url: registrationUrl, mode: 'workspace', stage: 'registration' } })
    if (!first.ok || !approve) throw new Error('App registration did not start')
    const state = first.value.state
    expect(await host.finish('feishu.local-' + 'Q'.repeat(43))).toEqual({ ok: false, code: 'expired' })
    expect(await host.finish(state)).toEqual({ ok: false, code: 'pending' })
    expect(fetcher).not.toHaveBeenCalled()
    approve({ client_id: 'cli_registered123', client_secret: 'private-app-secret', user_info: { tenant_brand: 'feishu' } })
    await vi.waitFor(async () => { expect(await ctx.credentials.readRecord(key)).toBeDefined() })
    const next = await host.finish(state)
    expect(next).toMatchObject({ ok: false, code: 'pending', authorization: { url: consentUrl, stage: 'consent', state } })
    expect(JSON.stringify(next)).not.toMatch(/private-device-code|private-app-secret/)
    expect(await host.finish(state)).toEqual({ ok: false, code: 'pending' })
    expect(devicePolls).toBe(0)
    now += 1_000
    expect(await host.finish(state)).toEqual({ ok: false, code: 'pending' })
    now += 5_000
    expect(await host.finish(state)).toEqual({ ok: false, code: 'pending' })
    expect(devicePolls).toBe(1)
    now += 1_000
    const done = await host.finish(state)
    expect(done).toMatchObject({ ok: true, value: { account: 'Workspace owner', mode: 'workspace',
      workspaceAccess: ['records', 'record-history', 'document-history'] } })
    expect(JSON.stringify(done)).not.toMatch(/private-(access|refresh|device|app)/)
    const generation = await host.accountKey(table)
    expect(generation).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(await host.read(table, undefined, 'X'.repeat(43))).toBeNull()
    const rows = await host.read(table, undefined, generation ?? undefined)
    expect(rows).toMatchObject([{ content: { text: 'Record recVisible01\nTitle: Authorized row', truncated: true } }])
    expect(JSON.stringify(rows)).not.toContain('unnecessary-download-credential')
    expect(await host.read(revisions)).toMatchObject([{ title: 'Selected revision', publishedAt: '2026-11-06T10:02:00Z' }])
    expect(await host.read(followedDoc, undefined, generation ?? undefined)).toMatchObject([
      { title: 'Selected revision', publishedAt: '2026-11-06T10:02:00Z' },
      { title: 'Other revision', publishedAt: '2026-11-06T10:01:00Z' },
    ])
    const history = await host.read(changes)
    expect(history).toMatchObject([{ title: 'Record recVisible01 · update', content: {
      text: 'Version 42\nOperator: An editor\nFields: Title: Draft → Published, Media',
      truncated: true,
    } }])
    expect(JSON.stringify(history)).not.toContain('private-history-attachment')
    expect(await host.read(followedRecord, undefined, generation ?? undefined)).toEqual(history)
    rejection = 'scope'
    await expect(host.read(table)).rejects.toMatchObject({ code: 'denied' })
    expect(refreshes).toBe(0)
    expect(await host.accountKey(table)).toBe(generation)
    rejection = 'early-expiry'
    await Promise.all([host.read(table), host.read(revisions)])
    expect(refreshes).toBe(1)
    expect(await host.accountKey(table)).toBe(generation)
    expect(await host.disconnect()).toBe(true)
    expect(revocations).toBe(1)
    expect(await host.read(table)).toBeNull()
    const restarted = new FeishuOpenAccount(ctx.credentials, lifetime.signal, 300_000, 1_000, fetcher, register)
    expect(await restarted.connection()).toBeUndefined()
    expect(await restarted.begin(false)).toMatchObject({ ok: true, value: { stage: 'consent' } })
    expect(register).toHaveBeenCalledTimes(1)
  } finally {
    lifetime.abort()
    clock.mockRestore()
    await ctx.fiber.dispose()
  }
})

it('matches selected Base editors and creators by exact Open ID in the authorized view', async () => {
  const selection = feishuWorkspaceSelection('F5', base + '|author/ou_selectededitor')
  expect(selection).toMatchObject({ kind: 'records', view: 'vewVisible1', author: 'ou_selectededitor' })
  expect(feishuWorkspaceSelection('F2', base + '|author/ou_selectededitor')).toBeUndefined()
  expect(feishuWorkspaceSelection('F5', base + '|author/editor@example.test')).toBeUndefined()
  if (!selection) throw new Error('Selected Base author did not resolve')
  expect(feishuWorkspaceScope(selection)).toBe('base:record:read')
  const read = vi.fn(async () => ({
    fields: ['Title', 'Editor', 'Creator', 'Last changed', 'Created'],
    field_type_list: ['text', 'updated_by', 'created_by', 'updated_at', 'created_at'],
    field_id_list: ['fldTitle', 'fldEditor', 'fldCreator', 'fldEditedAt', 'fldCreatedAt'],
    record_id_list: ['recOther1', 'recEdited1', 'recCreated1'],
    data: [
      ['Other', [{ id: 'ou_othereditor1', name: 'Same name' }], null, null, null],
      ['Edited record', [{ id: 'ou_selectededitor', name: 'Same name' }], null, '2026-11-06T10:02:00+08:00', null],
      ['Created record', null, [{ id: 'ou_selectededitor' }], null, '2026-11-06T10:01:00+08:00'],
    ],
  }))
  const items = await readFeishuWorkspace(selection, read)
  expect(read).toHaveBeenCalledWith('/open-apis/base/v3/bases/BaseData001/tables/tblScope123/records', {
    offset: '0', limit: '20', view_id: 'vewVisible1',
  })
  expect(items.map(row => [row.title, row.publishedAt])).toEqual([
    ['Title: Edited record', '2026-11-06T10:02:00+08:00'], ['Title: Created record', '2026-11-06T10:01:00+08:00'],
  ])
  expect(items[0]?.content?.text).toContain('Edited by ou_selectededitor\nCurrent values')
  expect(items[1]?.content?.text).toContain('Created by ou_selectededitor\nCurrent values')
  await expect(readFeishuWorkspace(selection, async () => ({
    fields: ['Title'], field_id_list: ['fldTitle'], field_type_list: ['text'], record_id_list: [], data: [],
  }))).rejects.toMatchObject({ code: 'unavailable' })
})

it('reads explicit Base offsets and finds exact-author rows across matching view pages', async () => {
  const roster = { fields: ['Title', 'Creator'], field_type_list: ['text', 'created_by'], field_id_list: ['fldTitle', 'fldCreator'] }
  const get = vi.fn<Parameters<typeof readFeishuWorkspace>[1]>()
    .mockResolvedValueOnce({ ...roster, rev: 7, has_more: true, record_id_list: ['recFirst'], data: [['Other', [{ id: 'ou_otherperson' }]]] })
    .mockResolvedValueOnce({ ...roster, rev: 7, record_id_list: ['recSecond'], data: [['Match', [{ id: 'ou_selectededitor' }]]] })
  const author = feishuWorkspaceSelection('F5', base + '|author/ou_selectededitor/offset/40')
  if (!author) throw new Error('Missing author selection')
  await expect(readFeishuWorkspace(author, get)).resolves.toMatchObject([{ title: 'Title: Match' }])
  expect(get.mock.calls.map(([, query]) => query)).toEqual([
    { limit: '20', offset: '40', view_id: 'vewVisible1' }, { limit: '20', offset: '41', view_id: 'vewVisible1' },
  ])
  const selected = feishuWorkspaceSelection('F2', base + '|offset/40')
  if (!selected) throw new Error('Missing Base offset selection')
  get.mockReset().mockResolvedValue({ ...roster, rev: 7, has_more: true, record_id_list: ['recFirst'], data: [['Other', null]] })
  await expect(readFeishuWorkspace(selected, get)).resolves.toMatchObject([{ title: 'Title: Other' }])
  expect(get).toHaveBeenCalledOnce()
  await expect(readFeishuWorkspace(author, get)).rejects.toMatchObject({ code: 'protocol' })
})

it('uses native exact Base actor predicates across filtered pages and rejects a changed revision', async () => {
  const [withoutView] = base.split('&view=')
  if (withoutView === undefined) throw new Error('Missing Base URL')
  const selection = feishuWorkspaceSelection('F5', withoutView + '|author/ou_selectededitor')
  if (!selection) throw new Error('Missing Base actor selection')
  const roster = { fields: ['Title', 'Editor', 'Creator'], field_type_list: ['text', 'updated_by', 'created_by'],
    field_id_list: ['fldTitle', 'fldEditor', 'fldCreator'], rev: 7 }
  const first = { ...roster, has_more: true, record_id_list: ['recOther'], data: [['Unrelated', [{ id: 'ou_otherperson' }], null]] }
  const match = { ...roster, has_more: false, record_id_list: ['recMatch'], data: [['Matched', null, [{ id: 'ou_selectededitor' }]]] }
  const get = vi.fn<Parameters<typeof readFeishuWorkspace>[1]>()
    .mockResolvedValueOnce(first).mockResolvedValueOnce(first).mockResolvedValueOnce(match)
  await expect(readFeishuWorkspace(selection, get)).resolves.toMatchObject([{ title: 'Title: Matched' }])
  const filter = JSON.stringify({ logic: 'or', conditions: [
    ['Editor', 'intersects', [{ id: 'ou_selectededitor' }]], ['Creator', 'intersects', [{ id: 'ou_selectededitor' }]],
  ] })
  expect(get.mock.calls.map(([, query]) => query)).toEqual([
    { offset: '0', limit: '20' },
    { offset: '0', limit: '20', filter },
    { offset: '1', limit: '20', filter },
  ])
  const view = feishuWorkspaceSelection('F5', base + '|author/ou_selectededitor')
  if (!view) throw new Error('Missing Base actor view')
  get.mockReset().mockResolvedValueOnce(first).mockResolvedValueOnce(match)
  await expect(readFeishuWorkspace(view, get)).resolves.toMatchObject([{ title: 'Title: Matched' }])
  expect(get.mock.calls.map(([, query]) => query)).toEqual([
    { offset: '0', limit: '20', view_id: 'vewVisible1' }, { offset: '1', limit: '20', view_id: 'vewVisible1' },
  ])
  get.mockReset().mockResolvedValueOnce(first).mockResolvedValueOnce({ ...match, rev: 8 })
  await expect(readFeishuWorkspace(selection, get)).rejects.toMatchObject({ code: 'protocol' })
})

it('reads Feishu record history through the native decreasing version cursor', async () => {
  const selection = feishuWorkspaceSelection('F5', base + '|history/recVisible01/before/30')
  if (!selection) throw new Error('Missing record history selection')
  const entry = { activity_type: 'update', create_time: 1_790_000_000, operator: 'Account' }
  const get = vi.fn<Parameters<typeof readFeishuWorkspace>[1]>()
    .mockResolvedValueOnce({ items: [{ ...entry, version: 30 }], has_more: true, next_max_version: 29 })
    .mockResolvedValueOnce({ items: [{ ...entry, version: 29 }], has_more: false })
  await expect(readFeishuWorkspace(selection, get)).resolves.toMatchObject([
    { id: 'feishu-base-history:BaseData001:tblScope123:recVisible01:30' },
    { id: 'feishu-base-history:BaseData001:tblScope123:recVisible01:29' },
  ])
  expect(get.mock.calls.map(([, query]) => query)).toEqual([
    { table_id: 'tblScope123', record_id: 'recVisible01', page_size: '20', max_version: '30' },
    { table_id: 'tblScope123', record_id: 'recVisible01', page_size: '20', max_version: '29' },
  ])
  get.mockReset().mockResolvedValue({ items: [{ ...entry, version: 30 }], has_more: true, next_max_version: 30 })
  await expect(readFeishuWorkspace(selection, get)).rejects.toMatchObject({ code: 'protocol' })
})
