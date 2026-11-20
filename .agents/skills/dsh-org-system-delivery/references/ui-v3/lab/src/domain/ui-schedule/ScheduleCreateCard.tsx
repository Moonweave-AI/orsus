/**
 * ScheduleCreateCard: the `schedule_create` tool card. An automation drafted in conversation with its name, trigger, action,
 * agent and approval policy; Enable creates it, Discard drops it. Lands in `ui-schedule` (native `ScheduleCreateCard`).
 */
import { useState } from 'react'
import { Avatar, Button, IconZap, IconPlay, Switch, TextInput } from '../../ds/index.ts'
import { Tile } from '../ui-conversation/Tile.tsx'
import { loc, useLang, useT } from '../../i18n/index.ts'
import { usePeople } from '../../store/index.ts'
import type { ScheduleDraft } from '../../store/domains/conversation.ts'
import '../../screens/conversation/i18nV5.ts'
import css from './schedule.module.css'

export function ScheduleCreateCard({ draft, onDecide, onOpen }: { draft: ScheduleDraft; onDecide?: (ok: boolean, edited?: Partial<ScheduleDraft>) => void; onOpen?: () => void }) {
  const t = useT(); const lang = useLang()
  const who = usePeople().find((p) => p.id === draft.whoId)
  const [name, setName] = useState(loc(draft.name, lang))
  const [ask, setAsk] = useState(draft.needsApproval)
  const open = draft.state === 'draft'
  return (
    <div className={css.card} role="group" aria-label={t('conv.sched.eyebrow.' + draft.kind)} data-state={draft.state}>
      <div className={css.head}>
        <Tile hue={draft.kind === 'rule' ? 'amber' : 'teal'} size={32}>{draft.kind === 'rule' ? <IconZap size={16} /> : <IconPlay size={16} />}</Tile>
        <div className={css.headText}><p className={css.eyebrow}>{t('conv.sched.eyebrow.' + draft.kind)}</p>
          {open ? <TextInput aria-label={t('conv.sched.name')} value={name} onChange={(e) => { setName(e.target.value) }} /> : <h3 className={css.title}>{loc(draft.name, lang)}</h3>}</div>
      </div>
      <dl className={css.props}>
        <div><dt>{t('conv.sched.when')}</dt><dd>{loc(draft.when, lang)}</dd></div>
        <div><dt>{t('conv.sched.what')}</dt><dd>{loc(draft.what, lang)}</dd></div>
        <div><dt>{t('conv.sched.who')}</dt><dd>{who ? <span className={css.who}><Avatar kind={who.kind} name={loc(who.name, lang)} size={20} />{loc(who.name, lang)}</span> : '—'}</dd></div>
        <div><dt>{t('conv.sched.approval')}</dt><dd>{open ? <Switch label={t('conv.sched.approval')} hideLabel checked={ask} onChange={setAsk} /> : t(draft.needsApproval ? 'conv.sched.askFirst' : 'conv.sched.auto')}</dd></div>
      </dl>
      {open && onDecide && <div className={css.foot}><Button variant="ghost" onClick={() => { onDecide(false) }}>{t('conv.sched.discard')}</Button><Button variant="accent" onClick={() => { onDecide(true, { name: name === loc(draft.name, lang) ? draft.name : name, needsApproval: ask }) }}>{t('conv.sched.enable')}</Button></div>}
      {!open && <div className={css.foot}><span className={css.state} data-state={draft.state}>{t('conv.sched.state.' + draft.state)}</span>{onOpen && draft.state === 'enabled' && <Button variant="ghost" size="sm" onClick={onOpen}>{t('conv.sched.open')}</Button>}</div>}
    </div>
  )
}
