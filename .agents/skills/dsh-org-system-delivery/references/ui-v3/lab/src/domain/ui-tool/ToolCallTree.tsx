/**
 * Tool-call group (P28): a collapsed "N tool calls" disclosure with one row per call (read, search, shell, file edit,
 * web fetch, todo). Rows expand to the real TerminalBlock (shell) and DiffBlock (edits). Lands in `ui-tool`.
 */
import { useEffect, useState } from 'react'
import { TerminalBlock } from '@prim/TerminalBlock.tsx'
import { DiffBlock } from '@prim/DiffBlock.tsx'
import { Button, IconChevronRight, IconCheckCircleFill, IconCloseCircleFill, IconGlobe, IconBot, IconRefresh, IconSearch, cx } from '../../ds/index.ts'
import { IconChecklist, IconDiff, IconFile, IconTerminal } from '../ui-conversation/icons.tsx'
import { loc, useLang, useT } from '../../i18n/index.ts'
import { fmtDuration } from '../../screens/conversation/model.ts'
import type { Hit, Tool, ToolKind } from '../../store/domains/conversation.ts'
import { useDiffLabels, useTerminalLabels } from './labels.ts'
import css from './tool.module.css'

const ICON: Record<ToolKind, (p: { size?: number }) => JSX.Element> = { read: IconFile, search: IconSearch, bash: IconTerminal, edit: IconDiff, web: IconGlobe, todo: IconChecklist, subagent: IconBot }

function Highlight({ text, q }: { text: string; q: string }) {
  const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1
  if (i < 0) return <>{text}</>
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>
}

function ToolBody({ tool, onOpenFile, onOpenDiff, onRetry }: { tool: Tool; onOpenFile?: (p: string) => void; onOpenDiff?: (p: string) => void; onRetry?: (tool: Tool) => void }) {
  const t = useT(); const lang = useLang()
  const term = useTerminalLabels(); const diffLabels = useDiffLabels()
  const pathChip = (p: string, open?: (p: string) => void) => (open ? <button type="button" className={cx(css.pathChip, css.pathBtn)} onClick={() => { open(p) }}><IconFile size={12} />{p}</button> : <span className={css.pathChip}>{p}</span>)
  return (
    <div className={css.body}>
      {tool.kind === 'read' && <>{tool.path && pathChip(tool.path, onOpenFile)}{tool.summary && <span>{loc(tool.summary, lang)}</span>}</>}
      {tool.kind === 'search' && <div className={css.hits}>{(tool.hits ?? []).map((h: Hit) => <div key={h.path + h.line} className={css.hit}><span>{h.path}:{h.line}</span><span><Highlight text={h.text} q={tool.target} /></span></div>)}</div>}
      {tool.kind === 'bash' && <TerminalBlock command={tool.command ?? tool.target} cwd="~/code/atlas" home="" output={tool.output ?? ''} running={tool.status === 'running'} runStateDot={false} {...(tool.status === 'ok' || tool.status === 'failed' ? { exitCode: tool.exit ?? 0 } : {})} maxLines={12} labels={term} />}
      {tool.kind === 'edit' && <>{tool.path && pathChip(tool.path, onOpenDiff)}<DiffBlock diffs={[{ path: tool.path ?? tool.target, oldText: tool.oldText ?? null, newText: tool.newText ?? '' }]} labels={diffLabels} maxLines={14} /></>}
      {tool.kind === 'web' && (tool.status === 'failed'
        ? <div className={css.errBox}><span>{tool.error ? loc(tool.error, lang) : t('conv.tool.failed')}</span>{onRetry && <Button size="sm" icon={<IconRefresh size={14} />} onClick={() => { onRetry(tool) }}>{t('conv.retry')}</Button>}</div>
        : <div className={css.webCard}><strong>{tool.title ?? tool.target}</strong><span>{tool.url}</span></div>)}
      {tool.kind === 'todo' && <span>{tool.summary ? loc(tool.summary, lang) : ''}</span>}
    </div>
  )
}

