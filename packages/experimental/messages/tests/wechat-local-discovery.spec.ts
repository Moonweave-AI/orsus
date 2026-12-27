/** Discovery reads directory metadata in synthetic homes and refuses linked source roots. */
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { discoverLocalWechatAccounts } from '../src/wechat-local-discovery.ts'

it('discovers supported container and versioned accounts without opening database files', async () => {
  const home = await mkdtemp(join(tmpdir(), 'canti-wechat-discovery-'))
  try {
    const old = join(home, 'Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files/wxid_first/db_storage')
    const modern = join(home, 'Library/Containers/com.tencent.xinWeChat/Data/Library/Application Support/com.tencent.xinWeChat/4.0.5/wxid_second/db_storage')
    for (const root of [old, modern]) {
      await mkdir(join(root, 'message'), { recursive: true })
      await writeFile(join(root, 'message/message_0.db'), 'unreadable fixture', { mode: 0 })
    }
    await mkdir(join(home, 'Documents/xwechat_files/incomplete/db_storage'), { recursive: true })
    await mkdir(join(home, 'Library/Application Support/com.tencent.xinWeChat/2.0b4.0.9/legacy/Message'), { recursive: true })
    const result = await discoverLocalWechatAccounts(home, new AbortController().signal, 'darwin')
    expect(result.denied).toBe(false)
    expect(result.accounts.map(row => row.account)).toEqual(['wxid_first', 'wxid_second'])
    expect(result.accounts.every(row => /^[a-f0-9]{64}$/.test(row.id))).toBe(true)
    expect((await discoverLocalWechatAccounts(home, new AbortController().signal, 'darwin')).accounts).toEqual(result.accounts)
  } finally { await rm(home, { recursive: true, force: true }) }
})

it('searches the folders of the Windows and Linux clients on those systems', async () => {
  const home = await mkdtemp(join(tmpdir(), 'canti-wechat-systems-'))
  try {
    for (const root of ['Documents/xwechat_files/wxid_documents', 'xwechat_files/wxid_profile', '.xwechat/xwechat_files/wxid_hidden']) {
      await mkdir(join(home, root, 'db_storage/message'), { recursive: true })
    }
    const found = async (platform: NodeJS.Platform) =>
      (await discoverLocalWechatAccounts(home, new AbortController().signal, platform)).accounts.map(row => row.account)
    expect(await found('win32')).toEqual(['wxid_documents', 'wxid_profile'])
    expect(await found('linux')).toEqual(['wxid_documents', 'wxid_profile', 'wxid_hidden'])
    expect(await found('darwin')).toEqual(['wxid_documents'])
  } finally { await rm(home, { recursive: true, force: true }) }
})

it.skipIf(process.platform === 'win32')('refuses symlinks at every traversed source level and observes cancellation', async () => {
  const home = await mkdtemp(join(tmpdir(), 'canti-wechat-links-'))
  const outside = await mkdtemp(join(tmpdir(), 'canti-wechat-outside-'))
  try {
    await mkdir(join(home, 'Documents/xwechat_files'), { recursive: true })
    await mkdir(join(outside, 'db_storage/message'), { recursive: true })
    await symlink(outside, join(home, 'Documents/xwechat_files/linked-account'))
    await symlink(join(outside, 'db_storage'), join(home, 'Documents/xwechat_files/linked-root'))
    expect((await discoverLocalWechatAccounts(home, new AbortController().signal)).accounts).toEqual([])
    const abort = new AbortController()
    abort.abort()
    await expect(discoverLocalWechatAccounts(home, abort.signal)).rejects.toThrow()
    await expect(discoverLocalWechatAccounts('relative', new AbortController().signal)).rejects.toThrow('absolute_home')
  } finally {
    await rm(home, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})
