/** Preview and share an owner-authorized portable roster or single-agent file. */

import { useEffect, useState, type ReactNode } from 'react'
import { Button, writeClipboard } from '@moonweaveai/dsh-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { TypertClientRemote } from '@moonweaveai/dsh-typert-protocol'
import { templateFailure } from './failure.ts'
import type { NS } from './locales.ts'
import type { TemplateDirectory, TemplateExport } from './types.ts'
import css from './TeamTemplates.module.css'

type TemplateKind = 'bot' | 'team'

/**
 * Show the live Markdown generated from the selected directory entry.
 * @param props - directory choices, scoped initial selections, and Remote.
 * @returns the preview, clipboard action, and file download.
 */
export function TemplateExportPanel({ port, t, directory, circleId, initialResidentId }: {
  readonly port: TypertClientRemote['orgTeamTemplates']
  readonly t: TranslateNS<typeof NS>
  readonly directory: TemplateDirectory
  readonly circleId?: string | undefined
  readonly initialResidentId?: string | undefined
}): ReactNode {
  const [kind, setKind] = useState<TemplateKind>(initialResidentId === undefined ? 'team' : 'bot')
  const [chosenCircleId, setChosenCircleId] = useState(circleId ?? directory.circles[0]?.id ?? '')
  const [chosenResidentId, setChosenResidentId] = useState(initialResidentId ?? directory.residents[0]?.id ?? '')
  const [value, setValue] = useState<TemplateExport>()
  const [failure, setFailure] = useState<string>()
  const [clipboard, setClipboard] = useState<'copied' | 'failed'>()
  const selectedCircle = directory.circles.find(circle => circle.id === chosenCircleId)
  const selectedResident = directory.residents.find(resident => resident.id === chosenResidentId)
  const hasSelection = kind === 'team' ? selectedCircle !== undefined : selectedResident !== undefined

  useEffect(() => {
    const controller = new AbortController()
    const request = kind === 'team'
      ? selectedCircle === undefined ? undefined : { kind, circleId: selectedCircle.id }
      : selectedResident === undefined ? undefined : { kind, residentId: selectedResident.id }
    setValue(undefined)
    setFailure(undefined)
    setClipboard(undefined)
    if (request !== undefined) {
      void port.exportTemplate(request, controller.signal).then((result) => {
        if (controller.signal.aborted) return
        if (result.ok) setValue(result.value)
        else setFailure(templateFailure(result.error, t))
      }, () => { if (!controller.signal.aborted) setFailure(t('error.action')) })
    }
    return () => { controller.abort() }
  }, [kind, port, selectedCircle, selectedResident, t])

  return <div className={css.stack}>
    <label className={css.field}>{t('export.kind')}
      <select value={kind} onChange={(event) => { setKind(event.currentTarget.value === 'team' ? 'team' : 'bot') }}>
        <option value="team">{t('export.team')}</option>
        <option value="bot">{t('export.bot')}</option>
      </select>
    </label>
    {kind === 'team'
      ? <label className={css.field}>{t('export.circle')}
        <select value={chosenCircleId} onChange={(event) => { setChosenCircleId(event.currentTarget.value) }}>
          <option value="" disabled>{t('export.circle')}</option>
          {directory.circles.map(circle => <option key={circle.id} value={circle.id}>{circle.name}</option>)}
        </select>
      </label>
      : <label className={css.field}>{t('export.resident')}
        <select value={chosenResidentId} onChange={(event) => { setChosenResidentId(event.currentTarget.value) }}>
          <option value="" disabled>{t('export.resident')}</option>
          {directory.residents.map(resident => <option key={resident.id} value={resident.id}>{resident.name}</option>)}
        </select>
      </label>}
    <p className={css.notice}>{t('export.scope')}</p>
    {value === undefined && failure === undefined && <p role="status">{t(hasSelection ? 'loading' : 'export.empty')}</p>}
    {failure !== undefined && <p role="alert" className={css.failure}>{failure}</p>}
    {value !== undefined && <>
      <pre className={css.code} aria-label={t('markdown')} tabIndex={0}>{value.markdown}</pre>
      <div className={css.actions}>
        <Button variant="outline" onClick={() => {
          void writeClipboard(value.markdown).then((copied) => { setClipboard(copied ? 'copied' : 'failed') })
        }}>{t('export.copy', { filename: value.filename })}</Button>
        <Button variant="primary" onClick={() => { download(value) }}>{t('export.download', { filename: value.filename })}</Button>
      </div>
      {clipboard === 'copied' && <p role="status">{t('export.copied', { filename: value.filename })}</p>}
      {clipboard === 'failed' && <p role="alert" className={css.failure}>{t('export.copyError')}</p>}
    </>}
  </div>
}

function download(value: TemplateExport): void {
  const url = URL.createObjectURL(new Blob([value.markdown], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = value.filename
  link.click()
  setTimeout(() => { URL.revokeObjectURL(url) }, 0)
}
