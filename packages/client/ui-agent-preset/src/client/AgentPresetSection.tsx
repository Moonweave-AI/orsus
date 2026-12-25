/** Preset selection settings: the roster, its default, mode help, a read-only view of each composition, and the Creator-mode entry. */
import type { ReactNode } from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Button, EmptyState, ErrorState, Checkbox, IconBrowseOutlineRegular, IconEllipsisOutlineRegular, IconPlusOutlineRegular, Input, Menu,
  MenuItemButton, Modal, Sheet, Skeleton, Tag, Tooltip,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { ObservableSnapshot, SnapshotStore } from '@moonweaveai/orsus-client-store'
import type { ManagedAgentPreset, ManagedAgentTool } from '@moonweaveai/orsus-agent-preset-registry/types'
import type { ConfigFormSnapshot } from '@moonweaveai/orsus-client-ui-settings/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { AgentPresetSectionState, ManagedPresetSettings } from './section-store.ts'
import { isBuiltInPreset, presetDisplayText } from './locales.ts'
import { requiresCodingTools } from './settings-store.ts'
import { PresetGuideDialog, presetGuide, trapPresetReaderTab, type PresetGuidePage } from './PresetGuideDialog.tsx'
import css from './AgentPresetSection.module.css'

/** Settings actions and their shared controller state. */
export interface AgentPresetSectionInjected {
  hooks: {
    agentPresetSection: SnapshotStore<AgentPresetSectionState>
    /** Shared Coding Tools preference; off hides the built-in PTC and Minimal cards. */
    developerTools: ObservableSnapshot<boolean>
    /** Accepted Settings values when the Host exposes direct authoring. */
    managedSettings: ObservableSnapshot<ConfigFormSnapshot<ManagedPresetSettings>>
  }
  /** Open a Creator-mode draft, optionally with an unsent authoring request. */
  startCreatorDraft?: (prompt?: string) => void
  load: () => Promise<void>
  /** Open one preset's declared composition in the read-only viewer. */
  view: (id: string) => Promise<void>
  /** Close the read-only viewer. */
  closeView: () => void
  makeDefault: (id: string) => Promise<void>
  /** Write only form-owned presets using the snapshot revision shown during editing. */
  saveManaged?: (presets: readonly ManagedAgentPreset[], revision: number) => Promise<boolean>
}
/** Props assembled by the settings renderer. */
export type AgentPresetSectionProps = PropsRuntime<'settings.section'> & PropsLocale<'settings.agentPreset'> & InjectFace<AgentPresetSectionInjected>

const MANAGED_TOOLS: readonly ManagedAgentTool[] = ['read', 'edit', 'search']
type PresetDraft = Pick<ManagedAgentPreset, 'name' | 'description' | 'instructions' | 'tools'> & { id?: string }
type ManagedRevision = { readonly presets: readonly ManagedAgentPreset[]; readonly revision: number }
const freshDraft = (): PresetDraft => ({ name: '', description: '', instructions: '', tools: MANAGED_TOOLS })

function CardDescription({ text }: { text: string }): ReactNode {
  const ref = useRef<HTMLSpanElement | null>(null)
  const [truncated, setTruncated] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    /* v8 ignore next -- the ref is attached before layout effects run. */
    if (el === null) return
    const measure = () => { setTruncated(el.scrollHeight > el.clientHeight) }
    measure()
    // Card width follows the settings pane, which resizes with the window.
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => { observer.disconnect() }
  }, [text])
  return (
    // Capped near the card's own width: the default half-viewport bubble would
    // spill a description out of the settings dialog and across the app behind it.
    <Tooltip label={text} side="bottom" delayMs={400} disabled={!truncated} maxWidth={360}>
      {/* The empty title stops the card body's native tooltip from climbing to
        this span: a cut-off description answers with one bubble, not two. */}
      <span ref={ref} className={css.cardDesc} title="">{text}</span>
    </Tooltip>
  )
}

/** Render the roster with its default, mode help, composition viewer, and the guidance to Creator mode.
 * @param props Settings actions, snapshot hooks and localized text.
 * @returns The preset settings section.
 */
