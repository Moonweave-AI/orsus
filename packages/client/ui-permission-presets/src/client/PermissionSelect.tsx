import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import clsx from 'clsx'
import {
  IconChevronDownOutlineRegular,
  Menu,
  PermissionIconAutoReviewRegular,
  PermissionIconFullAccessRegular,
  PermissionIconReadOnlyRegular,
  PermissionIconWorkspaceWriteRegular,
  RiskConfirmation,
  Button,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { MenuEntry } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  HostObservable, InjectFace, PropsLocale, PropsRuntime,
} from '@moonweaveai/orsus-client-ui-slots'
import type { PresetOption } from '@moonweaveai/orsus-permission-presets/client'
// Type-only: pulls the conversation-owned permission slot declaration and
// the standard session projection hook into this package's Client face.
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type { PermissionCatalogState } from './catalog.ts'
import { PERMISSION_ACCESS_NS } from './locales.ts'
import {
  AUTO_REVIEW_PRESET as AUTO_REVIEW,
  displayPermissionPreset,
  displayPermissionPresetDescription,
  FULL_ACCESS_PRESET as FULL_ACCESS,
  riskCopy,
} from './presentation.ts'
import css from './PermissionSelect.module.css'

/* Permission glyphs follow currentColor so the trigger and menu rows tint the
   shared product artwork with their own text color. */

const permissionGlyphs = new Map<string, ReactNode>([
  ['read-only', <PermissionIconReadOnlyRegular />],
  ['workspace-write', <PermissionIconWorkspaceWriteRegular />],
  [FULL_ACCESS, <PermissionIconFullAccessRegular />],
  [AUTO_REVIEW, <PermissionIconAutoReviewRegular />],
])

/** Glyph for a permission option value; host-configured names outside the design set get none. */
function permissionGlyph(value: string): ReactNode | undefined {
  return permissionGlyphs.get(value)
}

function permissionLabel(
  value: string,
  name: string,
  t: PermissionSelectProps['t'],
): string {
  if (value === AUTO_REVIEW) return t('auto.label')
  return displayPermissionPreset(value, name, key => t(key))
}

function optionBadge(value: string, t: PermissionSelectProps['t']): string | undefined {
  if (value === 'workspace-write') return t('badge.recommended')
  if (value === FULL_ACCESS) return t('badge.highRisk')
  if (value === AUTO_REVIEW) return t('auto.badge')
  return undefined
}

/** Resolve locale-owned copy for built-in presets and Auto review; preserve host copy for custom presets. */
function optionDescription(
  option: PresetOption,
  t: PermissionSelectProps['t'],
): string | undefined {
  if (option.value === AUTO_REVIEW) return t('auto.description')
  return displayPermissionPresetDescription(option.value, option.description, key => t(key))
}

/** Business face injected by the permission package's slot registration. */
export interface PermissionSelectInjected {
  hooks: {
    /** One process catalog shared with the slash popup. */
    permissionCatalog: HostObservable<PermissionCatalogState>
  }
  /** Submit one current-session preset through the existing command writer. */
  select: (preset: string) => Promise<boolean>
}

/** Complete props derived from the conversation slot, injected hooks, and locale. */
export type PermissionSelectProps =
  PropsRuntime<'conversation.input.permission' | 'conversation.side.permission'>
  & InjectFace<PermissionSelectInjected>
  & PropsLocale<typeof PERMISSION_ACCESS_NS>

function sourceLabel(
  source: 'workspace_default' | 'agent_override' | 'session_override' | undefined,
  t: PermissionSelectProps['t'],
): string | undefined {
  switch (source) {
    case 'workspace_default': return t('source.workspaceDefault')
    case 'agent_override': return t('source.agentOverride')
    case 'session_override': return t('source.sessionOverride')
    case undefined: return undefined
  }
}

