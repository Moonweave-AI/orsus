/**
 * Unified Session Permission & Capability Popover:
 * - Top: 3-mode Permission Switcher (`Ask` / `Auto` / `Full`) synced with both Session `sandbox/mode` and bound Org Agent autonomy.
 * - Middle: Bound Agent Capabilities & Plugins Matrix (`off` / `read` / `ask` / `write`) calling `setAccess`.
 * - Bottom: Active temporary allowances with `Revoke`, quick capability requests, and link to the agent's full Permissions profile.
 */
import type { ReactNode } from 'react'
import { IconShieldOutlineRegular, lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { AllowanceEntity } from '../kinds.ts'
import { CapabilityRequests, capabilityLabel, type GrantChoice } from './CapabilityRequests.tsx'
import type { SessionPluginItem } from './container.ts'
import type { CommsSessionKey } from './locales.ts'
import type { SessionTranslate } from './translate.ts'
import css from './SessionPanel.module.css'

const MINUTE = 60_000

/** Unified 3-stance permission mode shared across Session sandbox mode and Org Agent autonomy. */
export type UnifiedPermissionMode = 'ask' | 'auto' | 'full'

/** Access level for one capability or plugin row in the matrix. */
export type PluginAccessLevel = 'off' | 'read' | 'ask' | 'write'

const BUILTIN_CAPABILITIES: readonly {
  readonly id: string
  readonly labelKey: CommsSessionKey
  readonly fallbackKey?: string
  readonly readOnly?: boolean
}[] = [
  { id: 'files', labelKey: 'capFiles' },
  { id: 'content', labelKey: 'capContent' },
  { id: 'terminal', labelKey: 'capTerminal', fallbackKey: 'shell' },
  { id: 'web', labelKey: 'capWeb', readOnly: true },
  { id: 'feeds', labelKey: 'capFeeds', readOnly: true },
  { id: 'subagents', labelKey: 'capSubagents' },
  { id: 'browser', labelKey: 'capBrowser' },
]

const ACCESS_LEVELS: readonly { readonly level: PluginAccessLevel; readonly labelKey: CommsSessionKey }[] = [
  { level: 'off', labelKey: 'levelOff' },
  { level: 'read', labelKey: 'levelRead' },
  { level: 'ask', labelKey: 'levelAsk' },
  { level: 'write', labelKey: 'levelWrite' },
]

const READ_ONLY_ACCESS_LEVELS: readonly { readonly level: PluginAccessLevel; readonly labelKey: CommsSessionKey }[] = [
  { level: 'off', labelKey: 'levelOff' },
  { level: 'read', labelKey: 'levelRead' },
]

const MODES: readonly { readonly mode: UnifiedPermissionMode; readonly labelKey: CommsSessionKey }[] = [
  { mode: 'ask', labelKey: 'modeAsk' },
  { mode: 'auto', labelKey: 'modeAuto' },
  { mode: 'full', labelKey: 'modeFull' },
]

/** Optional unified permission mode and per-capability/plugin controls shared by {@link GrantsPopover} and {@link SessionPanel}. */
export interface SessionPermissionControlsProps {
  /** Active unified permission mode (`ask` / `auto` / `full`), when available. */
  readonly permissionMode?: UnifiedPermissionMode | undefined
  /** Switch the unified permission mode for both Session sandbox and bound Agent autonomy. */
  readonly onSelectMode?: ((mode: UnifiedPermissionMode) => void) | undefined
  /** Bound agent's current per-capability/plugin permission levels. */
  readonly agentPerms?: Readonly<Record<string, PluginAccessLevel>> | undefined
  /** Installed Customize plugins and connectors available to toggle. */
  readonly plugins?: readonly SessionPluginItem[] | undefined
  /** Update one capability or plugin access level for the bound agent via `setAccess`. */
  readonly onSetAccess?: ((plugin: string, level: PluginAccessLevel) => void) | undefined
  /** Open the bound agent's full Permissions profile. */
  readonly onOpenAgentProfile?: (() => void) | undefined
}

/** Props of {@link GrantsPopover}. */
export interface GrantsPopoverProps extends SessionPermissionControlsProps {
  /** Name of the Session agent, used in sentences. */
  readonly agentName: string
  /** Allowances of the Session agent; entries that are not active are not listed. */
  readonly allowances: readonly AllowanceEntity[]
  /** Epoch milliseconds the remaining time of an hour allowance is measured from. */
  readonly now: number
  /** The viewer may not grant or revoke. */
  readonly viewer: boolean
  /** Translator of the Session chrome namespace. */
  readonly t: SessionTranslate
  /** Revoke the allowance with this id. */
  readonly onRevoke: (id: string) => void
  /** Grant a capability for a session or an hour. */
  readonly onGrant: (choice: GrantChoice) => void
  /** Close the popover. */
  readonly onClose: () => void
}

function levelOf(
  perms: Readonly<Record<string, PluginAccessLevel>> | undefined,
  id: string,
  fallbackKey?: string,
): PluginAccessLevel {
  if (perms === undefined) return 'off'
  const direct = perms[id]
  if (direct !== undefined) return direct
  if (fallbackKey !== undefined && perms[fallbackKey] !== undefined) return perms[fallbackKey]
  return 'off'
}

const LEVEL_LABEL_KEY: Readonly<Record<PluginAccessLevel, CommsSessionKey>> = {
  off: 'levelOff',
  read: 'levelRead',
  ask: 'levelAsk',
  write: 'levelWrite',
}

function levelsFor(grantLevels?: readonly ('read' | 'ask' | 'write')[]): readonly { readonly level: PluginAccessLevel; readonly labelKey: CommsSessionKey }[] {
  if (grantLevels === undefined || grantLevels.length === 0) return ACCESS_LEVELS
  const allowed: PluginAccessLevel[] = ['off', ...grantLevels]
  return allowed.map(level => ({ level, labelKey: LEVEL_LABEL_KEY[level] }))
}

function localizedPluginName(plugin: SessionPluginItem, preferZh: boolean): string {
  if (preferZh && plugin.titleLocalized?.zh !== undefined && plugin.titleLocalized.zh.trim() !== '') {
    return plugin.titleLocalized.zh
  }
  if (plugin.titleLocalized?.en !== undefined && plugin.titleLocalized.en.trim() !== '') {
    return plugin.titleLocalized.en
  }
  return plugin.name
}

/**
 * Render the unified Session Permission & Capability Popover. Escape closes it; an allowance never carries over to
 * a branch, and an agent never grants its own access.
 * @param props - permission mode, capability matrix, allowances, callbacks, and copy.
 * @returns the dialog.
 */
export function GrantsPopover({
  agentName,
  allowances,
  now,
  viewer,
  t,
  onRevoke,
  onGrant,
  onClose,
  permissionMode,
  onSelectMode,
  agentPerms,
  plugins,
  onSetAccess,
  onOpenAgentProfile,
}: GrantsPopoverProps): ReactNode {
  const active = allowances.filter(allowance => allowance.status === 'active')
  const granted = new Set(active.map(allowance => allowance.capability))
  const preferZh = t('levelOff') === '关'

  const pluginById = new Map((plugins ?? []).map(plugin => [plugin.id, plugin]))
  const builtinIds = new Set<string>([
    ...BUILTIN_CAPABILITIES.map(item => item.id),
    'shell', 'loop', 'runtime', 'spaces', 'work', 'cua-browser',
  ])
  const grantableExtras = (plugins ?? []).filter((plugin) => {
    if (plugin.installed === false || plugin.on === false || builtinIds.has(plugin.id)) return false
    // When host supplies `grantable` metadata, strictly hide non-tool UI/policy/host bundles.
    if (plugin.grantable !== undefined) return plugin.grantable && (plugin.grantLevels?.length ?? 0) > 0
    // Fallback for minimal callers/tests that pass raw plugins without host metadata.
    return plugin.kind === 'connector' || plugin.id.startsWith('mcp:')
  })
  const extraToolsAndPacks = grantableExtras.filter(plugin => plugin.kind !== 'connector')
  const extraConnectors = grantableExtras.filter(plugin => plugin.kind === 'connector')

  const renderCapRows = (rows: readonly {
    readonly id: string
    readonly label: string
    readonly current: PluginAccessLevel
    readonly levels: readonly { readonly level: PluginAccessLevel; readonly labelKey: CommsSessionKey }[]
  }[]): ReactNode => rows.map(({ id, label, current, levels }) => {
    const readOnlyRow = levels.length === 2 && levels[1]?.level === 'read'
    return (
      <div className={css.capRow} key={id} role="listitem" data-capability={id}>
        <span className={css.capName} title={label}>{label}</span>
        <div className={css.segGroup} role="group" aria-label={label}>
          {levels.map(({ level, labelKey: lvKey }) => {
            const isCurrent = current === level || (readOnlyRow && level === 'read' && current !== 'off')
            return (
              <button
                key={level}
                type="button"
                className={css.segBtn}
                data-level={level}
                data-active={isCurrent ? 'true' : undefined}
                aria-pressed={isCurrent}
                disabled={viewer}
                onClick={() => { onSetAccess?.(id, level) }}
              >
                {t(lvKey)}
              </button>
            )
          })}
        </div>
      </div>
    )
  })

  const coreRows = BUILTIN_CAPABILITIES.flatMap(({ id, labelKey, fallbackKey, readOnly }) => {
    const catalogRow = pluginById.get(id) ?? (id === 'browser' ? pluginById.get('cua-browser') : undefined)
    const current = levelOf(agentPerms, id, fallbackKey)
    if (catalogRow?.grantable === false && current === 'off') return []
    const levels = catalogRow?.grantLevels !== undefined && catalogRow.grantLevels.length > 0
      ? levelsFor(catalogRow.grantLevels)
      : (readOnly === true ? READ_ONLY_ACCESS_LEVELS : ACCESS_LEVELS)
    return [{
      id,
      label: t(labelKey),
      current,
      levels,
    }]
  })

  const toolPackRows = extraToolsAndPacks.map(plugin => ({
    id: plugin.id,
    label: localizedPluginName(plugin, preferZh),
    current: levelOf(agentPerms, plugin.id),
    levels: levelsFor(plugin.grantLevels),
  }))

  const connectorRows = extraConnectors.map(plugin => ({
    id: plugin.id,
    label: localizedPluginName(plugin, preferZh),
    current: levelOf(agentPerms, plugin.id),
    levels: levelsFor(plugin.grantLevels),
  }))

  return (
    <div
      className={css.grants}
      role="dialog"
      aria-label={t('grantsAndAccess')}
      onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}
    >
      {onSelectMode !== undefined && (
        <>
          <div className={css.menuLabel}>{t('permissionMode')}</div>
          <div className={css.modeSwitcher} role="group" aria-label={t('permissionMode')}>
            {MODES.map(({ mode, labelKey }) => {
              const selected = permissionMode === mode
              return (
                <button
                  key={mode}
                  type="button"
                  className={css.modeBtn}
                  data-mode={mode}
                  data-active={selected ? 'true' : undefined}
                  aria-pressed={selected}
                  disabled={viewer}
                  onClick={() => { onSelectMode(mode) }}
                >
                  {t(labelKey)}
                </button>
              )
            })}
          </div>
          <div className={css.sep} />
        </>
      )}

      {onSetAccess !== undefined && (
        <>
          <details className={css.advancedOverrides}>
            <summary className={css.advancedSummary}>{t('advancedOverrides')}</summary>
            <div className={css.capMatrix} role="list" aria-label={t('capabilitiesAndPlugins')}>
              {(toolPackRows.length > 0 || connectorRows.length > 0) && (
                <div className={css.capGroupLabel}>{t('coreCapabilities')}</div>
              )}
              {renderCapRows(coreRows)}
              {toolPackRows.length > 0 && (
                <>
                  <div className={css.capGroupLabel}>{t('extendedToolsAndPacks')}</div>
                  {renderCapRows(toolPackRows)}
                </>
              )}
              {connectorRows.length > 0 && (
                <>
                  <div className={css.capGroupLabel}>{t('externalConnectors')}</div>
                  {renderCapRows(connectorRows)}
                </>
              )}
            </div>
          </details>
          <div className={css.sep} />
        </>
      )}

      <div className={css.menuLabel}>{t('activeAllowances')}<span className={css.count}> {active.length}</span></div>
      {active.length === 0 && <div className={css.note}>{t('noActiveAllowancesAsksEach', { agentName })}</div>}
      {active.map((allowance) => {
        const name = capabilityLabel(t, allowance.capability)
        const minutes = Math.max(1, Math.round(((allowance.expiresAt ?? now) - now) / MINUTE))
        const uses = allowance.uses
        const scopeText = allowance.scope === 'always'
          ? t('validAlways')
          : allowance.scope === 'hour'
            ? t('validForHour')
            : allowance.scope === 'once'
              ? t('validOnce')
              : t('validForThisSession')
        return (
          <div className={css.row} key={allowance.id} data-allowance={allowance.id}>
            <IconShieldOutlineRegular size={14} />
            <span className={css.grow}>
              <span className={css.rowTitle}>{name}</span>
              <span className={css.caption}>
                {scopeText}
                {allowance.expiresAt === undefined || allowance.scope === 'always' ? '' : ` · ${t('minLeft', { minutes })}`}
                {` · ${t('usedX', { uses })}`}
              </span>
            </span>
            <lab.Button size="xs" v="ghost" disabled={viewer} aria-label={t('revoke', { name })}
              onClick={() => { onRevoke(allowance.id) }}>{t('revoke2')}</lab.Button>
          </div>
        )
      })}
      <div className={css.sep} />
      <div className={css.menuLabel}>{t('requestsFrom', { agentName })}</div>
      <CapabilityRequests agentName={agentName} granted={granted} viewer={viewer} t={t} onGrant={onGrant} />
      {onOpenAgentProfile !== undefined && (
        <>
          <div className={css.sep} />
          <button type="button" className={css.profileLink} onClick={() => { onOpenAgentProfile(); onClose() }}>
            {t('openAgentPermissions', { agentName })}
          </button>
        </>
      )}
      <div className={css.note}>{t('agentsCannotRaiseTheirOwn')}</div>
    </div>
  )
}
