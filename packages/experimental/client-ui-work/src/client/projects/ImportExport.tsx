/** CSV and JSON export of the shown tasks, and CSV import with row validation. */

import { useMemo, useRef, useState } from 'react'
import { Copy, Download, FileUp, TriangleAlert } from 'lucide-react'
import { ErrorBar, Dialog, PropertyPill, QuietArea, kit, Button, fromSpreadsheetText, toSpreadsheetText } from '@moonweaveai/orsus-client-ui-primitives'
import { isoOf, offsetOf } from './Dialogs.tsx'
import { discardLabels } from './Flows.tsx'
import { STATUSES } from './parts.tsx'
import { actions, storeResultError, useDo, useT, useWork, type Prio, type Task, type TaskDef } from './model.tsx'
import css from './projects.module.css'

const { cx } = kit

/** Most rows one import accepts. */
export const MAX_IMPORT = 500
const COLS = ['id', 'title', 'status', 'priority', 'assignee', 'project', 'labels', 'due'] as const
type Col = (typeof COLS)[number]
const FORMATS = ['csv', 'json'] as const
/** Example rows shown in the empty CSV field. */
const SAMPLE_CSV = ['title,status,priority,assignee,labels,due', 'Fix the footer,todo,2,atlas,bug;ui,2026-12-10'].join('\n')
const quote = (value: string) => {
  const s = toSpreadsheetText(value)
  return /[",\r\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/**
 * Parse CSV text into rows of cells, honoring quotes and doubled quotes.
 * @param src - CSV text.
 * @returns the non-empty rows.
 */
export function parseCsv(src: string): string[][] {
  const out: string[][] = []
  let row: string[] = []
  let cur = ''
  let inq = false
  for (let i = 0; i < src.length; i++) {
    const ch = src.charAt(i)
    if (inq) {
      if (ch === '"') { if (src[i + 1] === '"') { cur += '"'; i++ } else inq = false } else cur += ch
    } else if (ch === '"') inq = true
    else if (ch === ',') { row.push(cur); cur = '' } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(cur); out.push(row); row = []; cur = ''
    } else cur += ch
  }
  if (cur !== '' || row.length > 0) { row.push(cur); out.push(row) }
  return out.filter(r => r.some(c => c.trim() !== ''))
}

/**
 * Export dialog: CSV or JSON of the tasks currently shown, with the columns the member picks.
 * @param props.tasks - tasks in the current list.
 * @param props.onClose - closes the dialog.
 * @returns the dialog.
 */
export function ExportDialog({ tasks, onClose }: { tasks: readonly Task[]; onClose: () => void }) {
  const t = useT(); const work = useWork(); const push = kit.useLabToast()
  const [fmt, setFmt] = useState<'csv' | 'json'>('csv')
  const [cols, setCols] = useState<Set<Col>>(new Set(COLS))
  const [exportErr, setExportErr] = useState('')
  const cell = (x: Task, c: Col): string => ({
    // Member and project ids, not display names: two members may share a name, and the importer resolves ids first.
    // A record the Space no longer has exports empty, since no import could resolve it.
    id: x.id, title: x.title[0], status: x.status, priority: String(x.prio), assignee: work.people.find(y => y.id === x.assignee)?.id ?? '',
    project: work.projects.find(y => y.id === x.project)?.id ?? '',
    labels: x.labels.map(k => work.labels.find(y => y.id === k)?.name[0] ?? k).join(';'), due: x.due === null ? '' : isoOf(work.today, x.due),
  })[c]
  const text = useMemo(() => {
    const on = COLS.filter(c => cols.has(c))
    if (fmt === 'json') return JSON.stringify(tasks.map(x => Object.fromEntries(on.map(c => [c, cell(x, c)]))), null, 2)
    return [on.join(','), ...tasks.map(x => on.map(c => quote(cell(x, c))).join(','))].join('\n')
  // `cell` reads only `work`, which changes with `tasks`.
  }, [tasks, fmt, cols])
  const save = () => {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      setExportErr(t('exportFailed'))
      return
    }
    try {
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
      const a = document.createElement('a')
      a.href = url
      a.download = `tasks.${fmt}`
      a.click()
      if (typeof URL.revokeObjectURL === 'function') {
        window.setTimeout(() => { URL.revokeObjectURL(url) }, 1_000)
      }
    } catch (_exportErr) {
      setExportErr(t('exportFailed'))
      return
    }
    setExportErr('')
    push({ v: 'success', title: t('exportedTasks', { length: tasks.length }) })
    onClose()
  }
  const colLabel = (c: Col): string => ({
    id: t('export.col.id'),
    title: t('export.col.title'),
    status: t('status'),
    priority: t('priority'),
    assignee: t('assignee'),
    project: t('project'),
    labels: t('labels'),
    due: t('dueDate'),
  })[c]
  return (
    <Dialog title={t('exportTasks')} description={t('exportsTheTasksInThe', { length: tasks.length })} width={560} closeLabel={t('close')} onClose={onClose}
      onSubmit={() => { if (cols.size > 0 && tasks.length > 0) save() }}
      footer={<>
        <Button variant="ghost" icon={<Copy size={16} />} onClick={() => {
          void navigator.clipboard.writeText(text).then(
            () => { setExportErr(''); push({ v: 'success', title: t('copied') }) },
            () => { setExportErr(t('copyFailed')) },
          )
        }}>{t('copy2')}</Button>
        <span className={css['grow']} /><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
        <Button variant="primary" icon={<Download size={16} />} disabled={cols.size === 0 || tasks.length === 0} onClick={save}>{t('download')}</Button>
      </>}>
      {exportErr !== '' && <ErrorBar onDismiss={() => { setExportErr('') }}>{exportErr}</ErrorBar>}
      <kit.SettingRow label={t('format')} control={<kit.Segmented aria-label={t('format')} value={fmt} onChange={setFmt} items={FORMATS.map(id => ({ id, label: id.toUpperCase() }))} />} />
      <kit.SettingRow layout="stacked" label={t('columns')} control={
        <div className={cx(css['row'], css['pj-wrap'], css['gap2'])} role="group" aria-label={t('columns')}>
          {COLS.map((c) => {
            const label = colLabel(c)
            return (
              <PropertyPill key={c} label={label} active={cols.has(c)} aria-pressed={cols.has(c)}
                onClick={() => { const n = new Set(cols); if (n.has(c)) n.delete(c); else n.add(c); setCols(n) }}>{label}</PropertyPill>
            )
          })}
        </div>
      } />
      {cols.size === 0 && <p className={cx(css['t-caption'], css['pj-perr'])} role="alert"><TriangleAlert size={12} />{t('pickAtLeastOneColumn')}</p>}
      {tasks.length === 0
        ? <p className={cx(css['t-ui-reg'], css['c3'])}>{t('noTasksInTheCurrent')}</p>
        : <pre className={cx(css['pj-pre'], css['mono'])} aria-label={t('preview')}>{text.split('\n').slice(0, 6).join('\n')}{tasks.length > 5 ? '\n…' : ''}</pre>}
    </Dialog>
  )
}

