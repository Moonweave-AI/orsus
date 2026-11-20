/**
 * Ask mode of the command palette (D7): a question gets an answer with cited sources, which can be saved as a page
 * or turned into a task. The conversation survives closing the palette until "New conversation".
 */
import { useEffect, useState } from 'react'
import { IconFile } from '../../app/_pending/icons.tsx'
import { Button, IconArrowRight, IconCheckCircle, IconCopy, IconRefresh, Illustration, Notice, cx, toast } from '../../ds/index.ts'
import { actions, isRemoteError, type Text } from '../../store/index.ts'
import { loc, useLang, useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { AssistantTurn, UserMessage, type Speaker } from '../../domain/ui-chat/ChatView.tsx'
import type { AskResult, AskSource } from '../../store/domains/personal.ts'
import './i18n.ts'
import css from './ask.module.css'

interface Entry { id: number; q: string; status: 'loading' | 'done' | 'error'; result?: AskResult; error?: 'offline' | 'forbidden' | 'generic'; pageId?: string; taskKey?: string; taskId?: string; saving?: boolean }
let thread: Entry[] = []
let seq = 0

export interface AskModeProps { query: string; setQuery: (q: string) => void; close: () => void }

const ASKER: Speaker = { id: 'ask', name: 'Cantilune', kind: 'agent' }
const SRC_ICON: Record<AskSource['type'], string> = { page: 'source.page', task: 'source.task', story: 'source.story' }

function Answer({ text, onCite }: { text: string; onCite: (n: number) => void }) {
  const parts = text.split(/(\[\d\])/g)
  return <p className={css.answer}>{parts.map((p, i) => { const m = /^\[(\d)\]$/.exec(p); return m ? <button key={i} type="button" className={css.cite} onClick={() => { onCite(Number(m[1])) }} aria-label={`[${m[1] ?? ''}]`}>{m[1]}</button> : p })}</p>
}

export function AskMode({ query, setQuery, close }: AskModeProps) {
  const t = useT()
  const lang = useLang()
  const [entries, setEntries] = useState<Entry[]>(thread)
  const commit = (next: Entry[]): void => { thread = next; setEntries(next) }
  const patch = (id: number, p: Partial<Entry>): void => { thread = thread.map((e) => (e.id === id ? { ...e, ...p } : e)); setEntries(thread) }

  const run = (q: string, replace?: number): void => {
    const text = q.trim()
    if (!text) return
    const id = replace ?? ++seq
    if (replace != null) patch(id, { status: 'loading' }); else commit([...thread, { id, q: text, status: 'loading' }])
    setQuery('')
    actions.knowledgeExt.ask(text).then((result) => { patch(id, { status: 'done', result }) }).catch((e: unknown) => { patch(id, { status: 'error', error: isRemoteError(e) && (e.kind === 'offline' || e.kind === 'forbidden') ? e.kind : 'generic' }) })
  }
  useEffect(() => {
    const h = (e: KeyboardEvent): void => { if (e.key === 'Enter' && !e.isComposing && !e.shiftKey && query.trim()) { e.preventDefault(); run(query) } }
    window.addEventListener('keydown', h)
    return () => { window.removeEventListener('keydown', h) }
  })
  useEffect(() => { document.querySelector('[data-ask-end]')?.scrollIntoView({ block: 'end' }) }, [entries])

  const answerText = (r: AskResult): Text => r.answer ?? ''
  const save = async (e: Entry): Promise<void> => {
    if (!e.result?.answer) return
    patch(e.id, { saving: true })
    try {
      const page = await actions.knowledgePage.saveAsPage(e.q, e.result.answer)
      patch(e.id, { pageId: page.id, saving: false })
      toast({ title: t('ask.saved'), tone: 'success', action: { label: t('ask.openPage'), onClick: () => { close(); navigate(`/space/page/${page.id}`) } } })
    } catch (err) { patch(e.id, { saving: false }); toast({ title: t('ask.saveFailed'), tone: 'danger', action: { label: t('ask.retry'), onClick: () => { void save(e) } } }); void err }
  }
  const makeTask = async (e: Entry): Promise<void> => {
    try {
      const task = await actions.knowledgeExt.makeTask(e.q, answerText(e.result as AskResult))
      patch(e.id, { taskKey: task.key, taskId: task.id })
      toast({ title: t('ask.taskMade', { key: task.key }), tone: 'success', action: { label: t('ask.taskOpen'), onClick: () => { close(); navigate(`/work/task/${task.id}`) } } })
    } catch (err) { toast({ title: t('ask.saveFailed'), tone: 'danger' }); void err }
  }
  const copy = (e: Entry): void => {
    const text = loc(answerText(e.result as AskResult), lang)
    void navigator.clipboard?.writeText(text).then(() => { toast({ title: t('ask.copied'), tone: 'info' }) }, () => { /* clipboard unavailable in this context */ })
  }

  if (entries.length === 0) {
    return (
      <div className={css.root}>
        <div className={css.intro}>
          <Illustration variant="signals" size={96} />
          <h3>{t('ask.empty.title')}</h3>
          <p>{t('ask.empty.body')}</p>
          <p className={css.try}>{t('ask.try')}</p>
          <div className={css.examples}>{(['ex1', 'ex2', 'ex3'] as const).map((k) => <button key={k} type="button" onClick={() => { run(t(`ask.${k}`)) }}>{t(`ask.${k}`)}<IconArrowRight size={12} /></button>)}</div>
          {query.trim() && <p className={css.hint}>{t('ask.hint')}</p>}
        </div>
      </div>
    )
  }
  return (
    <div className={css.root}>
      <div className={css.thread}>
        {entries.map((e) => (
          <article key={e.id} className={css.entry}>
            <UserMessage text={e.q} />
            <AssistantTurn speaker={ASKER}>
            {e.status === 'loading' && <div className={css.sheen} role="status" aria-busy="true" aria-label={t('ask.asking')}><i /><i /><i /><span>{t('ask.asking')}</span></div>}
            {e.status === 'error' && <Notice tone={e.error === 'generic' ? 'danger' : 'warn'} title={t('ask.error.title')} action={<Button size="sm" icon={<IconRefresh size={14} />} onClick={() => { run(e.q, e.id) }}>{t('ask.retry')}</Button>}>{t(`ask.error.${e.error ?? 'generic'}`)}</Notice>}
            {e.status === 'done' && e.result && (e.result.answer ? (
              <>
                <Answer text={loc(e.result.answer, lang)} onCite={(n) => { document.querySelector(`[data-src="${e.id}-${n}"]`)?.scrollIntoView({ block: 'nearest' }) }} />
                <details className={css.srcWrap}>
                <summary className={css.srcSum}>{t('ask.sources')} · {e.result.sources.length}</summary>
                <ol className={css.sources} aria-label={t('ask.sources')}>
                  {e.result.sources.map((s, i) => (
                    <li key={s.id} data-src={`${e.id}-${i + 1}`}>
                      <button type="button" onClick={() => { close(); navigate(s.route) }}>
                        <span className={css.num}>{i + 1}</span>
                        <span className={css.srcMain}><span className={css.srcTitle}><IconFile size={12} />{loc(s.title, lang)}<span className={css.srcKind}>{t(`ask.${SRC_ICON[s.type]}`)}</span></span><span className={css.srcSnip}>{loc(s.snippet, lang)}</span></span>
                      </button>
                    </li>
                  ))}
                </ol>
                </details>
                <div className={css.actions}>
                  {e.pageId ? <Button size="sm" variant="ghost" icon={<IconCheckCircle size={14} />} onClick={() => { close(); navigate(`/space/page/${e.pageId ?? ''}`) }}>{t('ask.openPage')}</Button> : <Button size="sm" variant="ghost" loading={e.saving ?? false} onClick={() => { void save(e) }}>{t('ask.save')}</Button>}
                  {e.taskKey ? <Button size="sm" variant="ghost" icon={<IconCheckCircle size={14} />} onClick={() => { close(); navigate(`/work/task/${e.taskId ?? ''}`) }}>{e.taskKey}</Button> : <Button size="sm" variant="ghost" onClick={() => { void makeTask(e) }}>{t('ask.makeTask')}</Button>}
                  <Button size="sm" variant="ghost" iconOnly aria-label={t('ask.copy')} title={t('ask.copy')} icon={<IconCopy size={14} />} onClick={() => { copy(e) }} />
                </div>
              </>
            ) : (
              <div className={css.none}><strong>{t('ask.none.title')}</strong><span>{t('ask.none.body')}</span><div className={css.actions}><Button size="sm" onClick={() => { void actions.knowledgeExt.makeTask(e.q, '').then((task) => { patch(e.id, { taskKey: task.key, taskId: task.id }); toast({ title: t('ask.taskMade', { key: task.key }), tone: 'success' }) }) }}>{t('ask.makeTask')}</Button></div></div>
            ))}
            </AssistantTurn>
          </article>
        ))}
        <div data-ask-end />
      </div>
      <div className={css.foot}><span className={cx(css.hint, query.trim() && css.hintOn)}>{query.trim() ? t('ask.hint') : t('ask.followUp')}</span><Button size="sm" variant="ghost" onClick={() => { commit([]) }}>{t('ask.clear')}</Button></div>
    </div>
  )
}
