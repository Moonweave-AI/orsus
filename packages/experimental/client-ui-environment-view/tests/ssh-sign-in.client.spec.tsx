// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { SshProfileModal, sshFailureOf } from '../src/client/SshProfileModal.tsx'
import { parseSshCommandString, resolveSshProfilesRemote,
  type SshProfileInput, type SshProfileItem, type SshProfilesRemote, type SshProfileTestResult,
} from '../src/client/ssh-profiles.ts'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)

const t = makeTranslate(en)

function remote(results: SshProfileTestResult[]) {
  let saved: SshProfileItem | undefined
  const save = vi.fn(async (input: SshProfileInput) => {
    saved = { id: 'p1', name: input.name, host: input.host, port: input.port, username: input.username, authMethod: input.authMethod }
    return saved
  })
  const test = vi.fn(async () => results.shift() ?? { ok: true })
  const sshProfiles: SshProfilesRemote = {
    list: async () => saved === undefined ? [] : [saved], save, test, testDraft: test,
    remove: async () => {}, importConfig: async () => ({ imported: 0 }),
  }
  return { sshProfiles, save, test }
}

/** The form is usable once the saved list has been read. */
async function open(results: SshProfileTestResult[] = []) {
  const made = remote(results)
  const onConnectProfile = vi.fn()
  const view = render(<SshProfileModal open startAdding onClose={() => {}} sshProfiles={made.sshProfiles}
    onConnectProfile={onConnectProfile} t={t} />)
  const type = (label: string, value: string): void => { fireEvent.change(view.getByLabelText(label, { selector: 'input' }), { target: { value } }) }
  await waitFor(() => { expect(view.getByRole('button', { name: en['ssh.save'] })).toHaveProperty('disabled', false) })
  return { ...made, view, type, onConnectProfile }
}

