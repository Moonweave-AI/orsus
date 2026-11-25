/**
 * Shared full Agent configuration editor & summary badges: Model, multi-line System Prompt,
 * Skills, MCP servers, and Plugins. Used in both ResidentProfile (Agent Config tab) and
 * WorkforceSheets (Hire / Revise Requisition form & detail view).
 */
import { useMemo } from 'react'
import { Button, Field, IconCheck, IconSparkle, Select, TextArea } from '../../ds/index.ts'
import { loc, useLang } from '../../i18n/index.ts'
import { useStore } from '../../store/index.ts'
import { AGENT_MCP_SERVERS, AGENT_MODELS, AGENT_PLUGINS, AGENT_SKILLS, type CapabilityItem } from '../../store/domains/org.ts'
import css from './agentConfig.module.css'

export interface AgentConfigDraft {
  model: string
  systemPrompt: string
  skills: string[]
  mcpServers: string[]
  plugins: string[]
}

function toggleId(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id]
}

function CapabilityGrid({
  items,
  selected,
  onToggle,
  lang,
  compact,
}: {
  items: CapabilityItem[]
  selected: string[]
  onToggle: (id: string) => void
  lang: 'zh' | 'en'
  compact?: boolean | undefined
}) {
  return (
    <div className={compact ? `${css.grid} ${css.gridCompact}` : css.grid}>
      {items.map((item) => {
        const on = selected.includes(item.id)
        return (
          <button
            key={item.id}
            type="button"
            className={css.capItem}
            data-on={on || undefined}
            aria-pressed={on}
            onClick={() => { onToggle(item.id) }}
          >
            <span className={css.capTop}>
              <span className={css.capCheck} aria-hidden="true">{on && <IconCheck size={11} />}</span>
              <span className={css.capName}>{loc(item.name, lang)}</span>
              {item.scope && (
                <span className={css.scopeTag} data-scope={item.scope}>
                  {item.scope === 'write' ? (lang === 'zh' ? '读写' : 'Write') : (lang === 'zh' ? '只读' : 'Read')}
                </span>
              )}
              {item.badge && !item.scope && (
                <span className={css.badgeTag}>{loc(item.badge, lang)}</span>
              )}
            </span>
            <span className={css.capDesc}>{loc(item.desc, lang)}</span>
          </button>
        )
      })}
    </div>
  )
}

export function AgentConfigEditor({
  value,
  onChange,
  compact,
  onGeneratePrompt,
}: {
  value: AgentConfigDraft
  onChange: (next: AgentConfigDraft) => void
  /** Compact 2-column layout for drawers/sheets (e.g. Workforce Requisition). */
  compact?: boolean | undefined
  /** Optional helper to synthesize a structured system prompt from role name/purpose/duties. */
  onGeneratePrompt?: (() => string) | undefined
}) {
  const lang = useLang()
  const storePlugins = useStore((s) => s.c.plugins)
  const zh = lang === 'zh'

  const allPlugins = useMemo<CapabilityItem[]>(() => {
    const extra: CapabilityItem[] = storePlugins
      .filter((p) => p.enabled && !AGENT_PLUGINS.some((b) => b.id === p.id))
      .map((p) => ({
        id: p.id,
        name: p.name,
        desc: p.desc,
        badge: { en: 'Installed', zh: '已安装' },
      }))
    return [...AGENT_PLUGINS, ...extra]
  }, [storePlugins])

  const charCount = value.systemPrompt.length
  const estTokens = Math.max(0, Math.round(charCount / (zh ? 1.8 : 4)))

  return (
    <div className={css.wrap}>
      <section className={css.section}>
        <div className={css.secHead}>
          <div>
            <h4 className={css.secTitle}>{zh ? '模型与系统提示词' : 'Model & System Prompt'}</h4>
            <p className={css.secSub}>{zh ? '决定智能体的推理底座、行为边界与输出规范。' : 'Define the reasoning model, behavioral boundaries and output standard.'}</p>
          </div>
          {onGeneratePrompt && (
            <Button
              size="sm"
              variant="ghost"
              icon={<IconSparkle size={13} />}
              onClick={() => { onChange({ ...value, systemPrompt: onGeneratePrompt() }) }}
            >
              {zh ? '从岗位职责生成' : 'Generate from role'}
            </Button>
          )}
        </div>
        <Field label={zh ? '基础模型' : 'Base model'}>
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
          help={zh
            ? `已输入 ${charCount} 字符（约 ${estTokens} tokens）。支持多段落角色定义、约束条件与输出格式。`
            : `${charCount} chars (~${estTokens} tokens). Supports multi-paragraph role definition, guardrails and output format.`}
        >
          <TextArea
            rows={compact ? 6 : 9}
            className={css.promptArea}
            value={value.systemPrompt}
            placeholder={zh
              ? '定义智能体的身份、核心职责、工具使用原则、绝不允许越界的红线以及输出格式……'
              : 'Define identity, core responsibilities, tool usage guidelines, hard boundaries and output format…'}
            onChange={(e) => { onChange({ ...value, systemPrompt: e.target.value }) }}
          />
        </Field>
      </section>

      <section className={css.section}>
        <div className={css.secHead}>
          <div>
            <h4 className={css.secTitle}>
              {zh ? '技能（Skills）' : 'Skills'}
              <span className={css.countPill}>{value.skills.length} / {AGENT_SKILLS.length}</span>
            </h4>
            <p className={css.secSub}>{zh ? '按需注入领域工作流与检查清单，执行任务时自动加载。' : 'Domain workflows and checklists loaded automatically when relevant.'}</p>
          </div>
        </div>
        <CapabilityGrid
          items={AGENT_SKILLS}
          selected={value.skills}
          onToggle={(id) => { onChange({ ...value, skills: toggleId(value.skills, id) }) }}
          lang={lang}
          compact={compact}
        />
      </section>

      <section className={css.section}>
        <div className={css.secHead}>
          <div>
            <h4 className={css.secTitle}>
              {zh ? 'MCP 工具服务（MCP Servers）' : 'MCP Tools & Servers'}
              <span className={css.countPill}>{value.mcpServers.length} / {AGENT_MCP_SERVERS.length}</span>
            </h4>
            <p className={css.secSub}>{zh ? '控制智能体可访问的外部系统与只读/读写权限范围。' : 'External systems this agent may call, with explicit read/write scope.'}</p>
          </div>
        </div>
        <CapabilityGrid
          items={AGENT_MCP_SERVERS}
          selected={value.mcpServers}
          onToggle={(id) => { onChange({ ...value, mcpServers: toggleId(value.mcpServers, id) }) }}
          lang={lang}
          compact={compact}
        />
      </section>

      <section className={css.section}>
        <div className={css.secHead}>
          <div>
            <h4 className={css.secTitle}>
              {zh ? '插件能力（Plugins）' : 'Plugins'}
              <span className={css.countPill}>{value.plugins.length} / {allPlugins.length}</span>
            </h4>
            <p className={css.secSub}>{zh ? '挂载到智能体运行时的 DSH 原生能力插件与空间已安装插件。' : 'DSH runtime capability plugins and installed space plugins wired to this agent.'}</p>
          </div>
        </div>
        <CapabilityGrid
          items={allPlugins}
          selected={value.plugins}
          onToggle={(id) => { onChange({ ...value, plugins: toggleId(value.plugins, id) }) }}
          lang={lang}
          compact={compact}
        />
      </section>
    </div>
  )
}

