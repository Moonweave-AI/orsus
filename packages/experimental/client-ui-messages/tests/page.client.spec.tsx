// @vitest-environment jsdom
/** Actual page edits, revision fencing, and failed-save retention. */
import type { NativeMessageEpoch } from '@moonweaveai/orsus-experimental-messages/capture-types'
import { act,cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react'
import { afterEach,expect,it,vi } from 'vitest'
import { Page,type PageProps } from '../src/client/Page.tsx'
import { en } from '../src/client/locales.ts'
import { edits,invalidFields,readDraft } from '../src/client/form.ts'

const epoch = '00000000-0000-4000-8000-000000000002' as NativeMessageEpoch
afterEach(cleanup)
const value={ supervision: { checkIntervalMs: 5000, retryIntervalMs: 5000 }, home:'/private/messages',accountIds:['a'],conversationIds:['c'],native:{ executable:'/private/message-service',sha256:'a'.repeat(64),timeoutMs:5000,maxInflight:4,stopTimeoutMs:2000 } }
function props(accepted=true) {
  const mutate=vi.fn(async()=>accepted)
  return { authorizeSource: async () => {}, authorizeCredentials: async () => {}, data: { import: async () => {}, export: async () => {}, delete: async () => {} }, qq: { run: async () => {}, authorize: async () => {} }, useCapture:(select: (value: { snapshot: null; connected: false }) => unknown)=>select({ snapshot:null,connected:false }),sync:async()=>{},view:'page',t:(key:keyof typeof en)=>en[key],form:{ state:{ status:'ready',value,base:value,user:{},revision:7,writable:true },mutate } } as PageProps
}

it('stages scope edits and saves one atomic write at the original revision',async()=>{
  const p=props()
  const view=render(<Page {...p}/> )
  fireEvent.change(screen.getByLabelText(en.accountIds),{ target:{ value:'a, b, a' } })
  expect(p.form?.mutate).not.toHaveBeenCalled()
  view.rerender(<Page {...p} form={{ ...p.form!,state:{ ...p.form!.state,revision:8 } }}/> )
  fireEvent.click(screen.getByRole('button',{ name:en.save }))
  await waitFor(()=>{ expect(p.form?.mutate).toHaveBeenCalledWith(expect.arrayContaining([{ op:'set',path:['accountIds'],value:['a','b'] }]),7) })
})

it('keeps rejected drafts visible and does not report collection success',async()=>{
  const p=props(false)
  render(<Page {...p}/> )
  fireEvent.change(screen.getByLabelText(en.home),{ target:{ value:'/new/private/messages' } })
  fireEvent.click(screen.getByRole('button',{ name:en.save }))
  await screen.findByText(en.saveFailed)
  expect(screen.getByLabelText(en.home)).toHaveProperty('value','/new/private/messages')
  expect(screen.getByText(en.captureUnavailable)).toBeTruthy()
})

it('rejects malformed runtime settings before any mutation',()=>{
  const p=props()
  render(<Page {...p}/> )
  fireEvent.change(screen.getByLabelText(en.sha256),{ target:{ value:'bad' } })
  expect(screen.getByRole('button',{ name:en.save })).toHaveProperty('disabled',true)
  expect(p.form?.mutate).not.toHaveBeenCalled()
  const draft=readDraft(value)
  expect(invalidFields({ ...draft,home:'relative',maxInflight:'0' })).toEqual(expect.arrayContaining(['home','maxInflight']))
  expect(()=>edits({ ...draft,sha256:'bad' })).toThrow('invalid_message_settings')
})

it('honors read-only and unavailable Host configuration',()=>{
  const p=props()
  const view=render(<Page {...p} form={{ ...p.form!,state:{ ...p.form!.state,writable:false } }}/> )
  expect(screen.getByLabelText(en.home)).toHaveProperty('disabled',true)
  view.rerender(<Page {...p} form={undefined}/> )
  expect(screen.getByText(en.unavailable)).toBeTruthy()
})

it('distinguishes an in-flight save from a read-only profile',async()=>{
  const pending=Promise.withResolvers<boolean>()
  const p=props()
  try {
    render(<Page {...p} form={{ ...p.form!,mutate:()=>pending.promise }}/> )
    fireEvent.change(screen.getByLabelText(en.home),{ target:{ value:'/another/private/messages' } })
    fireEvent.click(screen.getByRole('button',{ name:en.save }))
    expect(screen.getByLabelText(en.home)).toHaveProperty('disabled',true)
    expect(screen.queryByText(en.readOnly)).toBeNull()
  } finally {await act(async()=>{pending.resolve(false)})}
  expect(screen.getByText(en.saveFailed)).toBeTruthy()
})

it('stages runtime permission with the rest of the configuration', async () => {
  const p = props()
  render(<Page {...p} />)
  const control = screen.getByRole('switch', { name: en.runtimeEnabled })
  expect(control.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(control)
  expect(p.form?.mutate).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: en.save }))
  await waitFor(() =>{  expect(p.form?.mutate).toHaveBeenCalledWith(expect.arrayContaining([
    { op: 'set', path: ['runtimeEnabled'], value: true },
  ]), 7) })
})

