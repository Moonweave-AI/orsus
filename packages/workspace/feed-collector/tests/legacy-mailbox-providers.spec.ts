import type { CredentialRecord } from '@moonweaveai/cantilune-credentials'
import { expect, it } from 'vitest'
import { GmxMailbox } from '../src/gmx.ts'
import { mailboxProviders } from '../src/mailbox-providers.ts'
import { mailboxProfile } from '../src/routes/mailbox-inputs.ts'

it('connects the five legacy mailbox sources only to their provider TLS host and separates their grants', async () => {
  const fixtures = [
    ['mailru', 'Mail.ru', 'owner@mail.ru', 'imap.mail.ru'],
    ['yandex', 'Yandex Mail', 'owner@yandex.com', 'imap.yandex.com'],
    ['sina', '新浪邮箱', 'owner@vip.sina.cn', 'imap.vip.sina.cn'],
    ['tencent-enterprise', '腾讯企业邮箱', 'owner@example.test', 'imap.exmail.qq.com'],
    ['aliyun-enterprise', '阿里企业邮箱', 'owner@example.test', 'imap.qiye.aliyun.com'],
  ] as const
  const records = new Map<string, CredentialRecord>()
  const store = {
    readRecord: async (key: string) => records.get(key),
    modifyRecord: async (key: string, update: (record: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(records.get(key))
      if (next) records.set(key, next)
      return records.get(key)
    },
  }
  for (const [id, sourceName, address, expectedHost] of fixtures) {
    const provider = mailboxProviders.find(value => value.id === id)
    if (!provider) throw new Error(`Missing mailbox provider ${id}`)
    expect(mailboxProfile(sourceName)).toMatchObject({ provider: id, flows: ['F2', 'F5', 'F6'] })
    const commands: string[] = []
    const mailbox = new GmxMailbox(store, new AbortController().signal, 2_000, async (_signal, host) => {
      expect(host).toBe(expectedHost)
      const replies = ['* OK IMAP', '+', 'A1 OK', 'A2 OK [READ-ONLY] INBOX']
      return {
        send: async (command) => { commands.push(command) },
        readLine: async () => {
          const next = replies.shift()
          if (!next) throw new Error('Unexpected IMAP command')
          return next
        },
        readBytes: async () => { throw new Error('Unexpected message read') },
        close() {},
      }
    }, provider)
    expect(await mailbox.connectResult(address, 'fixture-app-password')).toEqual({ ok: true, value: { account: address } })
    expect(commands[0]).toBe(`A1 LOGIN "${address}" {20}`)
    expect(commands).toContain('A2 EXAMINE INBOX')
    expect(await mailbox.accountKey()).toBeTruthy()
  }
  expect([...records.keys()]).toEqual(fixtures.map(([id]) => `feed-collector/${id}`))
})