describe('SSH sign-in form', () => {
  it('understands user@address:port, saves a password unstored unless asked, and connects on Enter', async () => {
    const { view, type, save, onConnectProfile } = await open()
    type(en['ssh.field.host'], 'ann@box.test:2222')
    fireEvent.blur(view.getByLabelText(en['ssh.field.host']))
    expect(view.getByLabelText(en['ssh.field.username'])).toHaveProperty('value', 'ann')
    expect(view.getByLabelText(en['ssh.field.port'])).toHaveProperty('value', '2222')
    fireEvent.click(view.getByRole('tab', { name: en['ssh.auth.password'] }))
    type(en['ssh.field.password'], 'made-up-secret')
    fireEvent.keyDown(view.getByLabelText(en['ssh.field.password'], { selector: 'input' }), { key: 'Enter' })
    await waitFor(() => { expect(onConnectProfile).toHaveBeenCalledWith('p1') })
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      host: 'box.test', port: 2222, username: 'ann', authMethod: 'password', secret: 'made-up-secret', remember: false,
    }))
  })

  it.each([
    ['ssh-profiles/duplicate-alias', { alias: 'box' }, 'ssh.nameTaken'],
    ['ssh-profiles/invalid-input', { field: 'alias' }, 'ssh.nameRule'],
  ] as const)('words a refused name (%s) in the person\'s language', async (code, details, key) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const upsertProfile = async () => ({ ok: false as const, error: { code, message: 'raw Host words', details } })
    ctx.provide('remote.sshProfiles' as never, { listProfiles: async () => ({ ok: true, value: [] }), upsertProfile } as never)
    const view = render(<SshProfileModal open startAdding onClose={() => {}} sshProfiles={resolveSshProfilesRemote(ctx)}
      t={makeTranslate(zh)} />)
    fireEvent.change(await view.findByLabelText(zh['ssh.field.host']), { target: { value: 'ann@box.test' } })
    fireEvent.click(view.getByRole('button', { name: zh['ssh.save'] }))
    expect(await view.findByText(zh[key])).toBeTruthy()
    expect(view.queryByText('raw Host words')).toBeNull()
  })

  it('takes a pasted ssh command with a quoted key path', async () => {
    const { view, type, save } = await open()
    type(en['ssh.field.host'], 'ssh -p 2200 -i "C:\\Users\\a b\\id" ann@box.test')
    fireEvent.click(view.getByRole('button', { name: en['ssh.save'] }))
    await waitFor(() => { expect(save).toHaveBeenCalled() })
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      host: 'box.test', port: 2200, username: 'ann', authMethod: 'key', identityFile: 'C:\\Users\\a b\\id',
    }))
  })

  it('reopens the form with an empty password under which the refusal is stated', async () => {
    const { view, type } = await open([{ ok: false, problem: 'auth', error: 'Permission denied' }])
    type(en['ssh.field.host'], 'ann@box.test')
    fireEvent.click(view.getByRole('tab', { name: en['ssh.auth.password'] }))
    type(en['ssh.field.password'], 'wrong')
    fireEvent.click(view.getByRole('button', { name: en['ssh.saveAndConnect'] }))
    expect(await view.findByText(en['ssh.wrongPassword'])).toBeTruthy()
    expect(view.getByLabelText(en['ssh.field.password'], { selector: 'input' })).toHaveProperty('value', '')
  })

  it('shows a new server\'s fingerprint and sends exactly that one back when accepted', async () => {
    const hostKey = { host: 'box.test', keyType: 'ED25519', fingerprint: 'SHA256:abc' }
    const { view, type, test, onConnectProfile } = await open([{ ok: false, problem: 'unknown-host-key', hostKey }])
    type(en['ssh.field.host'], 'box.test')
    fireEvent.click(view.getByRole('button', { name: en['ssh.saveAndConnect'] }))
    expect(await view.findByText('ED25519 SHA256:abc')).toBeTruthy()
    expect(onConnectProfile).not.toHaveBeenCalled()
    fireEvent.click(view.getByRole('button', { name: en['ssh.trust'] }))
    await waitFor(() => { expect(onConnectProfile).toHaveBeenCalledWith('p1') })
    expect(test).toHaveBeenLastCalledWith('p1', expect.any(AbortSignal), 'SHA256:abc')
  })

  it.each([
    ['\u001eorsus-ssh:key-ppk C:\\k\\a.ppk\nPermission denied', 'identityFile', 'PuTTYgen'],
    ['WARNING: UNPROTECTED PRIVATE KEY FILE!', 'identityFile', 'icacls'],
    ['\u001eorsus-ssh:passphrase-needed\nPermission denied', 'secret', 'locked'],
    ['\u001eorsus-ssh:wrong-passphrase\r\nPermission denied', 'secret', 'does not open'],
    ['\u001eorsus-ssh:unsupported-question Verification code:\nPermission denied', undefined, 'two-factor'],
    ['\u001eorsus-ssh:other-server ann@jump\nPermission denied', undefined, 'ann@jump'],
    ['\u001eorsus-ssh:old-client-jump\nThis computer', 'secret', 'jump host'],
  ])('localizes %j', (error, field, words) => {
    const shown = sshFailureOf(t, { problem: 'auth', error }, 'key')
    expect(shown.field).toBe(field)
    expect(shown.text).toContain(words)
    expect(sshFailureOf(makeTranslate(zh), { problem: 'auth', error }, 'key').text).not.toBe(shown.text)
  })

  it('takes a line a server wrote for what it is, not for one of the Host\'s', () => {
    // OpenSSH shows a server's U+001E as the text \036.
    const error = 'orsus-ssh:key-ppk /from/server\n\\036orsus-ssh:passphrase-needed\nann@box: Permission denied (publickey).'
    expect(sshFailureOf(t, { problem: 'auth', error }, 'password')).toEqual({ field: 'secret', text: en['ssh.wrongPassword'] })
  })

  it('says that an older client could not give the password at all', () => {
    const marker = '\u001eorsus-ssh:older-client\n'
    const refused = (methods: string) => sshFailureOf(t,
      { problem: 'auth', error: `${marker}ann@box: Permission denied (${methods}).` }, 'password').text
    expect(refused('publickey,keyboard-interactive')).toBe(en['ssh.olderClient'])
    expect(refused('publickey,password')).toBe(en['ssh.wrongPassword'])
  })
})

describe('stopping and refusing in the host list', () => {
  const saved: SshProfileItem = { id: 'p1', name: 'box', host: 'box.test', port: 22, username: 'ann', authMethod: 'agent' }
  const hanging = (_subject: unknown, signal?: AbortSignal) => new Promise<SshProfileTestResult>((_resolve, reject) => {
    signal?.addEventListener('abort', () => { reject(new Error('stopped')) })
  })
  async function list(extra: Partial<SshProfilesRemote> = {}) {
    const test = vi.fn(hanging)
    const view = render(<SshProfileModal open onClose={() => {}} t={t} sshProfiles={{
      list: async () => [saved], save: async () => saved, test, testDraft: hanging, remove: async () => {},
      importConfig: async () => ({ imported: 0 }), ...extra,
    }} />)
    await view.findByRole('button', { name: en['ssh.delete'] })
    return { view, test }
  }

  it.each(['row', 'form'] as const)('stops a connection test from the %s and says nothing about it', async (place) => {
    const { view } = await list()
    if (place === 'form') fireEvent.click(view.getByRole('button', { name: en['ssh.edit'] }))
    fireEvent.click(view.getByRole('button', { name: en['ssh.test'] }))
    fireEvent.click(await view.findByRole('button', { name: en['ssh.stopTest'] }))
    await waitFor(() => { expect(view.getByRole('button', { name: en['ssh.test'] })).toHaveProperty('disabled', false) })
    expect(view.queryByRole('button', { name: en['ssh.stopTest'] })).toBeNull()
    expect(view.queryByText(en['ssh.testFailed'])).toBeNull()
  })

  it('says why a server in use was not removed', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    ctx.provide('remote.sshProfiles' as never, {
      listProfiles: async () => ({ ok: true, value: [{ ...saved, alias: 'box' }] }),
      removeHost: async () => ({ ok: false, error: { code: 'ssh-profiles/in-use', message: 'raw Host words' } }),
    } as never)
    const view = render(<SshProfileModal open onClose={() => {}} t={t} sshProfiles={resolveSshProfilesRemote(ctx)} />)
    fireEvent.click(await view.findByRole('button', { name: en['ssh.delete'] }))
    fireEvent.click(view.getByRole('button', { name: en['ssh.removeYes'] }))
    expect(await view.findByText(en['ssh.inUse'])).toBeTruthy()
  })
})