const source = { id: 'local', enabled: false, root: '/private/a/db_storage', accountId: 'a', readerExecutable: '/private/wechat-scan', readerSha256: 'b'.repeat(64), intervalMs: 5000, timeoutMs: 180000, checkIntervalMs: 100, maxTextBytes: 65536, batchRows: 100, batchBytes: 131072 }

it('stages continuous source start and removal in the same revision-fenced profile write', async () => {
  const original = props()
  const accepted = { ...value, wechatSources: [source] }
  const p: PageProps = { ...original, form: { ...original.form!, state: { ...original.form!.state, value: accepted, base: accepted } } }
  const view = render(<Page {...p} />)
  fireEvent.click(screen.getByRole('switch', { name: en.sourceEnabled }))
  expect(p.form?.mutate).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: en.save }))
  await waitFor(() =>{  expect(p.form?.mutate).toHaveBeenCalledWith(expect.arrayContaining([{ op: 'set', path: ['wechatSources'], value: [{ ...source, enabled: true }] }]), 7) })
  view.unmount()
  render(<Page {...p} />)
  fireEvent.click(screen.getByRole('button', { name: en.removeSource }))
  fireEvent.click(screen.getByRole('button', { name: en.save }))
  await waitFor(() =>{  expect(p.form?.mutate).toHaveBeenCalledWith(expect.arrayContaining([{ op: 'set', path: ['wechatSources'], value: [] }]), 7) })
})

it('shows content-free source health and refuses history requests while editing or disconnected', async () => {
  const original = props()
  const accepted = { ...value, wechatSources: [source] }
  const sync = vi.fn(async () => {})
  const p: PageProps = { ...original, sync, useCapture: select => select({ connected: true, snapshot: { runtime: 'ready', epoch, sources: [{ id: source.id, enabled: false, state: 'paused', observations: 12, lastSuccessMs: null, error: null }] } }), form: { ...original.form!, state: { ...original.form!.state, value: accepted, base: accepted } } }
  render(<Page {...p} />)
  expect(screen.getByText(en['state.paused'])).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.syncHistory }))
  await waitFor(() =>{  expect(sync).toHaveBeenCalledWith('local', epoch) })
  fireEvent.change(screen.getByLabelText(en['source.accountId']), { target: { value: 'outside-grant' } })
  expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', true)
  expect(screen.getByRole('button', { name: en.syncHistory })).toHaveProperty('disabled', true)
})

it('shows the directory permission correction for a blocked WeChat source', () => {
  const p = props()
  render(<Page {...p}
    form={{ ...p.form!, state: { ...p.form!.state, value: { ...value, wechatSources: [source] } } }}
    useCapture={select => select({ connected: true, snapshot: { runtime: 'ready', epoch, sources: [
      { id: source.id, enabled: true, state: 'blocked', observations: 0, lastSuccessMs: null, error: 'source_access_denied' },
    ] } })} />)
  expect(screen.getByText(en.sourceAccessDenied).textContent).toMatchInlineSnapshot('"macOS denied access to the WeChat data directory. Add the running Orsus app in System Settings → Privacy & Security → Full Disk Access, then retry."')
  expect(screen.queryByText(en.sourceReadFailed)).toBeNull()
})

it('saves the local QQ switch without replacing accepted launch configuration', async () => {
  const p = props()
  const bridge = { enabled: true, account: 'a', socket: '/private/qq/bridge.sock',
    intervalMs: 1000, requestTimeoutMs: 5000, responseBytes: 65536, historyPages: 10,
    launch: { executable: '/private/QQ', sha256: 'b'.repeat(64) } }
  const accepted = { ...value, qqBridge: bridge }
  render(<Page {...p} form={{ ...p.form!, state: { ...p.form!.state, value: accepted } }} />)
  fireEvent.click(screen.getByRole('switch', { name: en.localQQ }))
  fireEvent.click(screen.getByRole('button', { name: en.save }))
  await waitFor(() => { expect(p.form?.mutate).toHaveBeenCalledWith(
    expect.arrayContaining([{ op: 'set', path: ['qqBridge', 'enabled'], value: false }]), 7) })
  const changes = edits(readDraft(accepted))
  expect(changes.some(change => change.path.join('.') === 'qqBridge')).toBe(false)
})