/** Read-only summary chips of an agent's Skills, MCP servers, and Plugins. */
export function AgentCapabilitySummary({
  skills,
  mcpServers,
  plugins,
  showNames,
}: {
  skills: string[]
  mcpServers: string[]
  plugins: string[]
  showNames?: boolean | undefined
}) {
  const lang = useLang()
  const zh = lang === 'zh'
  const skillLabel = (id: string): string => {
    const f = AGENT_SKILLS.find((x) => x.id === id)
    return f ? loc(f.name, lang) : id
  }
  const mcpLabel = (id: string): string => {
    const f = AGENT_MCP_SERVERS.find((x) => x.id === id)
    return f ? loc(f.name, lang) : id
  }
  const pluginLabel = (id: string): string => {
    const f = AGENT_PLUGINS.find((x) => x.id === id)
    return f ? loc(f.name, lang) : id
  }

  if (!showNames) {
    return (
      <span className={css.summaryLine}>
        <span>{skills.length} {zh ? '技能' : 'Skills'}</span>
        <span aria-hidden="true">·</span>
        <span>{mcpServers.length} MCP</span>
        <span aria-hidden="true">·</span>
        <span>{plugins.length} {zh ? '插件' : 'Plugins'}</span>
      </span>
    )
  }

  return (
    <div className={css.summaryGroups}>
      <div className={css.summaryRow}>
        <span className={css.summaryKey}>{zh ? '技能' : 'Skills'}</span>
        <span className={css.chipList}>
          {skills.length === 0 ? <span className={css.emptyChip}>—</span> : skills.map((id) => <span key={id} className={css.chip}>{skillLabel(id)}</span>)}
        </span>
      </div>
      <div className={css.summaryRow}>
        <span className={css.summaryKey}>MCP</span>
        <span className={css.chipList}>
          {mcpServers.length === 0 ? <span className={css.emptyChip}>—</span> : mcpServers.map((id) => <span key={id} className={css.chip} data-kind="mcp">{mcpLabel(id)}</span>)}
        </span>
      </div>
      <div className={css.summaryRow}>
        <span className={css.summaryKey}>{zh ? '插件' : 'Plugins'}</span>
        <span className={css.chipList}>
          {plugins.length === 0 ? <span className={css.emptyChip}>—</span> : plugins.map((id) => <span key={id} className={css.chip} data-kind="plugin">{pluginLabel(id)}</span>)}
        </span>
      </div>
    </div>
  )
}