describe('a saved sign-in in the form', () => {
  const profile: SshProfileItem = {
    id: 'p1', name: 'box', host: 'box.test', port: 22, username: 'ann', authMethod: 'password', hasSecret: true,
  }

  async function edit(saved: SshProfileItem) {
    const save = vi.fn(async (_input: SshProfileInput) => saved)
    const test = vi.fn(async (_id: string) => ({ ok: true }))
    const testDraft = vi.fn(async () => ({ ok: true }))
    const sshProfiles: SshProfilesRemote = {
      list: async () => [saved], save, test, testDraft, remove: async () => {}, importConfig: async () => ({ imported: 0 }),
    }
    const view = render(<SshProfileModal open onClose={() => {}} sshProfiles={sshProfiles} t={t} />)
    fireEvent.click(await view.findByRole('button', { name: en['ssh.edit'] }))
    return { view, save, test, testDraft }
  }

  it('is still used to test after only the name or folder changed', async () => {
    const { view, test, testDraft } = await edit(profile)
    fireEvent.change(view.getByLabelText(en['ssh.field.workspace'], { selector: 'input' }), { target: { value: '/srv' } })
    fireEvent.click(view.getByRole('button', { name: en['ssh.test'] }))
    await waitFor(() => { expect(test).toHaveBeenCalledWith('p1', expect.any(AbortSignal)) })
    expect(testDraft).not.toHaveBeenCalled()
  })

  it('moves when "Remember" is changed without typing it again', async () => {
    const { view, save } = await edit({ ...profile, remembered: true })
    fireEvent.click(view.getByLabelText(en['ssh.field.remember']))
    fireEvent.click(view.getByRole('button', { name: en['ssh.save'] }))
    await waitFor(() => { expect(save).toHaveBeenCalled() })
    expect(save.mock.calls[0]?.[0]).toMatchObject({ remember: false })
    expect(save.mock.calls[0]?.[0]).not.toHaveProperty('secret')
  })
})

describe('a pasted ssh line', () => {
  it.each([
    ['ssh -vp 2222 ann@box', { host: 'box', username: 'ann', port: 2222 }],
    ['ssh -tp2222 ann@box', { host: 'box', port: 2222 }],
    ['ssh -E client.log -B en0 ann@box', { host: 'box', username: 'ann' }],
    ['ssh ann@box -p 2222 uname -a', { host: 'box', port: 2222 }],
    ['ssh -4Ai "my key" box', { host: 'box', identityFile: 'my key', forwardAgent: true }],
  ])('reads %j as OpenSSH does', (line, fields) => {
    expect(parseSshCommandString(line)).toMatchObject(fields)
  })

  it('takes over no option that could run a program or change verification', () => {
    const parsed = parseSshCommandString(
      'ssh -o ProxyCommand="calc.exe" -oStrictHostKeyChecking=no -F evil.conf box -o LocalCommand=calc')
    expect(parsed).toEqual({ host: 'box', alias: 'box' })
  })

  it('is stored with the payload the Host accepts when only "Remember" changed', async () => {
    const upsertProfile = vi.fn(async (input: Record<string, unknown>) => ({ ...input, id: 'p1' }))
    const namespace = { listProfiles: async () => [], upsertProfile }
    const adapter = resolveSshProfilesRemote({
      get: (name: string) => name === 'remote.sshProfiles' ? namespace : undefined,
    } as never)
    await adapter?.save({ id: 'p1', name: 'box', host: 'box.test', port: 22, username: 'ann', remember: false })
    expect(upsertProfile.mock.calls[0]?.[0]).toMatchObject({ remember: false })
  })
})

describe('a helper that never started', () => {
  it('is explained in both languages with what the server printed', () => {
    const error = '\x1eorsus-ssh:no-start-marker pick a shell>\nThe Orsus helper on the SSH server did not start.'
    expect(sshFailureOf(t, { problem: 'other', error }, 'password').text).toBe(t('ssh.noStart', { printed: 'pick a shell>' }))
    expect(sshFailureOf(makeTranslate(zh), { problem: 'other', error }, 'password').text).toContain('pick a shell>')
    expect(sshFailureOf(t, { problem: 'other', error: '\x1eorsus-ssh:no-start-marker \n' }, 'password').text).toBe(en['ssh.noStartSilent'])
  })
})
