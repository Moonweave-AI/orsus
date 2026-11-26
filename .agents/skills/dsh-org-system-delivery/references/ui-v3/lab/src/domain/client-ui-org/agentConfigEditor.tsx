/**
 * Everything-is-a-Plugin Agent Editor (`AgentConfigEditor`) & Summary (`AgentCapabilitySummary`).
 * An agent's capability surface consists strictly of:
 *   1. Base Model + System Prompt
 *   2. Unified Plugins & Plugin Permissions (`read` | `ask` | `write`)
 * Separate Skills and MCP Server configuration panels are intentionally eliminated — all built-in tools,
 * external integrations, and installed Space plugins are managed uniformly as Plugins.
 */
import { useMemo } from 'react'
import { Button, Field, IconCheck, IconSparkle, Select, TextArea } from '../../ds/index.ts'
import { loc, useLang } from '../../i18n/index.ts'
import { useStore } from '../../store/index.ts'
import { AGENT_MCP_SERVERS, AGENT_MODELS, AGENT_PLUGINS, type CapabilityItem } from '../../store/domains/org.ts'
import css from './agentConfig.module.css'

export type PluginPermission = 'read' | 'ask' | 'write'

export interface AgentConfigDraft {
  model: string
  systemPrompt: string
  plugins: string[]
  pluginPermissions?: Record<string, PluginPermission> | undefined
  /** Retained optional arrays for legacy seed/store compatibility; not shown as separate UI sections. */
  skills?: string[] | undefined
  mcpServers?: string[] | undefined
}

export interface UnifiedPluginItem extends CapabilityItem {
  category: 'core' | 'integration' | 'installed'
  defaultPerm: PluginPermission
}

const BASE_UNIFIED_PLUGINS: UnifiedPluginItem[] = [
  ...AGENT_PLUGINS.map((p): UnifiedPluginItem => ({
    ...p,
    category: 'core',
    defaultPerm: p.scope === 'write' ? 'ask' : 'read',
  })),
  ...AGENT_MCP_SERVERS.map((m): UnifiedPluginItem => ({
    ...m,
    category: 'integration',
    defaultPerm: m.scope === 'write' ? 'ask' : 'read',
  })),
]

/** Merge legacy `plugins` + `mcpServers` arrays from seed data into a single deduplicated plugin list. */
export function unifiedPluginIdsOf(
  first: { plugins?: readonly string[] | undefined; mcpServers?: readonly string[] | undefined } | readonly string[] | undefined,
  second?: readonly string[] | undefined,
): string[] {
  const set = new Set<string>()
  if (Array.isArray(first) || first === undefined) {
    for (const id of (first as readonly string[] | undefined) ?? []) set.add(id)
    for (const id of second ?? []) set.add(id)
  } else {
    const obj = first as { plugins?: readonly string[] | undefined; mcpServers?: readonly string[] | undefined }
    for (const id of obj.plugins ?? []) set.add(id)
    for (const id of obj.mcpServers ?? []) set.add(id)
  }
  return [...set]
}

