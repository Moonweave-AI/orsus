/** Shared entry pieces: split layout (P36), password field with show/hide, strength meter, error mapping. */
import { useState, type ReactNode } from 'react'
import { Avatar, AvatarStack, Button, Field, IconCheck, IconClose, IconEye, IconShield, IconSparkle, Notice, ProgressBar, Stepper, TextInput, cx, type Step } from '../../ds/index.ts'
import { shared } from '../../shared.ts'
import { useLang, useT } from '../../i18n/index.ts'
import { passwordStrength, errorCode } from '../../store/domains/entry.ts'
import css from './entry.module.css'

export function Wordmark() {
  const t = useT()
  return <div className={css.logoRow}><span className={css.logo} aria-hidden="true">C</span><span className={css.wordmark}>{t('shell.brand')}</span></div>
}

export function LangToggle() {
  const lang = useLang()
  const t = useT()
  return <Button variant="ghost" size="sm" aria-label={t('entry.language')} onClick={() => { shared.prefs.set({ lang: lang === 'zh' ? 'en' : 'zh' }) }}>{lang === 'zh' ? 'English' : '中文'}</Button>
}

/** Brand marks for OAuth buttons (Google keeps its four colours; GitHub and Apple follow the text colour). */
export function BrandMark({ id, size = 18 }: { id: 'google' | 'github' | 'apple'; size?: number }) {
  if (id === 'google') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <path fill="#4285F4" d="M22.5 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h5.9a5.05 5.05 0 0 1-2.19 3.31v2.75h3.54c2.07-1.91 3.25-4.72 3.25-8.09Z" />
        <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.54-2.75c-.98.66-2.24 1.05-3.74 1.05-2.87 0-5.3-1.94-6.17-4.55H2.17v2.84A11 11 0 0 0 12 23Z" />
        <path fill="#FBBC05" d="M5.83 14.09a6.6 6.6 0 0 1 0-4.18V7.07H2.17a11 11 0 0 0 0 9.86l3.66-2.84Z" />
        <path fill="#EA4335" d="M12 5.36c1.62 0 3.07.56 4.21 1.65l3.15-3.15C17.45 2.09 14.97 1 12 1A11 11 0 0 0 2.17 7.07l3.66 2.84C6.7 7.3 9.13 5.36 12 5.36Z" />
      </svg>
    )
  }
  if (id === 'github') {
    return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.37-3.87-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.25.45-2.28 1.19-3.08-.12-.29-.52-1.46.11-3.04 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.76 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.58.23 2.75.11 3.04.74.8 1.19 1.83 1.19 3.08 0 4.41-2.69 5.38-5.25 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z" /></svg>
  }
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M16.37 12.6c-.03-2.7 2.2-4 2.3-4.07-1.25-1.83-3.2-2.08-3.9-2.1-1.66-.17-3.24.98-4.08.98-.84 0-2.14-.96-3.52-.93-1.81.03-3.48 1.05-4.41 2.67-1.88 3.26-.48 8.1 1.35 10.75.9 1.3 1.97 2.76 3.37 2.7 1.35-.05 1.86-.87 3.5-.87 1.63 0 2.09.87 3.52.84 1.46-.02 2.38-1.32 3.27-2.63 1.03-1.51 1.45-2.97 1.48-3.05-.03-.01-2.84-1.09-2.88-4.29ZM13.7 4.67c.75-.9 1.25-2.16 1.11-3.41-1.07.04-2.37.71-3.14 1.61-.69.8-1.29 2.08-1.13 3.31 1.2.09 2.41-.61 3.16-1.51Z" /></svg>
}

/** Orbit lines and stars drawn behind the brand panel content. */
function Orbits() {
  return (
    <svg className={css.orbits} viewBox="0 0 400 640" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <g fill="none" stroke="rgb(255 255 255 / 0.14)" strokeWidth="1">
        <circle cx="330" cy="120" r="150" /><circle cx="330" cy="120" r="230" /><circle cx="330" cy="120" r="320" />
        <ellipse cx="140" cy="540" rx="260" ry="110" transform="rotate(-18 140 540)" />
      </g>
      <g fill="rgb(255 255 255 / 0.55)"><circle cx="70" cy="90" r="1.6" /><circle cx="190" cy="48" r="1.2" /><circle cx="262" cy="210" r="1.8" /><circle cx="42" cy="330" r="1.2" /><circle cx="360" cy="380" r="1.5" /><circle cx="120" cy="450" r="1.2" /></g>
      <circle cx="330" cy="120" r="46" fill="rgb(255 255 255 / 0.12)" />
      <circle cx="318" cy="112" r="40" fill="rgb(255 255 255 / 0.16)" />
    </svg>
  )
}

/** Product showcase cards on the brand panel: a "needs you" list and live agent progress. */
function Showcase() {
  const t = useT()
  return (
    <div className={css.showcase} aria-hidden="true">
      <div className={cx(css.float, css.floatA)}>
        <div className={css.floatHead}><span className={css.floatIcon}><IconShield size={13} /></span>{t('entry.panel.needs')}<span className={css.floatCount}>3</span></div>
        <div className={css.floatRow}><i data-hue="amber" /><span>{t('entry.panel.row1')}</span></div>
        <div className={css.floatRow}><i data-hue="violet" /><span>{t('entry.panel.row2')}</span></div>
      </div>
      <div className={cx(css.float, css.floatB)}>
        <div className={css.floatHead}><Avatar kind="agent" name="Weft" size={24} status="running" /><span className={css.floatName}>{t('entry.panel.agent')}</span></div>
        <ProgressBar value={68} label={t('entry.panel.progress')} />
        <div className={css.floatMeta}>{t('entry.panel.progress')}<b>68%</b></div>
      </div>
      <div className={cx(css.float, css.floatC)}><IconSparkle size={14} />{t('entry.panel.done')}</div>
    </div>
  )
}

