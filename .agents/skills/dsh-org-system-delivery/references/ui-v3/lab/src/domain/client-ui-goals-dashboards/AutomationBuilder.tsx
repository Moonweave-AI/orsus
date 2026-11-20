/**
 * Sentence-style automation builder (P25, flows F1/F2): when · condition · do what · which agent · needs approval.
 * One builder serves scheduled automations (`schedule.*`) and rule automations (rules provider). Lands in `ui-schedule`
 * (`automation-rules`) and in the Automations rule editor of `client-ui-goals-dashboards`.
 */
import { useMemo, useState } from 'react'
import { Avatar, Button, Field, MemberPicker, Notice, Segmented, Select, Switch, TextArea, TextInput, cx } from '../../ds/index.ts'
import { loc, useLang, useT } from '../../i18n/index.ts'
import { composeWhen, type AutomationSpec, type DryRunResult } from '../../store/domains/work.ts'
import { useStore, usePeople } from '../../store/index.ts'
import './i18n.ts'
import css from './AutomationBuilder.module.css'

export interface BuilderValue { name: string; spec: AutomationSpec; whoId: string; needsApproval: boolean }
export const emptyBuilder = (kind: 'schedule' | 'rule', whoId: string): BuilderValue => ({
  name: '', whoId, needsApproval: kind === 'rule',
  spec: kind === 'schedule' ? { kind, trigger: 'weekdays', at: '09:00', action: '' } : { kind, trigger: 'task-review', action: '', channel: '' },
})