export function AgentConfigEditor({
  value,
  onChange,
  compact,
  onGeneratePrompt,
}: {
  value: AgentConfigDraft
  onChange: (next: AgentConfigDraft) => void
  compact?: boolean | undefined
  onGeneratePrompt?: (() => string) | undefined
}) {
  const lang = useLang()
  const zh = lang === 'zh'
  const storePlugins = useStore((s) => s.c.plugins)

  const catalog = useMemo<UnifiedPluginItem[]>(() => {
    const known = new Set(BASE_UNIFIED_PLUGINS.map((x) => x.id))
    const extra: UnifiedPluginItem[] = storePlugins
      .filter((p) => p.enabled && !known.has(p.id))
      .map((p) => ({
        id: p.id,
        name: p.name,
        desc: p.desc,
        category: 'installed',
        defaultPerm: 'ask',
        badge: { en: 'Installed', zh: '已安装' },
      }))
    return [...BASE_UNIFIED_PLUGINS, ...extra]
  }, [storePlugins])

  const selectedIds = useMemo(() => unifiedPluginIdsOf(value), [value])
  const perms = value.pluginPermissions ?? {}

  const togglePlugin = (item: UnifiedPluginItem): void => {
    const on = selectedIds.includes(item.id)
    const nextPlugins = on ? selectedIds.filter((x) => x !== item.id) : [...selectedIds, item.id]
    const nextPerms: Record<string, PluginPermission> = { ...perms }
    if (!on && !nextPerms[item.id]) nextPerms[item.id] = item.defaultPerm
    onChange({
      ...value,
      plugins: nextPlugins,
      pluginPermissions: nextPerms,
      skills: [],
      mcpServers: [],
    })
  }

  const setPerm = (id: string, perm: PluginPermission): void => {
    onChange({
      ...value,
      plugins: selectedIds,
      pluginPermissions: { ...perms, [id]: perm },
    })
  }

  const charCount = value.systemPrompt.length
  const estTokens = Math.max(0, Math.round(charCount / (zh ? 1.8 : 4)))

  return (
    <div className={css.wrap}>
      <section className={css.section}>
        <div className={css.secHead}>
          <div>
            <h4 className={css.secTitle}>{zh ? '模型与系统提示词' : 'Model & System Prompt'}</h4>
            <p className={css.secSub}>{zh ? '定义智能体的推理模型、工作原则与输出要求。' : 'Define the reasoning model, working principles, and output format.'}</p>
          </div>
          {onGeneratePrompt && (
            <Button
              size="sm"
              variant="ghost"
              icon={<IconSparkle size={13} />}
              onClick={() => { onChange({ ...value, systemPrompt: onGeneratePrompt() }) }}
            >
              {zh ? '一键生成提示词' : 'Generate prompt'}
            </Button>
          )}
        </div>
        <Field label={zh ? '基础模型' : 'Model'}>
          <Select
            value={value.model}
            onChange={(m) => { onChange({ ...value, model: m }) }}
            options={AGENT_MODELS.map((m) => ({
              value: m.id,
              label: `${m.label} — ${loc(m.note, lang)}`,
            }))}
          />
        </Field>
        <Field
          label={zh ? '系统提示词（System Prompt）' : 'System Prompt'}
          help={zh ? `${charCount} 字符（约 ${estTokens} tokens）` : `${charCount} chars (~${estTokens} tokens)`}
        >
          <TextArea
            rows={compact ? 5 : 8}
            className={css.promptArea}
            value={value.systemPrompt}
            placeholder={zh
              ? '输入智能体的职责说明、处理规则与输出格式……'
              : 'Describe responsibilities, working rules, and expected output format…'}
            onChange={(e) => { onChange({ ...value, systemPrompt: e.target.value }) }}
          />
        </Field>
      </section>

      <section className={css.section}>
        <div className={css.secHead}>
          <div>
            <h4 className={css.secTitle}>
              {zh ? '插件权限（万物皆插件）' : 'Plugin Permissions'}
              <span className={css.countPill}>{selectedIds.length} / {catalog.length}</span>
            </h4>
            <p className={css.secSub}>
              {zh
                ? '所有内置能力、外部服务集成与空间扩展均统一作为插件管理，并按插件配置权限（只读 / 每次询问 / 读写执行）。'
                : 'All built-in tools, external integrations, and extensions are unified as Plugins with per-plugin permissions.'}
            </p>
          </div>
        </div>

        <div className={compact ? `${css.grid} ${css.gridCompact}` : css.grid}>
          {catalog.map((item) => {
            const on = selectedIds.includes(item.id)
            const perm: PluginPermission = perms[item.id] ?? item.defaultPerm
            const catLabel = item.category === 'core'
              ? (zh ? '原生插件' : 'Core')
              : item.category === 'integration'
                ? (zh ? '集成插件' : 'Integration')
                : (zh ? '已安装' : 'Installed')
            return (
              <div
                key={item.id}
                className={css.capItem}
                data-on={on || undefined}
                style={{ cursor: 'default', display: 'flex', flexDirection: 'column', gap: 6 }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => { togglePlugin(item) }}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 8, background: 'none', border: 0, padding: 0, cursor: 'pointer', color: 'inherit', font: 'inherit', textAlign: 'left', flex: 1 }}
                  >
                    <span className={css.capCheck} aria-hidden="true">{on && <IconCheck size={11} />}</span>
                    <span className={css.capName}>{loc(item.name, lang)}</span>
                    <span className={css.badgeTag}>{catLabel}</span>
                  </button>

                  {on && (
                    <div role="group" aria-label={zh ? '插件权限' : 'Plugin permission'} style={{ display: 'inline-flex', borderRadius: 6, border: '1px solid var(--ds-border)', overflow: 'hidden', flexShrink: 0 }}>
                      {([
                        { id: 'read' as const, zh: '只读', en: 'Read' },
                        { id: 'ask' as const, zh: '每次询问', en: 'Ask' },
                        { id: 'write' as const, zh: '读写', en: 'Write' },
                      ]).map((opt) => {
                        const active = perm === opt.id
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => { setPerm(item.id, opt.id) }}
                            style={{
                              border: 0,
                              padding: '2px 7px',
                              fontSize: 11,
                              cursor: 'pointer',
                              fontWeight: active ? 600 : 400,
                              background: active ? 'var(--ds-accent, #6366f1)' : 'transparent',
                              color: active ? '#fff' : 'var(--ds-text-2)',
                            }}
                          >
                            {zh ? opt.zh : opt.en}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
                <span className={css.capDesc}>{loc(item.desc, lang)}</span>
              </div>
            )
          })}
        </div>
      </section>
    </div>
  )
}

/** Read-only summary of an agent's unified Plugins (no separate Skills/MCP labels). */
export function AgentCapabilitySummary({
  plugins,
  mcpServers,
  showNames,
}: {
  skills?: readonly string[] | undefined
  mcpServers?: readonly string[] | undefined
  plugins?: readonly string[] | undefined
  showNames?: boolean | undefined
}) {
  const lang = useLang()
  const zh = lang === 'zh'
  const ids = unifiedPluginIdsOf({ plugins, mcpServers })

  const pluginLabel = (id: string): string => {
    const f = BASE_UNIFIED_PLUGINS.find((x) => x.id === id)
    return f ? loc(f.name, lang) : id
  }

  if (!showNames) {
    return (
      <span className={css.summaryLine}>
        <span>{zh ? `${ids.length} 个已授权插件` : `${ids.length} plugins enabled`}</span>
      </span>
    )
  }

  return (
    <div className={css.summaryGroups}>
      <div className={css.summaryRow}>
        <span className={css.summaryKey}>{zh ? '已启用插件' : 'Plugins'}</span>
        <span className={css.chipList}>
          {ids.length === 0
            ? <span className={css.emptyChip}>{zh ? '暂未启用插件' : 'None'}</span>
            : ids.map((id) => <span key={id} className={css.chip} data-kind="plugin">{pluginLabel(id)}</span>)}
        </span>
      </div>
    </div>
  )
}