/** Left brand panel (gradient, orbits, product showcase, promise, social proof) and right form card. */
export function SplitLayout({ children, steps, current, pitchTitle, pitchBody, wide = false }: { children: ReactNode; steps?: readonly Step[]; current?: number; pitchTitle?: string; pitchBody?: string; wide?: boolean }) {
  const t = useT()
  const proof = [{ kind: 'human' as const, name: 'Lin Zhou' }, { kind: 'human' as const, name: 'Mei Su' }, { kind: 'human' as const, name: 'Alex Chen' }, { kind: 'agent' as const, name: 'Weft' }]
  return (
    <div className={css.split}>
      <aside className={css.brand}>
        <Orbits />
        <Wordmark />
        {steps && current !== undefined ? <div className={css.stepperWrap}><Stepper steps={steps} current={current} orientation="vertical" /></div> : <Showcase />}
        <div className={css.pitch}><h2>{pitchTitle ?? t('entry.tagline')}</h2><p>{pitchBody ?? t('entry.taglineSub')}</p></div>
        <div className={css.proof}><AvatarStack people={proof} max={4} size={28} /><span>{t('entry.panel.proof')}</span></div>
        <div className={css.brandFoot}><span>{t('entry.version', { v: '0.2.1' })}</span></div>
      </aside>
      <div className={css.main}>
        <div className={css.topBar}><LangToggle /></div>
        <div className={css.center}><div className={cx(css.card, wide && css.wide)}>{children}</div></div>
      </div>
    </div>
  )
}

export function Head({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) {
  return <div className={css.head}>{children}<h1>{title}</h1>{sub && <p>{sub}</p>}</div>
}

export function PasswordInput({ value, onChange, autoFocus, autoComplete, onBlur }: { value: string; onChange: (v: string) => void; autoFocus?: boolean; autoComplete?: string; onBlur?: () => void }) {
  const t = useT()
  const [show, setShow] = useState(false)
  return (
    <TextInput type={show ? 'text' : 'password'} value={value} autoFocus={autoFocus} autoComplete={autoComplete ?? 'current-password'} onChange={(e) => { onChange(e.target.value) }} {...(onBlur ? { onBlur } : {})}
      trailing={<Button variant="ghost" size="sm" iconOnly icon={<IconEye size={14} />} aria-pressed={show} aria-label={show ? t('entry.hide') : t('entry.show')} onClick={() => { setShow(!show) }} />} />
  )
}

export function StrengthMeter({ password }: { password: string }) {
  const t = useT()
  const { score, rules } = passwordStrength(password)
  return (
    <div aria-live="polite">
      <div className={css.meter} data-score={score}><i /><i /><i /><i /></div>
      <div className={css.meterLabel}>{t(`entry.auth.strength.${score}`)}</div>
      <ul className={css.rules}>{(['len', 'mix', 'digit', 'common'] as const).map((k) => <li key={k} data-ok={rules[k] && password.length > 0 ? '' : undefined}>{rules[k] && password.length > 0 ? <IconCheck size={12} /> : <IconClose size={12} />}{t(`entry.auth.rule.${k}`)}</li>)}</ul>
    </div>
  )
}

const KNOWN: Record<string, string[]> = {
  'entry.auth.err': ['wrong_password', 'rate_limited', 'offline', 'email_taken', 'weak_password', 'bad_email', 'forbidden'],
  'entry.key.err': ['key_missing', 'key_invalid', 'bad_url', 'offline', 'forbidden'],
  'entry.forgot.err': ['bad_email', 'missing', 'offline', 'link_expired', 'weak_password'],
  'plug.i.err': ['spec_missing', 'not_found', 'offline', 'forbidden', 'missing'],
  'entry.space.err': ['unknown_member', 'wrong_password', 'rate_limited', 'offline'],
}
/** Notice for a failed simulated call; `ns` picks the code table (`entry.auth.err.*`, `entry.key.err.*`, …). */
export function ErrorNotice({ err, ns, titleKey, vars, onRetry }: { err: unknown; ns: string; titleKey?: string; vars?: Record<string, string | number>; onRetry?: (() => void) | undefined }) {
  const t = useT()
  if (err == null) return null
  const code = errorCode(err)
  const text = t(KNOWN[ns]?.includes(code) ? `${ns}.${code}` : `${ns}.error`, vars)
  const tone = code === 'offline' ? 'warn' : 'danger'
  const title = code === 'rate_limited' ? t('entry.auth.lockedTitle') : code === 'offline' ? t('entry.auth.offlineTitle') : t(titleKey ?? 'entry.auth.errTitle')
  return <Notice tone={tone} title={title} action={onRetry ? <Button size="sm" onClick={onRetry}>{t('entry.auth.retry')}</Button> : undefined}>{text}</Notice>
}

export { Field }
