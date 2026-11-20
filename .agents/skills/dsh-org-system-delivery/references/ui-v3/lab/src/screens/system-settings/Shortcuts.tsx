/** H1 shortcuts: grouped list, record a binding, conflict resolution, per-row and global reset. */
import { useEffect, useMemo, useState } from 'react'
import { Button, EmptyState, IconSearch, Notice, ShortcutKeys, TextInput, confirm, toast } from '../../ds/index.ts'
import { IconKeyboard } from '../../app/_pending/icons.tsx'
import { useT } from '../../i18n/index.ts'
import { actions } from '../../store/index.ts'
import { SHORTCUT_DEFS, formatBinding, useEntry } from '../../store/domains/entry.ts'
import { Group, Rows, useAutosave } from './frame.tsx'
import './i18n.ts'
import css from './settings.module.css'

const MODS = new Set(['Meta', 'Control', 'Alt', 'Shift'])
function chord(e: KeyboardEvent): string | null {
  if (MODS.has(e.key)) return null
  const name = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key
  const parts = [...(e.metaKey || e.ctrlKey ? ['Mod'] : []), ...(e.altKey ? ['Alt'] : []), ...(e.shiftKey ? ['Shift'] : []), name]
  return parts.join('+')
}
const same = (a: string[] | null, b: string[] | null): boolean => a !== null && b !== null && a.join('|') === b.join('|')

export function ShortcutsSection() {
  const t = useT()
  const bindings = useEntry((s) => s.shortcuts)
  const [q, setQ] = useState('')
  const [rec, setRec] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [conflict, setConflict] = useState<{ id: string; keys: string[]; other: string } | null>(null)
  const [hint, setHint] = useState(false)
  const [save, run] = useAutosave()
  const apply = (id: string, keys: string[] | null, unbind?: string): void => {
    run(async () => { if (unbind) await actions.shortcuts.set(unbind, null); await actions.shortcuts.set(id, keys); toast({ title: t('settings.s.updated'), tone: 'success' }) })
  }
  const commit = (id: string, keys: string[]): void => {
    const other = SHORTCUT_DEFS.find((d) => d.id !== id && same(bindings[d.id] ?? null, keys))
    setRec(null); setPending(null); setHint(false)
    if (other) setConflict({ id, keys, other: other.id }); else apply(id, keys)
  }
  useEffect(() => {
    if (!rec) return
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault(); e.stopPropagation()
      if (e.key === 'Escape') { setRec(null); setPending(null); setHint(false); return }
      const c = chord(e)
      if (!c) return
      const plain = !c.includes('+') || c.startsWith('Shift+')
      if (/^F\d+$/.test(c) || !plain) { commit(rec, [c]); return }
      if (pending) { commit(rec, [pending, c]); return }
      if (c.length === 1) { setPending(c); setHint(false); return }
      setHint(true)
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [rec, pending, bindings])
  const groups = useMemo(() => (['general', 'navigation', 'session'] as const).map((g) => ({ g, items: SHORTCUT_DEFS.filter((d) => d.group === g && (q === '' || t(`settings.sc.${d.id}`).toLowerCase().includes(q.toLowerCase()))) })).filter((x) => x.items.length > 0), [q, t])
  const resetAll = (): void => { void confirm({ title: t('settings.s.resetAllTitle'), body: t('settings.s.resetAllBody'), confirmLabel: t('settings.s.resetAll'), tone: 'danger' }).then((ok) => { if (ok) run(() => actions.shortcuts.resetAll()) }) }
  return (
    <>
      <p className={css.rowDesc}>{t('settings.s.intro')}</p>
      <div className={css.row}><TextInput icon={<IconSearch size={14} />} aria-label={t('settings.s.search')} placeholder={t('settings.s.search')} value={q} onChange={(e) => { setQ(e.target.value) }} /><Button onClick={resetAll}>{t('settings.s.resetAll')}</Button></div>
      {groups.length === 0 && <EmptyState compact icon={<IconKeyboard size={20} />} title={t('settings.s.empty', { q })} />}
      {groups.map(({ g, items }, gi) => (
        <Group key={g} title={t(`settings.group.${g}`)} save={gi === 0 ? save : undefined}>
          <Rows>
            {items.map((d) => {
              const keys = bindings[d.id] ?? null
              const custom = !same(keys, d.keys) && !(keys === null && d.keys === null)
              const recording = rec === d.id
              return (
                <div key={d.id}>
                  <div className={css.shortRow}>
                    <span className={css.shortLabel}>{t(`settings.sc.${d.id}`)}{custom && <span className={css.notSet}> · {t('settings.s.custom')}</span>}</span>
                    {recording ? <span className={css.recording} role="status">{pending ? `${formatBinding([pending]).join('')} …` : t('settings.s.recording')}</span>
                      : keys ? <ShortcutKeys keys={formatBinding(keys)} /> : <span className={css.notSet}>{t('settings.s.notSet')}</span>}
                    <span className={css.shortActs} data-on={recording || undefined}>
                      {recording ? <Button size="sm" variant="ghost" onClick={() => { setRec(null); setPending(null); setHint(false) }}>{t('settings.s.cancel')}</Button> : <Button size="sm" onClick={() => { setConflict(null); setRec(d.id) }}>{t('settings.s.record')}</Button>}
                      {!recording && custom && <Button size="sm" variant="ghost" onClick={() => { apply(d.id, d.keys) }}>{t('settings.s.reset')}</Button>}
                      {!recording && keys && !custom && <Button size="sm" variant="ghost" onClick={() => { apply(d.id, null) }}>{t('settings.s.clear')}</Button>}
                    </span>
                  </div>
                  {recording && hint && <div className={css.conflict}><Notice tone="warn">{t('settings.s.needMod')}</Notice></div>}
                  {conflict?.id === d.id && (
                    <div className={css.conflict}>
                      <Notice tone="warn" title={t('settings.s.conflictTitle', { keys: formatBinding(conflict.keys).join(' ') })}
                        action={<><Button size="sm" variant="primary" onClick={() => { apply(d.id, conflict.keys, conflict.other); setConflict(null) }}>{t('settings.s.replace')}</Button><Button size="sm" variant="ghost" onClick={() => { setConflict(null) }}>{t('settings.s.cancel')}</Button></>}>
                        {t('settings.s.conflictBody', { other: t(`settings.sc.${conflict.other}`) })}
                      </Notice>
                    </div>
                  )}
                </div>
              )
            })}
          </Rows>
        </Group>
      ))}
    </>
  )
}