const SCHEDULE_TRIGGERS = ['hourly', 'daily', 'weekdays', 'weekly', 'monthly'] as const
const RULE_TRIGGERS = ['task-review', 'kr-risk', 'signal-urgent', 'run-failed', 'refund-large'] as const
const TIMES = Array.from({ length: 33 }, (_, i) => { const m = 360 + i * 30; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${m % 60 === 0 ? '00' : '30'}` })
const CHANNELS = ['', '#general', '#ops', '#product', 'Inbox']

export interface BuilderErrors { name?: string; action?: string; who?: string }
export function validateBuilder(v: BuilderValue, t: (k: string) => string): BuilderErrors {
  const e: BuilderErrors = {}
  if (!v.name.trim()) e.name = t('autoB.err.name')
  if (!v.spec.action.trim()) e.action = t('autoB.err.action')
  if (!v.whoId) e.who = t('autoB.err.who')
  return e
}

export function AutomationBuilder({ value, onChange, errors = {}, touched = false, onDryRun, dryRun, dryRunning = false, kindLocked = false }: {
  value: BuilderValue
  onChange: (v: BuilderValue) => void
  errors?: BuilderErrors
  touched?: boolean
  onDryRun: () => void
  dryRun: DryRunResult | null
  dryRunning?: boolean
  kindLocked?: boolean
}) {
  const t = useT()
  const lang = useLang()
  const people = usePeople()
  const agents = people.filter((p) => p.kind === 'agent')
  const s = value.spec
  const set = (patch: Partial<AutomationSpec>): void => { onChange({ ...value, spec: { ...s, ...patch } }) }
  const sentence = useMemo(() => loc(composeWhen(s), lang), [s, lang])
  const who = people.find((p) => p.id === value.whoId)
  const hasAgent = useStore((st) => st.c.residents.length > 0)
  void hasAgent
  const triggers = s.kind === 'schedule' ? SCHEDULE_TRIGGERS : RULE_TRIGGERS
  return (
    <div className={css.root}>
      <p className={css.sentence} aria-live="polite">
        <span className={css.eyebrow}>{t('autoB.reads')}</span>
        <span className={css.chip} data-k="when">{sentence}</span>
        {s.condition ? <> {t('autoB.if')} <span className={css.chip} data-k="if">{s.condition}</span></> : null}
        <span className={css.arrow} aria-hidden="true">→</span><span className={css.chip} data-k="who">{who && <Avatar kind="agent" name={loc(who.name, lang)} size={20} />}{who ? loc(who.name, lang) : t('autoB.pickAgent')}</span>
        {' '}<span className={css.chip} data-k="do">{s.action.trim() || t('autoB.actionPh')}</span>
        {' '}<span className={cx(css.chip)} data-k={value.needsApproval ? 'ask' : 'auto'}>{value.needsApproval ? t('autoB.asks') : t('autoB.auto')}</span>
      </p>

      <Field label={t('autoB.name')} required error={touched ? errors.name : undefined}>
        <TextInput value={value.name} placeholder={t('autoB.namePh')} onChange={(e) => { onChange({ ...value, name: e.target.value }) }} />
      </Field>
      {!kindLocked && (
        <Field label={t('autoB.type')}>
          <Segmented value={s.kind} label={t('autoB.type')} onChange={(k) => { onChange({ ...value, needsApproval: k === 'rule' ? true : value.needsApproval, spec: { ...s, kind: k, trigger: k === 'schedule' ? 'weekdays' : 'task-review', ...(k === 'schedule' ? { at: '09:00' } : {}) } }) }}
            options={[{ value: 'schedule', label: t('autoB.kind.schedule') }, { value: 'rule', label: t('autoB.kind.rule') }]} />
        </Field>
      )}

      <ol className={css.steps}>
        <li>
          <h3>{t('autoB.step.when')}</h3>
          <div className={css.row}>
            <Select aria-label={t('autoB.step.when')} value={s.trigger} onChange={(v) => { set({ trigger: v }) }} options={triggers.map((x) => ({ value: x, label: t('autoB.trigger.' + x) }))} />
            {s.kind === 'schedule' && s.trigger !== 'hourly' && <Select aria-label={t('autoB.at')} value={s.at ?? '09:00'} onChange={(v) => { set({ at: v }) }} options={TIMES.map((x) => ({ value: x, label: x }))} />}
          </div>
        </li>
        <li>
          <h3>{t('autoB.step.if')} <span className={css.opt}>{t('autoB.optional')}</span></h3>
          <TextInput aria-label={t('autoB.step.if')} value={s.condition ?? ''} placeholder={s.kind === 'rule' ? t('autoB.ifPhRule') : t('autoB.ifPhSchedule')} onChange={(e) => { const v = e.target.value; const { condition: _c, ...rest } = s; void _c; onChange({ ...value, spec: v ? { ...rest, condition: v } : rest }) }} />
        </li>
        <li>
          <h3>{t('autoB.step.do')}</h3>
          <Field label={t('autoB.action')} hideLabel error={touched ? errors.action : undefined}>
            <TextArea rows={2} value={s.action} placeholder={t('autoB.actionPh')} onChange={(e) => { set({ action: e.target.value }) }} />
          </Field>
          <div className={css.row}>
            <Select aria-label={t('autoB.channel')} value={s.channel ?? ''} onChange={(v) => { const { channel: _c, ...rest } = s; void _c; onChange({ ...value, spec: v ? { ...rest, channel: v } : rest }) }} options={CHANNELS.map((c) => ({ value: c, label: c ? t('autoB.postTo', { c }) : t('autoB.noChannel') }))} />
          </div>
        </li>
        <li>
          <h3>{t('autoB.step.who')}</h3>
          <Field label={t('autoB.agent')} hideLabel error={touched ? errors.who : undefined}>
            <MemberPicker people={agents.map((p) => ({ id: p.id, kind: p.kind, name: loc(p.name, lang), role: t('common.agent') }))} value={value.whoId} placeholder={t('autoB.pickAgent')} aria-label={t('autoB.agent')} onChange={(v) => { onChange({ ...value, whoId: v }) }} />
          </Field>
          <Switch checked={value.needsApproval} onChange={(v) => { onChange({ ...value, needsApproval: v }) }} label={t('autoB.approval')} description={t('autoB.approvalHelp')} />
        </li>
      </ol>

      <section className={css.dry} aria-live="polite">
        <div className={css.dryHead}>
          <div><h3>{t('autoB.dry.title')}</h3><p>{t('autoB.dry.body')}</p></div>
          <Button onClick={onDryRun} loading={dryRunning}>{t('autoB.dry.run')}</Button>
        </div>
        {dryRun && (
          <div className={css.result}>
            <Notice tone={dryRun.ok ? 'success' : 'warn'} title={dryRun.ok ? t('autoB.dry.ok', { n: dryRun.wouldRun }) : t('autoB.dry.warn')}>
              {dryRun.needsApproval ? t('autoB.dry.approval') : t('autoB.dry.noApproval')}
            </Notice>
            {dryRun.samples.length > 0 && <ul className={css.samples}>{dryRun.samples.map((x, i) => <li key={i}>{who && <Avatar kind="agent" name={loc(who.name, lang)} size={20} />}<span>{loc(x, lang)}</span></li>)}</ul>}
            {dryRun.warnings.map((w, i) => <p key={i} className={css.warn}>{loc(w, lang)}</p>)}
            <p className={css.muted}>{t('autoB.dry.took', { ms: dryRun.ms })}</p>
          </div>
        )}
      </section>
    </div>
  )
}