export function PermissionSelect({
  locked, select, usePermissionCatalog, useProjection, t,
}: PermissionSelectProps) {
  const selection = useProjection('permissions')
  const catalog = usePermissionCatalog(state => state.value)
  const [pick, setPick] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [confirmation, setConfirmation] = useState<string | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)

  const visibleOptions = catalog?.options ?? []

  useEffect(() => {
    if (!locked && selection !== undefined && catalog !== null
      && (confirmation === null || visibleOptions.some(option => option.value === confirmation))) return
    setOpen(false)
    setAcknowledged(false)
    setConfirmation(null)
  }, [catalog, confirmation, locked, selection])

  if (selection === undefined || catalog === null) return null

  const currentValue = pick !== null && visibleOptions.some(option => option.value === pick)
    ? pick : selection.currentValue
  const current = visibleOptions.find(option => option.value === currentValue)
  const currentLabel = current === undefined
    ? permissionLabel(currentValue, currentValue, t)
    : permissionLabel(current.value, current.name, t)
  const busy = pick !== null || confirmation !== null
  const inheritanceLabel = sourceLabel(selection.source, t)
  const triggerTitle = [
    currentLabel,
    current === undefined ? undefined : optionDescription(current, t),
    inheritanceLabel,
  ].filter((part): part is string => part !== undefined).join(' · ')

  const items: MenuEntry[] = visibleOptions.map((option) => {
    const icon = permissionGlyph(option.value)
    const label = permissionLabel(option.value, option.name, t)
    const badge = optionBadge(option.value, t)
    const description = optionDescription(option, t)
    const titleNode = badge === undefined
      ? <span className={css.optionLabelText}>{label}</span>
      : (
        <span className={css.optionLabel} aria-label={`${label} ${badge}`}>
          <span className={css.optionLabelText}>{label}</span>
          <span className={css.badge}>{badge}</span>
        </span>
      )
    return {
      id: option.value,
      label: description === undefined
        ? (badge === undefined ? label : titleNode)
        : (
          <span className={css.optionBody}>
            {titleNode}
            <span className={css.optionDescription}>{description}</span>
          </span>
        ),
      ...icon === undefined ? {} : { icon },
    }
  })

  const submit = (id: string): void => {
    setPick(id)
    void select(id)
      .catch(() => false)
      .then(() => { setPick(null) })
  }

  const choose = (id: string): void => {
    setOpen(false)
    if (id === selection.currentValue) return
    if (id === FULL_ACCESS || id === AUTO_REVIEW) {
      setAcknowledged(false)
      setConfirmation(id)
      return
    }
    submit(id)
  }

  const closeConfirmation = (): void => {
    setAcknowledged(false)
    setConfirmation(null)
  }

  const confirmSelection = (id: string): void => {
    closeConfirmation()
    submit(id)
  }

  const risk = riskCopy(confirmation, t)

  return (
    <>
      <Menu
        open={open}
        items={items}
        selectedId={currentValue}
        onSelect={choose}
        onClose={() => { setOpen(false) }}
        side="top"
        portal
        anchor={
          <Button
            size="xs"
            className={css.trigger}
            data-ask-first={currentValue === 'read-only' ? 'true' : undefined}
            data-inheritance-source={selection.source}
            aria-label={inheritanceLabel === undefined ? t('mode', { name: currentLabel }) : `${t('mode', { name: currentLabel })} (${inheritanceLabel})`}
            title={triggerTitle}
            disabled={locked || busy}
            onClick={() => { setOpen(!open) }}
          >
            {permissionGlyph(currentValue) !== undefined && (
              <span className={css.triggerIcon} aria-hidden>{permissionGlyph(currentValue)}</span>
            )}
            <span className={css.triggerLabel}>{currentLabel}</span>
            <span className={clsx(css.chevron, open && css.chevronOpen)} aria-hidden>
              <IconChevronDownOutlineRegular />
            </span>
          </Button>
        }
      />
      {confirmation !== null && (
        <RiskConfirmation
          open
          title={risk.title}
          description={risk.description}
          acknowledgeLabel={risk.acknowledgeLabel}
          cancelLabel={t('confirm.cancel')}
          closeLabel={t('close')}
          confirmLabel={risk.confirmLabel}
          acknowledged={acknowledged}
          disabled={locked}
          onAcknowledgedChange={setAcknowledged}
          onCancel={closeConfirmation}
          onConfirm={() => { confirmSelection(confirmation) }}
        />
      )}
    </>
  )
}
