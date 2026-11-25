/** Portable team and member import/export sheet. */

import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, SegmentedControl, Sheet } from '@moonweaveai/dsh-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { RemoteResult, TypertClientRemote } from '@moonweaveai/dsh-typert-protocol'
import { templateFailure } from './failure.ts'
import { templateCatalog } from './catalog.ts'
import { TemplateExportPanel } from './TemplateExportPanel.tsx'
import type { NS } from './locales.ts'
import {
  MAX_TEMPLATE_LENGTH, templateMarkdown, type TemplateDirectory, type TemplateImportReceipt, type TemplatePreview,
} from './types.ts'
import css from './TeamTemplates.module.css'

type Port = TypertClientRemote['orgTeamTemplates']
type Translate = TranslateNS<typeof NS>
type Mode = 'import' | 'export'

/**
 * Expose the template sheet to the bound organization owner.
 * @param props - generated Remote, scoped source selection, and optional Workforce navigation.
 * @returns the authorized template affordance.
 */
export function TeamTemplates({ port, t, circleId, initialResidentId, openWorkforce }: {
  readonly port: Port
  readonly t: Translate
  readonly circleId?: string | undefined
  readonly initialResidentId?: string | undefined
  readonly openWorkforce?: (() => void) | undefined
}): ReactNode {
  const [directory, setDirectory] = useState<TemplateDirectory>()
  const [open, setOpen] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [loadFailure, setLoadFailure] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const failed = () => { if (!controller.signal.aborted) setLoadFailure(true) }
    void port.directory(controller.signal).then((result) => {
      if (controller.signal.aborted) return
      if (result.ok) setDirectory(result.value ?? undefined)
      else if (result.error.code !== 'gateway/method-unavailable' && result.error.code !== 'remote-access/denied') failed()
    }, failed)
    return () => { controller.abort() }
  }, [port, attempt])

  if (directory === undefined) {
    if (!loadFailure) return null
    return <Button variant="outline" size="sm" onClick={() => { setLoadFailure(false); setAttempt(value => value + 1) }}>
      {t('retry')}
    </Button>
  }

  return <>
    <Button variant="outline" size="sm" onClick={() => { setOpen(true) }}>
      {t(initialResidentId === undefined ? 'open' : 'openAgent')}
    </Button>
    {open && <TemplateSheet port={port} t={t} directory={directory} initialResidentId={initialResidentId} circleId={circleId}
      close={() => { setOpen(false) }} openWorkforce={openWorkforce} />}
  </>
}

