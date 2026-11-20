/** H1 built-in plugins: shell, agent loop, subagent, web search and tools, rendered from a field schema with autosave. */
import { useState } from 'react'
import { Button, Notice, Segmented, Select, Switch, Tabs, TextArea, TextInput } from '../../ds/index.ts'
import { useT } from '../../i18n/index.ts'
import { actions } from '../../store/index.ts'
import { BUILTIN_SCHEMA, useEntry, type ConfigValue, type FieldDef } from '../../store/domains/entry.ts'
import { PasswordInput } from '../entry/parts.tsx'
import { Group, Row, Rows, useAutosave } from './frame.tsx'
import '../entry/i18n.ts'
import './i18n.ts'
import css from './settings.module.css'

const TABS = ['shell', 'loop', 'subagent', 'web', 'tools'] as const
type Tab = (typeof TABS)[number]

function Field1({ tab, def, value, onSet }: { tab: Tab; def: FieldDef; value: ConfigValue | undefined; onSet: (v: ConfigValue) => void }) {
  const t = useT()
  const label = t(`settings.f.${tab}.${def.key}`)
  const opt = (o: string): { value: string; label: string } => ({ value: o, label: t(`settings.o.${o}`) })
  const [draft, setDraft] = useState<string | null>(null)
  if (def.type === 'switch') return <Switch hideLabel label={label} checked={value === true} onChange={onSet} />
  if (def.type === 'segmented') return <Segmented label={label} value={String(value)} onChange={onSet} options={(def.options ?? []).map(opt)} />
  if (def.type === 'select') return <Select aria-label={label} className={css.selectW ?? ''} value={String(value)} onChange={onSet} options={(def.options ?? []).map(opt)} />
  if (def.type === 'secret') return <div className={css.selectW}><PasswordInput value={String(value ?? '')} autoComplete="off" onChange={onSet} /></div>
  if (def.type === 'list') return <TextArea aria-label={label} rows={3} value={Array.isArray(value) ? value.join('\n') : ''} onChange={(e) => { onSet(e.target.value.split('\n').filter((x) => x.trim() !== '')) }} />
  const shown = draft ?? String(value)
  const n = Number(shown)
  const bad = shown === '' || Number.isNaN(n) || (def.min != null && n < def.min) || (def.max != null && n > def.max)
  return (
    <div className={css.control}>
      <div className={css.numW}><TextInput aria-label={label} inputMode="numeric" invalid={bad} value={shown} trailing={def.unit ? <span className={css.rowDesc}>{def.unit}</span> : undefined}
        onChange={(e) => { setDraft(e.target.value) }} onBlur={() => { if (!bad && draft !== null) onSet(n); setDraft(null) }} onKeyDown={(e) => { if (e.key === 'Enter' && !bad) { onSet(n); setDraft(null) } }} /></div>
      {bad && <span className={css.failed}>{t('settings.b.outOfRange', { min: def.min ?? 0, max: def.max ?? 0 })}</span>}
    </div>
  )
}

export function BuiltinSection({ initial }: { initial?: string }) {
  const t = useT()
  const [tab, setTab] = useState<Tab>((TABS as readonly string[]).includes(initial ?? '') ? (initial as Tab) : 'shell')
  const cfg = useEntry((s) => s.builtin)
  const [save, run] = useAutosave()
  const schema = BUILTIN_SCHEMA[tab] ?? []
  const vals = cfg[tab] ?? {}
  return (
    <>
      <p className={css.rowDesc}>{t('settings.b.intro')}</p>
      <div className={css.tabsWrap}><Tabs appearance="underline" value={tab} onChange={setTab} label={t('settings.nav.plugins')} items={TABS.map((x) => ({ value: x, label: t(`settings.tab.${x}`) }))} /></div>
      <Group title={t(`settings.tab.${tab}`)} desc={t(`settings.b.${tab}Desc`)} save={save} actions={<Button size="sm" variant="ghost" onClick={() => { run(() => actions.pluginSettings.update(tab, resetValues(tab))) }}>{t('settings.b.resetDefaults')}</Button>}>
        <Rows>
          {schema.map((d) => (
            <Row key={d.key} label={t(`settings.f.${tab}.${d.key}`)} desc={t(`settings.f.${tab}.${d.key}.d`)} stack={d.type === 'list'} id={`f-${tab}-${d.key}`}>
              <Field1 tab={tab} def={d} value={vals[d.key]} onSet={(v) => { run(() => actions.pluginSettings.update(tab, { [d.key]: v })) }} />
            </Row>
          ))}
        </Rows>
        {schema.some((d) => d.danger && vals[d.key] === d.danger) && <Notice tone="danger">{t('settings.b.sandboxOff')}</Notice>}
      </Group>
    </>
  )
}
function resetValues(tab: string): Record<string, ConfigValue> {
  const defaults: Record<string, Record<string, ConfigValue>> = {
    shell: { shell: 'zsh', sandbox: 'workspace', timeout: 120, spill: 64, allow: ['git *', 'pnpm *', 'ls *'] },
    loop: { maxTurns: 50, retries: 3, guard: true, compactAt: 80, effort: 'medium' },
    subagent: { parallel: 3, depth: 2, inherit: true, model: 'inherit' },
    web: { engine: 'builtin', apiKey: '', results: 8, fetch: true, domains: [] },
    tools: { read: true, edit: true, search: true, shell: true, web: true, browser: false, subagent: true },
  }
  return defaults[tab] ?? {}
}