export function AgentPresetSection({
  useAgentPresetSection, load, view, closeView, makeDefault, startCreatorDraft,
  close: closeSettings, fullPage, useDeveloperTools, useManagedSettings, saveManaged, t,
}: AgentPresetSectionProps) {
  const state = useAgentPresetSection(value => value)
  const developerTools = useDeveloperTools(enabled => enabled)
  const config = useManagedSettings(value => value)
  const savedPresets = config.value?.managedPresets
  const managed = saveManaged !== undefined && config.writable && config.revision !== undefined && savedPresets !== undefined
    ? { presets: savedPresets, revision: config.revision } : undefined
  const [guide, setGuide] = useState<{
    content: NonNullable<ReturnType<typeof presetGuide>>
    page: PresetGuidePage
  } | null>(null)
  const viewTrigger = useRef<HTMLButtonElement | null>(null)
  const menuTrigger = useRef<HTMLButtonElement | null>(null)
  const [actionMenu, setActionMenu] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; direct?: ManagedRevision } | null>(null)
  const [draft, setDraft] = useState<{ preset: PresetDraft; direct?: ManagedRevision } | null>(null)
  const [writing, setWriting] = useState(false)
  const [writeFailed, setWriteFailed] = useState(false)
  const closeViewOnUnmount = useRef(closeView)
  useEffect(() => { void load() }, [load])
  useLayoutEffect(() => { closeViewOnUnmount.current = closeView }, [closeView])
  useEffect(() => () => { closeViewOnUnmount.current() }, [])
  const closeViewer = () => { closeView(); viewTrigger.current?.focus() }
  const viewed = state.view
  const viewedRow = viewed === null ? undefined : state.rows.find(row => row.id === viewed.id)
  const viewedTitle = viewed === null ? '' : viewedRow === undefined ? viewed.title : presetDisplayText(viewedRow, t).name
  // Creator mode authors presets in conversation; it needs the flow to land a
  // session in and the self-referential preset on the roster.
  const creator = startCreatorDraft !== undefined && state.rows.some(row => row.id === 'cordis') ? startCreatorDraft : undefined
  const deleting = state.rows.find(row => row.id === deleteTarget?.id && !row.isDefault && !isBuiltInPreset(row))
  const startDraft = (preset: PresetDraft = freshDraft(), direct = managed) => {
    setWriteFailed(false)
    setDraft({ preset, ...direct === undefined ? {} : { direct } })
  }
  const beginAuthoring = (action: 'duplicate' | 'edit' | 'override' | 'delete', id: string) => {
    closeSettings()
    creator?.(t(`presetPrompt.${action}`, { id: JSON.stringify(id) }))
  }
  const closeDelete = () => {
    if (writing) return
    setDeleteTarget(null)
    requestAnimationFrame(() => { menuTrigger.current?.focus() })
  }
  const persist = async (presets: readonly ManagedAgentPreset[], revision: number, close: () => void) => {
    if (writing || saveManaged === undefined) return
    setWriting(true)
    setWriteFailed(false)
    try {
      if (await saveManaged(presets, revision)) close()
      else setWriteFailed(true)
    } catch { setWriteFailed(true) }
    finally { setWriting(false) }
  }
  const saveDraft = () => {
    if (draft === null || draft.preset.name.trim() === '') return
    const { id, name, description, instructions, tools } = draft.preset
    const copy = { name: name.trim(), description: description.trim(), instructions: instructions.trim() }
    if (draft.direct === undefined) {
      closeSettings()
      creator?.(t('presetPrompt.create', { spec: JSON.stringify(copy, null, 2) }))
      return
    }
    const next = { ...copy, id: id ?? `personal-${Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')).join('')}`, tools }
    const { presets, revision } = draft.direct
    const updatedPresets = id === undefined ? [...presets, next] : presets.map(preset => preset.id === id ? next : preset)
    void persist(updatedPresets, revision, () => { setDraft(null) })
  }
  /* The custom group is where a preset of one's own appears, so its entry
     stays on screen even while the group is empty. */
  const creatorButton = creator === undefined
    ? null
    : (
      <Button
        variant="ghost"
        size="sm"
        className={css.creatorButton}
        icon={<IconPlusOutlineRegular size={14} />}
        disabled={state.saving}
        onClick={() => { closeSettings(); creator() }}
      >
        {t('creatorDraft')}
      </Button>
    )
  // With no roster to keep on screen, a failed read is the whole section.
  const unread = state.status === 'error' && state.rows.length === 0
  const nothingListed = state.status === 'ready' && managed === undefined && creator === undefined
    && !state.rows.some(row => developerTools || !requiresCodingTools(row))
  return <section className={css.section} data-full-page={fullPage || undefined}>
    {!fullPage && <h2 className={css.title}>{t('nav')}</h2>}
    {!fullPage && <p className={css.intro}>{t('sectionIntro')}</p>}
    {unread ? <ErrorState title={t('loadFailedTitle')} desc={t('loadFailedBody', { error: state.error ?? '' })} retryLabel={t('retry')}
      onRetry={() => { void load() }} />
      : state.error === null ? null : <p className={css.error} role="alert">{state.error}</p>}
    {state.status === 'error' && !unread ? <Button variant="secondary" size="sm" onClick={() => { void load() }}>{t('retry')}</Button> : null}
    {nothingListed && <EmptyState illustration="agents" title={t('emptyTitle')} body={t('emptyBody')} />}
    {(state.status === 'idle' || state.status === 'loading') && state.rows.length === 0 ? <div className={css.loading} role="status">
      <span className={css.srOnly}>{t('loadingPresets')}</span>
      {[0, 1, 2].map(row => <Skeleton key={row} height={32} width="100%" />)}
    </div> : null}
    {!unread && ([true, false] as const).map((builtIn) => {
      const rows = state.rows.filter(row => isBuiltInPreset(row) === builtIn
        && (developerTools || !requiresCodingTools(row)))
      const entry = builtIn ? null : creatorButton
      if (rows.length === 0 && entry === null && (builtIn || managed === undefined)) return null
      return <section key={String(builtIn)} className={css.group}>
        <div className={css.groupTitle}>
          <h3 className={css.groupHead}>{t(builtIn ? 'builtInGroup' : 'customGroup')}</h3>
          {fullPage && ((!builtIn && managed !== undefined) || (builtIn && managed === undefined && creator !== undefined)) && <Button variant="primary" size="sm"
            icon={<IconPlusOutlineRegular size={14} />} disabled={state.saving || state.status !== 'ready'}
            onClick={() => { startDraft() }}>{t('newPreset')}</Button>}
        </div>
        {rows.length === 0 ? null : <ul className={css.cards}>
          {rows.map((row) => {
            const display = presetDisplayText(row, t)
            const owned = managed?.presets.find(preset => preset.id === row.id)
            const help = presetGuide(row.id, builtIn ? 'system' : 'user')
            const selectionAction = row.broken !== undefined ? t('brokenBadge')
              : t(row.isDefault ? 'inUse' : 'setDefault')
            return <li key={row.id} data-agent-preset-id={row.id} className={[
              css.card, row.broken === undefined ? undefined : css.cardBroken,
              row.isDefault ? css.cardActive : undefined,
            ].filter(Boolean).join(' ')}>
              <button type="button" className={css.cardMain} aria-pressed={row.isDefault}
                disabled={row.isDefault || (row.broken === undefined && state.saving)}
                aria-disabled={row.broken !== undefined} aria-label={`${selectionAction}: ${display.name}`} title={selectionAction}
                onClick={() => { if (row.broken === undefined) void makeDefault(row.id) }}>
                {fullPage && <span className={css.presetMark} aria-hidden="true">{Array.from(display.name)[0]}</span>}
                <span className={css.cardHead}>
                  <span className={css.cardIdentity}>
                    <span className={css.cardName} title={display.name}>{display.name}</span>
                    {row.broken === undefined ? null : <span className={css.brokenBadge}>
                      {t('brokenBadge')}<span className={css.brokenTip} aria-hidden="true">{row.broken}</span>
                    </span>}
                    {/* On the full page the group heading already names the origin. */}
                    {fullPage && !row.isDefault ? null : <Tag tone={row.isDefault ? 'solid' : 'outline'}>
                      {row.isDefault ? t('inUse') : t(builtIn ? 'builtInGroup' : 'customGroup')}
                    </Tag>}
                  </span>
                  <code className={css.cardId} title={row.id}>{row.id}</code>
                </span>
                <CardDescription text={display.description ?? t('noDescription')} />
                {row.broken === undefined ? null : <span className={css.cardBrokenReason} role="alert">{row.broken}</span>}
              </button>
              <div className={css.cardFoot}>
                {help === undefined ? null : <div className={css.cardHelp}>
                  <Button variant="ghost" size="xs" aria-label={`${t('modeExplanation')}: ${display.name}`}
                    onClick={() => { setGuide({ content: help, page: 'explanation' }) }}>{t('modeExplanation')}</Button>
                  <Button variant="ghost" size="xs" aria-label={`${t('howToUse')}: ${display.name}`}
                    onClick={() => { setGuide({ content: help, page: 'usage' }) }}>{t('howToUse')}</Button>
                </div>}
                {!fullPage ? <Button variant="ghost" size="xs" icon={<IconBrowseOutlineRegular />} title={t('view')} aria-label={`${t('view')}: ${display.name}`}
                  onClick={(event) => { viewTrigger.current = event.currentTarget; void view(row.id) }} /> : <Menu open={actionMenu === row.id} align="end" portal autoFocus onClose={() => { setActionMenu(null) }}
                  anchor={<Button variant="ghost" size="xs" icon={<IconEllipsisOutlineRegular aria-hidden="true" />} aria-label={t('presetActions', { name: display.name })}
                    aria-haspopup="menu" aria-expanded={actionMenu === row.id}
                    onClick={(event) => {
                      menuTrigger.current = event.currentTarget
                      setActionMenu(current => current === row.id ? null : row.id)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowDown' && actionMenu !== row.id) {
                        event.preventDefault()
                        menuTrigger.current = event.currentTarget
                        setActionMenu(row.id)
                      }
                    }} />}>
                  <MenuItemButton disabled={row.isDefault || row.broken !== undefined || state.saving}
                    onSelect={() => { setActionMenu(null); void makeDefault(row.id) }}>{t('setDefault')}</MenuItemButton>
                  {(owned !== undefined || creator !== undefined) && row.broken === undefined && <MenuItemButton
                    onSelect={() => {
                      setActionMenu(null)
                      if (owned === undefined) beginAuthoring('duplicate', row.id)
                      else startDraft({ name: t('copyName', { name: owned.name }), description: owned.description, instructions: owned.instructions, tools: owned.tools })
                    }}>{t('duplicatePreset')}</MenuItemButton>}
                  {(owned !== undefined || creator !== undefined) && <MenuItemButton
                    onSelect={() => {
                      setActionMenu(null)
                      if (owned === undefined) beginAuthoring(builtIn ? 'override' : 'edit', row.id)
                      else startDraft(owned)
                    }}>{t(owned === undefined ? 'editPreset' : 'editManaged')}</MenuItemButton>}
                  <MenuItemButton onSelect={() => {
                    setActionMenu(null); viewTrigger.current = menuTrigger.current; void view(row.id)
                  }}>{t('view')}</MenuItemButton>
                  {(owned !== undefined || creator !== undefined) && !builtIn && <MenuItemButton disabled={row.isDefault || state.saving}
                    onSelect={() => {
                      setActionMenu(null)
                      setWriteFailed(false)
                      setDeleteTarget({ id: row.id, ...owned === undefined || managed === undefined ? {} : { direct: managed } })
                    }}>{t('deletePreset')}</MenuItemButton>}
                </Menu>}
              </div>
            </li>
          })}
        </ul>}
        {entry}
      </section>
    })}
    {guide === null ? null : <PresetGuideDialog guide={guide.content} initialPage={guide.page} t={t} onClose={() => { setGuide(null) }} />}
    <Sheet open={draft !== null} className={css.presetSheet as string} onClose={() => { if (!writing) setDraft(null) }}
      closeLabel={t('close')} title={t(draft?.preset.id === undefined ? 'newPreset' : 'editManaged')} footer={<>
        <Button variant="ghost" disabled={writing} onClick={() => { setDraft(null) }}>{t('cancel')}</Button>
        <Button variant="primary" disabled={writing || draft?.preset.name.trim() === ''}
          onClick={saveDraft}>{t(draft?.direct === undefined ? 'reviewPreset' : 'savePreset')}</Button>
      </>}>
      {draft && <div className={css.authoringForm}>
        {writeFailed && <p role="alert">{t('savePresetFailed')}</p>}
        <label>{t('presetName')}
          <Input autoFocus required maxLength={120} disabled={writing} value={draft.preset.name}
            onChange={(event) => { setDraft({ ...draft, preset: { ...draft.preset, name: event.target.value } }) }} />
        </label>
        <label>{t('presetDescription')}
          <Input maxLength={400} disabled={writing} value={draft.preset.description}
            onChange={(event) => { setDraft({ ...draft, preset: { ...draft.preset, description: event.target.value } }) }} />
        </label>
        <label>{t('presetInstructions')}
          <textarea maxLength={16000} disabled={writing} value={draft.preset.instructions} rows={4}
            onChange={(event) => { setDraft({ ...draft, preset: { ...draft.preset, instructions: event.target.value } }) }} />
        </label>
        <p>{t(draft.direct === undefined ? 'reviewPresetDescription' : 'instructionsDescription')}</p>
        {draft.direct !== undefined && <fieldset className={css.tools} disabled={writing}>
          <legend>{t('presetTools')}</legend>
          {MANAGED_TOOLS.map(tool => <Checkbox key={tool} label={t(`presetTool.${tool}`)} checked={draft.preset.tools.includes(tool)} onChange={(checked) => {
            const tools = checked ? [...draft.preset.tools, tool] : draft.preset.tools.filter(value => value !== tool)
            setDraft({ ...draft, preset: { ...draft.preset, tools } })
          }} />)}
          <p>{t('presetDefaults')}</p>
        </fieldset>}
      </div>}
    </Sheet>
    <Modal open={deleting !== undefined} onClose={closeDelete} closeLabel={t('close')}
      title={t('deletePreset')} footer={<>
        <Button variant="ghost" autoFocus disabled={writing} onClick={closeDelete}>{t('close')}</Button>
        <Button variant={deleteTarget?.direct === undefined ? 'primary' : 'danger-solid'} disabled={writing} onClick={() => {
          if (deleting === undefined) return
          const direct = deleteTarget?.direct
          if (direct === undefined) beginAuthoring('delete', deleting.id)
          else {
            const updatedPresets = direct.presets.map(preset => preset.id === deleting.id ? { ...preset, archived: true } : preset)
            void persist(updatedPresets, direct.revision, closeDelete)
          }
        }}>{t(deleteTarget?.direct === undefined ? 'reviewDeletion' : 'deletePreset')}</Button>
      </>}>
      {deleting && <p>{t(deleteTarget?.direct === undefined ? 'reviewDeletionDescription' : 'deleteManagedDescription', { name: presetDisplayText(deleting, t).name })}</p>}
      {writeFailed && <p role="alert">{t('savePresetFailed')}</p>}
    </Modal>
    <Modal open={viewed !== null} onClose={closeViewer} closeLabel={t('close')}
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closeViewer()
        } else trapPresetReaderTab(event)
      }}
      title={viewed === null ? '' : `${t('view')} · ${viewedTitle}`} className={css.dialog as string}
      footer={<Button variant="ghost" autoFocus onClick={closeViewer}>{t('close')}</Button>}>
      {viewed === null ? null : <pre className={css.viewerCode}>{viewed.content}</pre>}
    </Modal>
  </section>
}
