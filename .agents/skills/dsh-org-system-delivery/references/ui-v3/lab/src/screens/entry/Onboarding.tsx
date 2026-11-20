/** In-app desktop onboarding (welcome, credit, purpose, process, done) as a split layout, plus the first-run checklist. */
import { Button, Card, IconBriefcase, IconCheck, IconChat, IconCheckCircle, IconSparkle, IconShield, IconTarget, IconUsers, IconZap, Notice, ProgressRing, RadioGroup, toast } from '../../ds/index.ts'
import { useFormat, useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { Page } from '../../app/Page.tsx'
import type { ScreenProps } from '../../app/registry.ts'
import { actions, useStore } from '../../store/index.ts'
import { useEntry, type OnboardingStep, type ProcessLevel, type Purpose } from '../../store/domains/entry.ts'
import { Head, SplitLayout } from './parts.tsx'
import './i18n.ts'
import css from './entry.module.css'

const STEPS: OnboardingStep[] = ['welcome', 'credit', 'purpose', 'process', 'done']

export function OnboardingScreen({ query }: ScreenProps) {
  const t = useT()
  const f = useFormat()
  const acc = useStore((s) => s.account)
  const ob = useEntry((s) => s.onboarding)
  const acked = useEntry((s) => s.bonusAcked)
  const providers = useEntry((s) => s.providers)
  const raw = query.get('step') as OnboardingStep | null
  const step: OnboardingStep = raw && STEPS.includes(raw) ? raw : ob.step
  const idx = STEPS.indexOf(step)
  const go = (s: OnboardingStep): void => { actions.entry.setOnboarding({ step: s }); navigate(`/entry/onboarding?step=${s}`) }
  const own = providers.find((p) => p.id === 'prov-own')
  const name = acc?.name.split(' ')[0] ?? t('common.you')
  const canNext = step === 'purpose' ? ob.purpose !== null : step === 'process' ? ob.process !== null : true
  const finish = (): void => { actions.entry.setOnboarding({ completed: true }); navigate('/entry/first-run') }
  const claim = (): void => { void actions.accountFlow.ackBonusNotified().then(() => { toast({ title: t('entry.ob.creditClaimed'), tone: 'success' }) }) }
  const steps = STEPS.map((s) => ({ id: s, label: t(`entry.ob.step.${s}`) }))
  return (
    <SplitLayout steps={steps} current={idx} pitchTitle={t('entry.ob.panelTitle')} pitchBody={t('entry.ob.panelBody')} wide>
      <div className={css.stepBadge}>{t('entry.ob.stepOf', { n: idx + 1, total: STEPS.length })}</div>
      {step === 'welcome' && (
        <>
          <Head title={t('entry.ob.welcomeTitle', { name })} sub={t('entry.ob.welcomeSub')} />
          <div className={css.cards3}>
            {[{ i: <IconTarget size={18} />, k: 'w1' }, { i: <IconUsers size={18} />, k: 'w2' }, { i: <IconShield size={18} />, k: 'w3' }].map((x) => (
              <div key={x.k} className={css.feature}><span className={css.choiceIcon}>{x.i}</span><div><h3>{t(`entry.ob.${x.k}t`)}</h3><p>{t(`entry.ob.${x.k}b`)}</p></div></div>
            ))}
          </div>
        </>
      )}
      {step === 'credit' && (ob.usingOwnKey ? (
        <>
          <Head title={t('entry.ob.keyTitle')} sub={t('entry.ob.keySub')} />
          <Card><div className={css.stat}><span>{t('entry.ob.keyRow')}</span><b>{own ? `${own.name} · ${own.models.find((m) => m.id === own.defaultModelId)?.label ?? ''}` : t('entry.ob.keyNone')}</b></div></Card>
        </>
      ) : (
        <>
          <Head title={t('entry.ob.creditTitle')} sub={t('entry.ob.creditSub')} />
          <Card>
            <div className={css.profileHead}><ProgressRing value={100} size={56} tone="success" label={t('entry.ob.creditAmount')}><IconCheck size={18} /></ProgressRing><div><div className={css.stepBadge}>{t('entry.ob.creditAmount')}</div><div className={css.kpi}>{f.money(acked ? 7 : 5)}</div></div></div>
          </Card>
          <Notice tone={acked ? 'success' : 'info'} title={t('entry.ob.creditBonus')} action={<Button size="sm" variant="accent" disabled={acked} icon={acked ? <IconCheck size={14} /> : <IconSparkle size={14} />} onClick={claim}>{acked ? t('entry.ob.creditClaimed') : t('entry.ob.creditClaim')}</Button>}>{t('entry.ob.creditBonusBody')}</Notice>
          <p className={css.legal}>{t('entry.ob.creditTopUp')}</p>
        </>
      ))}
      {step === 'purpose' && (
        <>
          <Head title={t('entry.ob.purposeTitle')} sub={t('entry.ob.purposeSub')} />
          <RadioGroup name="purpose" label={t('entry.ob.purposeTitle')} appearance="card" value={ob.purpose ?? ''} onChange={(v) => { actions.entry.setOnboarding({ purpose: v as Purpose }) }}
            options={(['office', 'development', 'both'] as const).map((p) => ({ value: p, label: t(`entry.ob.purpose.${p}`), description: t(`entry.ob.purpose.${p}Body`), icon: p === 'office' ? <IconBriefcase size={16} /> : p === 'development' ? <IconZap size={16} /> : <IconSparkle size={16} /> }))} />
        </>
      )}
      {step === 'process' && (
        <>
          <Head title={t('entry.ob.processTitle')} sub={t('entry.ob.processSub')} />
          <RadioGroup name="process" label={t('entry.ob.processTitle')} appearance="card" value={ob.process ?? ''} onChange={(v) => { actions.entry.setOnboarding({ process: v as ProcessLevel }) }}
            options={(['compact', 'standard', 'detailed'] as const).map((p) => ({ value: p, label: t(`entry.ob.process.${p}`), description: t(`entry.ob.process.${p}Body`), icon: <IconChat size={16} /> }))} />
        </>
      )}
      {step === 'done' && (
        <>
          <Head title={t('entry.ob.doneTitle')} sub={t('entry.ob.doneSub')}><IconCheckCircle size={32} /></Head>
          <Card>
            <div className={css.stat}><span>{t('entry.ob.summaryPurpose')}</span><b>{ob.purpose ? t(`entry.ob.purpose.${ob.purpose}`) : t('entry.ob.notSet')}</b></div>
            <div className={css.stat}><span>{t('entry.ob.summaryProcess')}</span><b>{ob.process ? t(`entry.ob.process.${ob.process}`) : t('entry.ob.notSet')}</b></div>
            <div className={css.stat}><span>{ob.usingOwnKey ? t('entry.ob.summaryKey') : t('entry.ob.summaryCredit')}</span><b>{ob.usingOwnKey ? (own?.models.find((m) => m.id === own.defaultModelId)?.label ?? t('entry.ob.notSet')) : f.money(acked ? 7 : 5)}</b></div>
          </Card>
        </>
      )}
      <div className={css.nav}>
        {idx > 0 ? <Button variant="ghost" onClick={() => { go(STEPS[idx - 1] ?? 'welcome') }}>{t('entry.ob.back')}</Button> : <Button variant="ghost" onClick={finish}>{t('entry.ob.skip')}</Button>}
        {step === 'done' ? <Button variant="accent" size="lg" onClick={finish}>{t('entry.ob.goHome')}</Button> : <Button variant="primary" size="lg" disabled={!canNext} onClick={() => { go(STEPS[idx + 1] ?? 'done') }}>{t('entry.ob.next')}</Button>}
      </div>
    </SplitLayout>
  )
}

const ITEMS: { id: string; route: string; auto?: (s: { spaces: number; members: number; residents: number; sessions: number }) => boolean }[] = [
  { id: 'space', route: '/space/new', auto: (s) => s.spaces > 0 }, { id: 'invite', route: '/members', auto: (s) => s.members > 1 }, { id: 'agent', route: '/workforce', auto: (s) => s.residents > 0 },
  { id: 'session', route: '/session/new', auto: (s) => s.sessions > 0 }, { id: 'model', route: '/settings/models' },
]

/** First-run checklist (P36). Embeddable on Home: `<FirstRunChecklist />`. Hides itself after dismissal with an undo toast. */
export function FirstRunChecklist() {
  const t = useT()
  const cl = useEntry((s) => s.checklist)
  const counts = useStore((s) => ({ spaces: s.c.spaces.length, members: s.c.members.length, residents: s.c.residents.length, sessions: s.c.sessions.length }))
  if (cl.dismissed) return null
  const done = (id: string, auto?: (c: typeof counts) => boolean): boolean => cl.done.includes(id) || (auto?.(counts) ?? false)
  const n = ITEMS.filter((i) => done(i.id, i.auto)).length
  const dismiss = (): void => {
    actions.entry.setChecklist({ dismissed: true })
    toast({ title: t('entry.cl.dismissed'), tone: 'info', durationMs: 8000, action: { label: t('common.undo'), onClick: () => { actions.entry.setChecklist({ dismissed: false }) } } })
  }
  return (
    <section className={css.checklist} aria-label={t('entry.cl.title')}>
      <div className={css.clHead}><ProgressRing value={(n / ITEMS.length) * 100} size={32} stroke={3} label={t('entry.cl.progress', { done: n, total: ITEMS.length })} /><div className={css.clText}><h2>{t('entry.cl.title')}</h2><span>{t('entry.cl.progress', { done: n, total: ITEMS.length })}</span></div><span className={css.grow} /><Button variant="ghost" size="sm" onClick={dismiss}>{t('entry.cl.dismiss')}</Button></div>
      {ITEMS.map((i) => {
        const d = done(i.id, i.auto)
        return (
          <div key={i.id} className={css.clItem} data-done={d || undefined}>
            <span className={css.clCheck}><IconCheck size={12} /></span>
            <span className={css.clText}><b>{t(`entry.cl.${i.id}`)}</b><span>{t(`entry.cl.${i.id}Body`)}</span></span>
            {d ? <span className={css.stepBadge}>{t('entry.cl.done')}</span> : <Button size="sm" onClick={() => { actions.entry.markChecklist(i.id, true); navigate(i.route) }}>{t('entry.cl.go')}</Button>}
          </div>
        )
      })}
    </section>
  )
}

export function FirstRunScreen() {
  const t = useT()
  const acc = useStore((s) => s.account)
  const dismissed = useEntry((s) => s.checklist.dismissed)
  return (
    <Page title={t('entry.cl.homeTitle', { name: acc?.name.split(' ')[0] ?? t('common.you') })} subtitle={t('entry.cl.homeSub')} width="content"
      actions={dismissed ? <Button onClick={() => { actions.entry.setChecklist({ dismissed: false }) }}>{t('entry.cl.show')}</Button> : undefined}>
      <FirstRunChecklist />
      <Notice tone="info">{t('entry.cl.homeNote')}</Notice>
    </Page>
  )
}
