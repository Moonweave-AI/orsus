/**
 * i18n for the lab. Mirrors `ctx.locale.register`: every namespace is a typed `{ en, zh }` pair.
 * Keys are `namespace.key`; `{name}` placeholders; `key_one`/`key_other` plural variants chosen by `vars.n`.
 */
import { useSyncExternalStore } from 'react'
import { shared, type Lang } from '../shared.ts'
import type { Text } from '../store/types.ts'

type Flat = Record<string, string>
const dicts: Record<Lang, Flat> = { en: {}, zh: {} }

/** Register a namespace. The zh dictionary must have exactly the keys of en (enforced by the type). */
export function defineDict<const E extends Record<string, string>>(ns: string, en: E, zh: { [K in keyof E]: string }): void {
  for (const k of Object.keys(en)) { dicts.en[`${ns}.${k}`] = en[k] as string; dicts.zh[`${ns}.${k}`] = (zh as Record<string, string>)[k] as string }
}

export function currentLang(): Lang { return shared.prefs.state.lang }
export function locale(lang: Lang = currentLang()): string { return lang === 'zh' ? 'zh-CN' : 'en' }

const missing = new Set<string>()
function render(lang: Lang, key: string, vars?: Record<string, string | number>): string {
  let k = key
  if (vars && typeof vars.n === 'number') {
    const rule = new Intl.PluralRules(locale(lang)).select(vars.n)
    if (dicts[lang][`${key}_${rule}`] != null) k = `${key}_${rule}`
    else if (dicts[lang][`${key}_other`] != null) k = `${key}_other`
  }
  const raw = dicts[lang][k] ?? dicts.en[k]
  if (raw == null) { if (!missing.has(key)) { missing.add(key); console.warn('[i18n] missing key', key) } return key }
  return vars ? raw.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? `{${name}}`)) : raw
}
/** Translate outside React (uses the current language at call time). */
export function t(key: string, vars?: Record<string, string | number>): string { return render(currentLang(), key, vars) }

export type TFn = (key: string, vars?: Record<string, string | number>) => string
const cache: Partial<Record<Lang, TFn>> = {}
function tFor(lang: Lang): TFn { return (cache[lang] ??= (key, vars) => render(lang, key, vars)) }
const subLang = () => shared.prefs.state.lang

/** Current language, re-rendering on change. */
export function useLang(): Lang { return useSyncExternalStore(shared.prefs.subscribe, subLang) }
/** `t` bound to the current language, re-rendering on change. */
export function useT(): TFn { return tFor(useLang()) }

/** Resolve bilingual seed copy or user-typed text. */
export function loc(x: Text | undefined | null, lang: Lang = currentLang()): string { return x == null ? '' : typeof x === 'string' ? x : x[lang] }
export function useLoc(): (x: Text | undefined | null) => string { const l = useLang(); return (x) => loc(x, l) }

// ---------------- formatters (language aware; never fall back to the browser locale) ----------------
type DateStyle = 'long' | 'short' | 'weekday' | 'time' | 'datetime' | 'monthDay' | 'month'
const dateOpts: Record<DateStyle, Intl.DateTimeFormatOptions> = {
  long: { weekday: 'long', month: 'long', day: 'numeric' }, short: { year: 'numeric', month: 'short', day: 'numeric' }, weekday: { weekday: 'short', day: 'numeric' },
  time: { hour: '2-digit', minute: '2-digit', hour12: false }, datetime: { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }, monthDay: { month: 'short', day: 'numeric' }, month: { month: 'long', year: 'numeric' },
}
export function formatDate(v: number | string | Date, style: DateStyle = 'short', lang: Lang = currentLang()): string {
  const d = typeof v === 'string' ? new Date(v.length === 10 ? v + 'T00:00:00' : v) : new Date(v)
  return new Intl.DateTimeFormat(locale(lang), dateOpts[style]).format(d)
}
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31536e6], ['month', 2592e6], ['week', 6048e5], ['day', 864e5], ['hour', 36e5], ['minute', 6e4]]
export function relativeTime(ts: number, lang: Lang = currentLang(), nowTs = Date.now()): string {
  const diff = ts - nowTs
  const rtf = new Intl.RelativeTimeFormat(locale(lang), { numeric: 'auto' })
  for (const [unit, ms] of UNITS) if (Math.abs(diff) >= ms) return rtf.format(Math.round(diff / ms), unit)
  return rtf.format(0, 'second')
}
/** Calendar-day label for a due date: today / tomorrow / weekday / date. */
export function dueLabel(iso: string, lang: Lang = currentLang()): string {
  const days = Math.round((new Date(iso + 'T00:00:00').getTime() - new Date(new Date().toDateString()).getTime()) / 864e5)
  if (Math.abs(days) <= 1) return new Intl.RelativeTimeFormat(locale(lang), { numeric: 'auto' }).format(days, 'day')
  if (days > 1 && days < 7) return formatDate(iso, 'weekday', lang)
  return formatDate(iso, 'monthDay', lang)
}
export function formatNumber(n: number, opts?: Intl.NumberFormatOptions, lang: Lang = currentLang()): string { return new Intl.NumberFormat(locale(lang), opts).format(n) }
export function formatCurrency(n: number, lang: Lang = currentLang()): string { return new Intl.NumberFormat(locale(lang), { style: 'currency', currency: 'USD', maximumFractionDigits: n % 1 === 0 ? 0 : 2 }).format(n) }
/** Hook form of the formatters so components re-render on language change. */
export function useFormat() {
  const lang = useLang()
  return {
    lang,
    date: (v: number | string | Date, s?: DateStyle) => formatDate(v, s, lang),
    rel: (ts: number) => relativeTime(ts, lang),
    due: (iso: string) => dueLabel(iso, lang),
    num: (n: number, o?: Intl.NumberFormatOptions) => formatNumber(n, o, lang),
    money: (n: number) => formatCurrency(n, lang),
  }
}