it('stages prepared local QQ launch settings and leaves capture paused on Save', async () => {
  const p = props()
  const launch = { mode: 'application', executable: '/private/QQ', sha256: 'b'.repeat(64), entry: '/private/entry.cjs',
    entrySha256: 'c'.repeat(64), stateDirectory: '/private/qq', stopTimeoutMs: 2000 }
  const prepareLocal = vi.fn(async () => launch)
  const bridge = { enabled: false, account: '123', socket: '/private/qq/bridge.sock',
    intervalMs: 1000, requestTimeoutMs: 5000, responseBytes: 65536, historyPages: 10,
    preparation: { python: '/usr/bin/python3', source: '/Applications/QQ.app', output: '/private/QQ.app', timeoutMs: 30000, stopTimeoutMs: 2000 } }
  const capture = { snapshot: { runtime: 'ready' as const, epoch, sources: [] }, connected: true }
  render(<Page {...p} qq={{ ...p.qq, prepareLocal }} useCapture={select => select(capture)}
    form={{ ...p.form!, state: { ...p.form!.state, value: { ...value, qqBridge: bridge } } }} />)
  fireEvent.click(screen.getByRole('button', { name: en.localQQPrepare }))
  await waitFor(() => { expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', false) })
  expect(prepareLocal).toHaveBeenCalledExactlyOnceWith('123', epoch)
  expect(p.form?.mutate).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: en.save }))
  await waitFor(() => { expect(p.form?.mutate).toHaveBeenCalledWith(expect.arrayContaining([
    { op: 'set', path: ['qqBridge', 'launch'], value: launch },
    { op: 'set', path: ['qqBridge', 'enabled'], value: false },
  ]), 7) })
})

it('saves preparation paths for a paused QQ source without replacing its launch settings', async () => {
  const p = props()
  const preparation = { python: '/usr/bin/python3', source: '/Applications/QQ.app', output: '/private/new/QQ.app', timeoutMs: 30000, stopTimeoutMs: 2000 }
  const bridge = { enabled: false, account: '123', socket: '/private/qq/bridge.sock',
    intervalMs: 1000, requestTimeoutMs: 5000, responseBytes: 65536, historyPages: 10,
    preparation: { ...preparation, output: '/private/old/QQ.app' }, launch: { executable: '/private/old/QQ.app/Contents/MacOS/QQ' } }
  render(<Page {...p} form={{ ...p.form!, state: { ...p.form!.state, value: { ...value, qqBridge: bridge } } }} />)
  const output = screen.getByLabelText(en['qqPreparation.output'])
  fireEvent.change(output, { target: { value: 'relative.app' } })
  expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', true)
  fireEvent.change(output, { target: { value: preparation.output } })
  fireEvent.click(screen.getByRole('button', { name: en.save }))
  await waitFor(() => { expect(p.form?.mutate).toHaveBeenCalledWith(expect.arrayContaining([
    { op: 'set', path: ['qqBridge', 'preparation'], value: preparation },
    { op: 'set', path: ['qqBridge', 'enabled'], value: false },
  ]), 7) })
  expect(p.form?.mutate).not.toHaveBeenCalledWith(expect.arrayContaining([
    expect.objectContaining({ path: ['qqBridge', 'launch'] }),
  ]), 7)
})

it('requests system authorization only after an explicit click on accepted settings', async () => {
  const authorizeCredentials = vi.fn(async () => {})
  render(<Page {...props()} authorizeCredentials={authorizeCredentials} />)
  expect(authorizeCredentials).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: en.credentialAuthorize }))
  await waitFor(() => { expect(authorizeCredentials).toHaveBeenCalledWith(value.home, value.native.sha256) })
  fireEvent.change(screen.getByLabelText(en.home), { target: { value: '/different/store' } })
  expect(screen.getByRole('button', { name: en.credentialAuthorize })).toHaveProperty('disabled', true)
})

it('authorizes only a saved paused WeChat source against the displayed native connection', async () => {
  const original = props()
  const authorizeSource = vi.fn(async () => {})
  const accepted = { ...value, wechatSources: [{ ...source, enabled: false }] }
  render(<Page {...original} authorizeSource={authorizeSource}
    useCapture={select => select({ connected: true, snapshot: { runtime: 'ready', epoch, sources: [] } })}
    form={{ ...original.form!, state: { ...original.form!.state, value: accepted, base: accepted } }} />)
  expect(authorizeSource).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: en.sourceReauthorize }))
  await waitFor(() => { expect(authorizeSource).toHaveBeenCalledWith(source.id, epoch) })
})

it('accepts blank executable pairs only with a verified Desktop bundle', () => {
  const draft = { ...readDraft(value), executable: '', sha256: '' }
  expect(invalidFields(draft)).toEqual(expect.arrayContaining(['executable', 'sha256']))
  expect(invalidFields(draft, true)).toEqual([])
  expect(edits(draft, true)).toContainEqual({
    op: 'set', path: ['native'], value: { ...value.native, executable: '', sha256: '' },
  })
  expect(invalidFields({ ...draft, executable: '/explicit/service' }, true)).toContain('sha256')
})

it('constrains the archive file input so narrow 360px viewports do not overflow', () => {
  render(<Page {...props()} />)
  const fileInput = screen.getByLabelText<HTMLInputElement>(en.dataImport)
  expect(fileInput.style.maxWidth).toBe('100%')
})
