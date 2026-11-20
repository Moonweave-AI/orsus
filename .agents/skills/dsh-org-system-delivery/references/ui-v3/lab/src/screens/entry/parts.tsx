/** Shared entry pieces: split layout (P36), password field with show/hide, strength meter, error mapping. */
import { useState, type ReactNode } from 'react'
import { Button, Field, IconCheck, IconClose, IconEye, Notice, Stepper, TextInput, cx, type Step } from '../../ds/index.ts'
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

/** Left calm brand panel (the only gradient in the product) and right form column. */
export function SplitLayout({ children, steps, current, pitchTitle, pitchBody, wide = false }: { children: ReactNode; steps?: readonly Step[]; current?: number; pitchTitle?: string; pitchBody?: string; wide?: boolean }) {
  const t = useT()
  return (
    <div className={css.split}>
      <aside className={css.brand}>
        <Wordmark />
        {steps && current !== undefined && <div className={cx(css.stepper, css.stepperWrap)}><Stepper steps={steps} current={current} orientation="vertical" /></div>}
        <div className={css.pitch}><h2>{pitchTitle ?? t('entry.tagline')}</h2><p>{pitchBody ?? t('entry.taglineSub')}</p></div>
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