function TemplateSheet({ port, t, directory, circleId, initialResidentId, close, openWorkforce }: {
  readonly port: Port
  readonly t: Translate
  readonly directory: TemplateDirectory
  readonly circleId: string | undefined
  readonly initialResidentId: string | undefined
  readonly close: () => void
  readonly openWorkforce: (() => void) | undefined
}) {
  const modeId = useId()
  const [mode, setMode] = useState<Mode>(initialResidentId === undefined ? 'import' : 'export')
  const [markdown, setMarkdown] = useState('')
  const [preview, setPreview] = useState<TemplatePreview>()
  const [receipt, setReceipt] = useState<TemplateImportReceipt>()
  const [roles, setRoles] = useState<readonly string[]>([])
  const [target, setTarget] = useState(circleId ?? '')
  const [confirmed, setConfirmed] = useState(false)
  const [failure, setFailure] = useState<string>()
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController>()
  const fileInput = useRef<HTMLInputElement>(null)
  const catalog = templateCatalog()

  useEffect(() => () => { pending.current?.abort() }, [])

  async function run<Result>(
    action: (signal: AbortSignal) => Promise<RemoteResult<Result>>, success: (result: Result) => void,
  ): Promise<void> {
    if (pending.current !== undefined) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setFailure(undefined)
    try {
      const result = await action(controller.signal)
      if (controller.signal.aborted) return
      if (result.ok) success(result.value)
      else setFailure(templateFailure(result.error, t))
    } catch (_error: unknown) {
      if (!controller.signal.aborted) setFailure(t('error.action'))
    } finally {
      if (!controller.signal.aborted) {
        pending.current = undefined
        setBusy(false)
      }
    }
  }

  function clearReview(): void {
    setPreview(undefined)
    setReceipt(undefined)
    setConfirmed(false)
    setFailure(undefined)
  }

  function review(content: string): void {
    setMarkdown(content)
    clearReview()
    void run(signal => port.previewTemplate({ markdown: content }, signal), (value) => {
      setRoles(value.template.members.map(member => directory.roles.includes(member.role) ? member.role : ''))
      setPreview(value)
    })
  }

  async function chooseFile(file: File): Promise<void> {
    if (file.size > MAX_TEMPLATE_LENGTH * 4) {
      setFailure(t('error.invalid'))
      return
    }
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setFailure(undefined)
    try {
      const content = await file.text()
      if (controller.signal.aborted) return
      if (content.length > MAX_TEMPLATE_LENGTH) setFailure(t('error.invalid'))
      else setMarkdown(content)
    } catch (_error: unknown) {
      if (!controller.signal.aborted) setFailure(t('error.file'))
    } finally {
      if (!controller.signal.aborted) {
        pending.current = undefined
        setBusy(false)
      }
    }
  }

  const destination = directory.circles.find(circle => circle.id === target)
  function confirm(): void {
    if (preview === undefined || destination === undefined || !confirmed || roles.some(role => !directory.roles.includes(role))) return
    void run(signal => port.importTemplate({
      markdown, fingerprint: preview.fingerprint, circleId: destination.id, roles,
    }, signal), setReceipt)
  }

  return <Sheet open title={t('title')} description={t('subtitle')} closeLabel={t('close')} className={css.sheet ?? ''}
    onClose={() => { if (!busy) close() }}>
    <div className={css.stack}>
      <SegmentedControl id={modeId} label={t('mode')} value={mode} onChange={setMode} disabled={busy}
        options={[{ value: 'import', label: t('import') }, { value: 'export', label: t('export') }]} />
      {mode === 'export' ? <div role="tabpanel" aria-labelledby={`${modeId}-export`} id={`${modeId}-export-panel`} tabIndex={0}>
        <TemplateExportPanel {...{ port, t, directory, circleId, initialResidentId }} />
      </div> : <div className={css.stack} role="tabpanel" aria-labelledby={`${modeId}-import`} id={`${modeId}-import-panel`} tabIndex={0}>
        <p className={css.safety}>{t('safety')}</p>
        {preview === undefined ? <>
          {catalog.map(({ key, detail, template }) => <article key={key} className={css.catalog}>
            <div className={css.cardHead}>
              <div className={css.heading}>
                <h3>{t(key)}</h3>
                <p>{t(detail)}</p>
              </div>
              <Button variant="primary" size="sm" disabled={busy} onClick={() => { review(templateMarkdown(template)) }}>
                {t('preview')}
              </Button>
            </div>
            <ul className={css.tags} aria-label={t(key)}>
              <li>{t(`catalog.${template.kind}`)}</li>
              <li>{t('catalog.members', { count: template.members.length })}</li>
              <li>{t('catalog.routines', { count: template.pausedRoutines?.length ?? 0 })}</li>
            </ul>
          </article>)}
          <label className={css.field}>{t('markdown')}
            <textarea rows={5} spellCheck={false} value={markdown} aria-label={t('markdown')} placeholder={t('paste')}
              maxLength={MAX_TEMPLATE_LENGTH} disabled={busy} onChange={(event) => {
                setMarkdown(event.currentTarget.value)
                setFailure(undefined)
              }} />
          </label>
          <input ref={fileInput} type="file" accept=".md,.markdown,text/markdown,text/plain" hidden
            aria-label={t('file')} disabled={busy} onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (file !== undefined) void chooseFile(file)
            }} />
          <div className={css.actions}>
            <Button variant="outline" disabled={busy} onClick={() => { fileInput.current?.click() }}>{t('file')}</Button>
            <Button variant="primary" disabled={busy || markdown.trim() === ''} onClick={() => { review(markdown) }}>{t('preview')}</Button>
          </div>
        </> : <>
          <div className={css.heading}><h3>{t('review.title')}</h3><p>{preview.template.name}</p></div>
          {receipt === undefined ? <>
            <label className={css.field}>{t('review.circle')}
              <select value={target} disabled={busy} onChange={(event) => { setTarget(event.currentTarget.value); setConfirmed(false) }}>
                <option value="">{t('review.circlePlaceholder')}</option>
                {directory.circles.map(circle => <option key={circle.id} value={circle.id}>{circle.name}</option>)}
              </select>
            </label>
            {directory.circles.length === 0 && <p className={css.notice}>{t('review.noCircles')}</p>}
            {directory.roles.length === 0 && <p className={css.notice}>{t('review.noRoles')}</p>}
            {directory.roles.length > 0 && <p className={css.muted}>{t('review.localPolicy')}</p>}
            <ol className={css.roster}>
              {preview.template.members.map((member, index) => <li className={css.card} key={`${index}:${member.name}`}>
                <div className={css.heading}>
                  <h4>{member.name}</h4>
                  <p>{member.role}</p>
                  {member.purpose !== undefined && <p>{member.purpose}</p>}
                </div>
                <label className={css.field}>{t('review.role', { name: member.name })}
                  <select value={roles[index] ?? ''} disabled={busy} onChange={(event) => {
                    const role = event.currentTarget.value
                    setRoles(previous => previous.map((item, at) => at === index ? role : item))
                    setConfirmed(false)
                  }}>
                    <option value="">{t('review.rolePlaceholder')}</option>
                    {directory.roles.map(role => <option key={role} value={role}>{role}</option>)}
                  </select>
                </label>
              </li>)}
            </ol>
            {(preview.template.pausedRoutines?.length ?? 0) > 0 && <section className={css.card}>
              <h4>{t('review.routines')}</h4>
              <p>{t('review.routineHelp')}</p>
              <ul className={css.routines}>{preview.template.pausedRoutines?.map((routine, index) => <li key={`${index}:${routine}`}>{routine}</li>)}</ul>
            </section>}
            <label className={css.check}><input type="checkbox" checked={confirmed} disabled={busy}
              onChange={(event) => { setConfirmed(event.currentTarget.checked) }} />{t('review.confirm')}</label>
          </> : <section className={css.card} role="status">
            <h4>{t('receipt.title')}</h4>
            {receipt.status === 'partial' && <p className={css.failure}>{t('receipt.partial')}</p>}
            {receipt.entries.length !== 0 && <ul className={css.receipt}>{receipt.entries.map(entry => <li key={entry.id}>
              <span>{entry.name}</span><span>{t(`receipt.${entry.status}`)}</span>
            </li>)}</ul>}
          </section>}
          <div className={css.actions}>
            <Button variant="outline" disabled={busy} onClick={clearReview}>{t('review.back')}</Button>
            {receipt?.status === 'complete'
              ? openWorkforce !== undefined && <Button variant="primary" onClick={() => { close(); openWorkforce() }}>{t('review.workforce')}</Button>
              : <Button variant="primary" disabled={busy || !confirmed || destination === undefined || roles.some(role => role === '')}
                onClick={confirm}>{t(receipt === undefined ? 'review.draft' : 'receipt.retry')}</Button>}
          </div>
        </>}
        {busy && <p className={css.muted} role="status">{t('loading')}</p>}
        {failure !== undefined && <p className={css.failure} role="alert">{failure}</p>}
      </div>}
    </div>
  </Sheet>
}