interface ImportRow { line: number; title: string; def: TaskDef; errors: string[]; dupe: boolean; labels: string[] }

/**
 * Import dialog: paste or open a CSV (title required), review row errors and duplicates, then import.
 * @param props.onClose - closes the dialog.
 * @returns the dialog.
 */
export function ImportDialog({ onClose }: { onClose: () => void }) {
  const t = useT(); const d = useDo(); const work = useWork(); const push = kit.useLabToast()
  const [src, setSrc] = useState('')
  const [skipDupes, setSkipDupes] = useState(true)
  const [mkLabels, setMkLabels] = useState(true)
  const file = useRef<HTMLInputElement>(null)
  const [fileErr, setFileErr] = useState('')
  const projects = work.projects.filter(p => p.status === 'active')
  const parsed = useMemo(() => {
    if (src.trim() === '') return null
    const rows = parseCsv(src)
    const head = (rows[0] ?? []).map(h => h.trim().toLowerCase())
    const ti = head.indexOf('title')
    if (ti < 0) return { fatal: t('theFirstRowNeedsA') }
    const g = (r: string[], n: string): string => (head.indexOf(n) >= 0 ? fromSpreadsheetText((r[head.indexOf(n)] ?? '').trim()) : '')
    const list = rows.slice(1).map((r, i): ImportRow => {
      const errors: string[] = []
      const def: TaskDef = {}
      const title = fromSpreadsheetText((r[ti] ?? '').trim())
      if (title === '') errors.push(t('emptyTitle'))
      const s = g(r, 'status')
      if (s !== '') {
        const m = STATUSES.find(k => k === s.toLowerCase() || t(`status.${k}`).toLowerCase() === s.toLowerCase())
        if (m === undefined || m === 'done' || m === 'canceled') errors.push(t('statusCannotBeImported', { s })); else def.status = m
      }
      const p = g(r, 'priority')
      if (p !== '') { const n = Number(p); if (![0, 1, 2, 3, 4].includes(n)) errors.push(t('priorityMustBeTo', { p })); else def.prio = n as Prio }
      const a = g(r, 'assignee')
      if (a !== '') { const key = a.toLowerCase(); const m = work.people.find(x => x.id.toLowerCase() === key) ?? work.people.find(x => x.name[0].toLowerCase() === key); if (m === undefined) errors.push(t('unknownAssignee', { a })); else def.assignee = m.id }
      const pr = g(r, 'project')
      if (pr !== '') { const m = projects.find(x => x.id === pr) ?? projects.find(x => x.name[0].toLowerCase() === pr.toLowerCase()); if (m === undefined) errors.push(t('unknownProject', { pr })); else def.project = m.id }
      const due = g(r, 'due')
      if (due !== '') { if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due))) errors.push(t('dateMustBeYyyyMm', { d: due })); else def.due = offsetOf(work.today, due) }
      return { line: i + 2, title, def, errors, labels: g(r, 'labels').split(';').map(x => x.trim()).filter(x => x !== ''), dupe: title !== '' && work.tasks.some(x => x.title[0].toLowerCase() === title.toLowerCase()) }
    })
    return { list }
  }, [src, work, projects, t])
  const list: ImportRow[] = parsed !== null && 'list' in parsed ? parsed.list : []
  const good = list.filter(r => r.errors.length === 0 && !(skipDupes && r.dupe))
  const known = (n: string) => work.labels.find(x => x.name[0].toLowerCase() === n.toLowerCase())
  const missing = [...new Set(list.flatMap(r => r.labels).filter(n => known(n) === undefined))]
  const tooMany = list.length > MAX_IMPORT
  const [importing, setImporting] = useState(false)
  const run = async () => {
    if (importing || good.length === 0) return
    setImporting(true)
    setFileErr('')
    try {
      const made: Record<string, string> = {}
      if (mkLabels) {
        for (const n of missing) {
          const r = await d.act(() => actions['label.create']({ name: n }))
          if (r.ok && typeof r.value === 'string') made[n] = r.value
        }
      }
      const idOf = (n: string) => known(n)?.id ?? made[n]
      const labelsOf = (r: ImportRow): string[] => r.labels.map(idOf).filter((x): x is string => x !== undefined)
      const results = await Promise.all(good.map(r => d.create(r.title, { ...r.def, labels: labelsOf(r) }, { quiet: true })))
      const imported = results.filter(r => r.ok).length
      const failedCount = results.length - imported
      if (imported === 0) {
        const firstFail = results.find((r): r is Exclude<typeof r, { ok: true }> => !r.ok)
        if (firstFail !== undefined) setFileErr(storeResultError(firstFail, t))
        return
      }
      if (failedCount === 0) {
        push({ v: 'success', title: t('importedTasks', { length: imported }) })
      } else {
        push({ v: 'warning', title: t('importedTasksPartial', { ok: imported, failed: failedCount }) })
      }
      onClose()
    } finally {
      setImporting(false)
    }
  }
  return (
    <Dialog title={t('importTasks')} description={t('csvWithAHeaderRow', { MAX_IMPORT })} width={680} closeLabel={t('close')} onClose={onClose} dirty={src.trim() !== ''} discard={discardLabels(t)}
      onSubmit={() => { if (good.length > 0 && !tooMany && !importing) void run() }}
      footer={<>
        <span className={cx(css['t-caption'], css['c3'], css['grow'], css['tnum'])}>{parsed !== null && 'list' in parsed ? t('readyWithErrorsDuplicates', { length: good.length, p2: list.filter(r => r.errors.length > 0).length, p3: list.filter(r => r.dupe).length }) : ''}</span>
        <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
        <Button variant="primary" disabled={good.length === 0 || tooMany || importing} onClick={() => { void run() }}>{t('importTasks2', { length: good.length })}</Button>
      </>}>
      <div className={cx(css['row'], css['gap2'])}>
        <Button variant="secondary" size="sm" icon={<FileUp size={16} />} onClick={() => { file.current?.click() }}>{t('chooseACsvFile')}</Button>
        <input ref={file} type="file" accept=".csv,text/csv" hidden onChange={(e) => {
          const f = e.target.files?.[0]
          if (f === undefined) return
          if (f.size > 2_000_000) { setFileErr(t('theFileIsOverMb')); return }
          setFileErr('')
          void f.text().then(setSrc, () => { setFileErr(t('attachmentReadFailed')) })
        }} />
        <span className={cx(css['t-caption'], css['c3'])}>{t('orPasteBelow')}</span>
      </div>
      {fileErr !== '' && <ErrorBar onDismiss={() => { setFileErr('') }}>{fileErr}</ErrorBar>}
      <QuietArea autoFocus value={src} onChange={setSrc} rows={6} maxRows={12} label={t('csvContent')} placeholder={SAMPLE_CSV} />
      {parsed !== null && 'fatal' in parsed && <ErrorBar>{parsed.fatal}</ErrorBar>}
      {tooMany && <p className={cx(css['t-caption'], css['pj-perr'])} role="alert"><TriangleAlert size={12} />{t('atMostRowsPerImport', { MAX_IMPORT, length: list.length })}</p>}
      {list.some(r => r.errors.length > 0) && (
        <ul className={cx(css['pj-errlist'], css['t-caption'])} aria-label={t('errors')}>
          {list.filter(r => r.errors.length > 0).slice(0, 5).map(r => <li key={r.line}>{t('row', { line: r.line })}{r.errors.join('; ')}</li>)}
        </ul>
      )}
      {list.length > 0 && (
        <>
          <kit.SettingRow label={t('skipRowsWhoseTitleAlready')} control={<kit.Switch size="sm" checked={skipDupes} onChange={setSkipDupes} label={t('skipRowsWhoseTitleAlready')} />} />
          {missing.length > 0 && <kit.SettingRow label={t('createMissingLabels')} desc={missing.join(', ')} control={<kit.Switch size="sm" checked={mkLabels} onChange={setMkLabels} label={t('createMissingLabels')} />} />}
        </>
      )}
    </Dialog>
  )
}