function Row({ tool, onOpenFile, onOpenDiff, onRetry }: { tool: Tool; onOpenFile?: (p: string) => void; onOpenDiff?: (p: string) => void; onRetry?: (tool: Tool) => void }) {
  const t = useT()
  const [open, setOpen] = useState(tool.kind === 'bash' && tool.status === 'running')
  useEffect(() => { if (tool.kind === 'bash' && tool.status === 'running') setOpen(true) }, [tool.kind, tool.status])
  const Icon = ICON[tool.kind]
  return (
    <div className={css.item} data-status={tool.status}>
      <button type="button" className={css.row} aria-expanded={open} onClick={() => { setOpen((o) => !o) }}>
        <span className={css.kindIcon} aria-hidden="true"><Icon size={14} /></span>
        <span className={css.name}>{tool.name}</span>
        <span className={css.target}>{tool.target}</span>
        {tool.add != null && <span className={css.add}>+{tool.add}</span>}
        {tool.del != null && <span className={css.del}>−{tool.del}</span>}
        <span className={css.status} role="img" aria-label={t('conv.tool.status.' + tool.status)} data-s={tool.status}>
          {tool.status === 'running' ? <span className={css.spin} /> : tool.status === 'failed' ? <IconCloseCircleFill size={14} /> : tool.status === 'ok' ? <IconCheckCircleFill size={14} /> : <span className={cx(css.dot, css.dotStop)} />}
        </span>
        {tool.status === 'stopped' ? <span className={css.dur}>{t('conv.tool.status.stopped')}</span> : tool.status !== 'running' && <span className={css.dur}>{fmtDuration(tool.ms)}</span>}
        <span className={css.chev} data-open={open ? '' : undefined}><IconChevronRight size={14} /></span>
      </button>
      <div className={css.fold} data-open={open ? '' : undefined}><div className={css.foldInner}>{open && <ToolBody tool={tool} {...(onOpenFile ? { onOpenFile } : {})} {...(onOpenDiff ? { onOpenDiff } : {})} {...(onRetry ? { onRetry } : {})} />}</div></div>
    </div>
  )
}

export function ToolCallTree({ tools, live, onOpenFile, onOpenDiff, onRetry }: { tools: Tool[]; live: boolean; onOpenFile?: (p: string) => void; onOpenDiff?: (p: string) => void; onRetry?: (tool: Tool) => void }) {
  const t = useT()
  const failed = tools.filter((x) => x.status === 'failed').length
  const [open, setOpen] = useState(live)
  const running = tools.some((x) => x.status === 'running')
  const total = tools.reduce((n, x) => n + (x.status === 'running' ? 0 : x.ms), 0)
  const add = tools.reduce((n, x) => n + (x.add ?? 0), 0)
  const del = tools.reduce((n, x) => n + (x.del ?? 0), 0)
  useEffect(() => { if (running) setOpen(true) }, [running])
  if (tools.length === 0) return null
  return (
    <div className={css.group} role="group" aria-label={t('conv.tool.group', { n: tools.length })}>
      <button type="button" className={css.head} aria-expanded={open} onClick={() => { setOpen((o) => !o) }}>
        <span className={css.headStatus} data-s={running ? 'running' : failed > 0 ? 'failed' : 'ok'}>{running ? <span className={css.spin} /> : failed > 0 ? <IconCloseCircleFill size={14} /> : <IconCheckCircleFill size={14} />}</span>
        <span className={css.count}>{t('conv.tool.group', { n: tools.length })}</span>
        {failed > 0 && <span className={css.failedTag}>{t('conv.tool.failedN', { n: failed })}</span>}
        <span className={css.headStats}>
          {(add > 0 || del > 0) && <span className={css.diffStat}><span className={css.add}>+{add}</span><span className={css.del}>−{del}</span></span>}
          {!running && <span className={css.dur}>{fmtDuration(total)}</span>}
        </span>
        <span className={css.chev} data-open={open ? '' : undefined}><IconChevronRight size={14} /></span>
      </button>
      <div className={css.fold} data-open={open ? '' : undefined}><div className={css.foldInner}><div className={css.list}>{tools.map((x) => <Row key={x.id} tool={x} {...(onOpenFile ? { onOpenFile } : {})} {...(onOpenDiff ? { onOpenDiff } : {})} {...(onRetry ? { onRetry } : {})} />)}</div></div></div>
    </div>
  )
}
