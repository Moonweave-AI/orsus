/**
 * Unified Session Permission & Capability Popover:
 * - Top: 3-mode Permission Switcher (`Ask for approval` / `Approve for me` / `Full access`) synced with
 *   Session sandbox mode and bound Org Agent autonomy.
 * - Bottom: Active temporary allowances with `Revoke`, quick capability requests, and link to the agent's full Permissions profile.
 */
import type { ReactNode } from 'react'
import { IconCheckOutlineRegular, IconShieldOutlineRegular, Button, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import type { AllowanceEntity } from '../kinds.ts'
import { CapabilityRequests, capabilityLabel, type GrantChoice } from './CapabilityRequests.tsx'
import type { SessionPluginItem } from './container.ts'
import type { CommsSessionKey } from './locales.ts'
import type { SessionTranslate } from './translate.ts'
import css from './SessionPanel.module.css'

const MINUTE = 60_000

/** Unified 3-stance permission mode shared across Session sandbox mode and Org Agent autonomy. */
export type UnifiedPermissionMode = 'ask' | 'auto' | 'full'

/** Legacy access level type retained for prop compatibility. */
export type PluginAccessLevel = 'off' | 'read' | 'ask' | 'write'

const MODES: readonly {
  readonly mode: UnifiedPermissionMode
  readonly labelKey: CommsSessionKey
  readonly descKey: CommsSessionKey
}[] = [
  { mode: 'ask', labelKey: 'modeAsk', descKey: 'modeAskDesc' },
  { mode: 'auto', labelKey: 'modeAuto', descKey: 'modeAutoDesc' },
  { mode: 'full', labelKey: 'modeFull', descKey: 'modeFullDesc' },
]

/** Optional unified permission mode controls of {@link GrantsPopover}. */
export interface SessionPermissionControlsProps {
  /** Active unified permission mode (`ask` / `auto` / `full`), when available. */
  readonly permissionMode?: UnifiedPermissionMode | undefined
  /**
   * Switch the unified permission mode for both Session sandbox and bound Agent autonomy. The callback runs on every
   * choice; a caller confirms a raise to `full` with `FullAccessConfirmation` before applying it.
   */
  readonly onSelectMode?: ((mode: UnifiedPermissionMode) => void) | undefined
  /** Bound agent's current per-capability/plugin permission levels (unused by 3-mode picker). */
  readonly agentPerms?: Readonly<Record<string, PluginAccessLevel>> | undefined
  /** Installed Customize plugins and connectors (unused by 3-mode picker). */
  readonly plugins?: readonly SessionPluginItem[] | undefined
  /** Legacy per-plugin callback (unused by 3-mode picker). */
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

/**
 * Render the unified 3-mode Permission & Allowance Popover. Escape closes it; an allowance never carries over to
 * a branch, and an agent never grants its own access.
 * @param props - permission mode, allowances, callbacks, and copy.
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
  onOpenAgentProfile,
}: GrantsPopoverProps): ReactNode {
  const active = allowances.filter(allowance => allowance.status === 'active')
  const granted = new Set(active.map(allowance => allowance.capability))

  const embedded = onSelectMode !== undefined

  return (
    <div
      className={embedded ? `${css.grants} ${css.grantsEmbedded}` : css.grants}
      role="dialog"
      aria-label={t('grantsAndAccess')}
      onKeyDown={(event) => { if (event.key === 'Escape' && !isComposingKey(event)) onClose() }}
    >
      {onSelectMode !== undefined ? (
        <>
          <div className={css.modeHead}>
            <span className={css.menuLabel}>{t('permissionMode')}</span>
            {onOpenAgentProfile !== undefined && (
              <Button size="xs" variant="ghost" className={css.profileLink} onClick={() => { onOpenAgentProfile(); onClose() }}>
                {t('openAgentPermissions', { agentName })}
              </Button>
            )}
          </div>
          <div className={css.modeSwitcher} role="group" aria-label={t('permissionMode')}>
            {MODES.map(({ mode, labelKey, descKey }) => {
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
                  <span className={css.modeTitle}>{t(labelKey)}</span>
                  <span className={css.modeDesc}>{t(descKey)}</span>
                  {selected && <span className={css.modeCheck}><IconCheckOutlineRegular size={16} aria-hidden="true" /></span>}
                </button>
              )
            })}
          </div>
        </>
      ) : (
        <>
          <div className={css.menuLabel}>{t('activeAllowances')}<span className={css.count}> {active.length}</span></div>
          {active.length === 0 && <div className={css.note}>{t('noActiveAllowancesAsksEach', { agentName })}</div>}
          {active.length > 0 && <div className={css.note}>{t('highRiskAlwaysAsks')}</div>}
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
                <Button size="xs" variant="ghost" disabled={viewer} aria-label={t('revoke', { name })}
                  onClick={() => { onRevoke(allowance.id) }}>{t('revoke2')}</Button>
              </div>
            )
          })}
          <div className={css.sep} />
          <div className={css.menuLabel}>{t('requestsFrom', { agentName })}</div>
          <CapabilityRequests agentName={agentName} granted={granted} viewer={viewer} t={t} onGrant={onGrant} />
          <div className={css.note}>{t('agentsCannotRaiseTheirOwn')}</div>
        </>
      )}
    </div>
  )
}
