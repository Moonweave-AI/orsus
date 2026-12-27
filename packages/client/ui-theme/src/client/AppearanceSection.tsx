/**
 * Settings Appearance page: color mode with light and dark theme slots, the
 * theme gallery with the member's own themes, the theme builder and sharing,
 * typography, density, shape, motion, and reset. Every change applies at once
 * and syncs through the member's preferences.
 */
import { useEffect, useId, useState, useSyncExternalStore, type JSX } from 'react'
import { ErrorBar,
  EmptyState, Button, ConfirmDialog, Switch, SegmentedControl, kit,
  IconCopyOutlineRegular, IconDownloadOutlineRegular, IconEditOutlineRegular, IconShareOutlineRegular, IconTrashOutlineRegular,
  isComposingKey,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import {
  APPEARANCE_DENSITIES, APPEARANCE_MODES, BASE_SIZE_MAX, BASE_SIZE_MIN, LINE_SPACINGS, MESSAGE_DISPLAYS, MOTIONS, SHAPES, UI_FONTS,
  type AppearancePrefs,
} from '../member-appearance.ts'
import { FONT_SIZE_SPECS, type FontRole, type ThemeAccent } from '../theme-settings.ts'
import type { ThemeSnapshot } from './index.ts'
import {
  DEFAULT_THEME_SPEC, encodeThemeString, generateTheme, presetTokens, THEME_PRESETS, type ThemeSpec, type ThemeTokenMap,
} from '../theme-spec.ts'
import type { MemberAppearanceService, StoredTheme } from './member-service.ts'
import { AccentPicker } from './AccentPicker.tsx'
import { ImportTheme } from './ImportTheme.tsx'
import { ThemeBuilder } from './ThemeBuilder.tsx'
import { ThemePreview } from './ThemePreview.tsx'
import css from './AppearanceSection.module.css'

type T = TranslateNS<'settings.theme'>

/** Host-side effects the section triggers, replaceable in tests. */
export interface AppearanceEffects {
  /** Copy text to the clipboard; resolves whether it succeeded. */
  copyText: (text: string) => Promise<boolean>
  /** Offer a file for download. */
  downloadText: (fileName: string, text: string) => void
  /** Whether this runtime can render a translucent sidebar. */
  translucentSidebar: boolean
}

/** The appearance fields the Host stores, read from and written through the theme service. */
export interface HostAppearance {
  /** Subscribe to theme changes; the returned function removes the listener. */
  subscribe: (listener: () => void) => () => void
  /** @returns the live theme snapshot, stable until the next change. */
  getSnapshot: () => ThemeSnapshot
  /** @returns whether the Host offers the fields and accepts writes. */
  access: () => 'hidden' | 'readonly' | 'writable'
  /** @returns the stored text font list. */
  textFontList: () => string
  /** @param accent - preset, or the theme default. @returns whether the Host accepted it. */
  setAccent: (accent: ThemeAccent) => Promise<boolean>
  /** @param role - font role. @param px - size within the role's range. @returns whether the Host accepted it. */
  setFontSize: (role: FontRole, px: number) => Promise<boolean>
  /** @param role - font role. @param value - comma-separated families. @returns whether the Host accepted it. */
  setFontFamily: (role: FontRole, value: string) => Promise<boolean>
  /** @returns whether the Host restored its defaults. */
  reset: () => Promise<boolean>
}

/** Props of {@link AppearanceSection}. */
export interface AppearanceSectionProps {
  /** Localized text. */
  t: T
  /** The member preference mirror. */
  service: MemberAppearanceService
  /** Host-side effects. */
  effects: AppearanceEffects
  /** Accent, fonts, and code and terminal sizes. */
  host: HostAppearance
}

/** One gallery entry: a built-in preset or a member theme. */
interface Entry {
  id: string
  name: string
  scheme: 'light' | 'dark'
  spec: ThemeSpec
  tokens: ThemeTokenMap
  custom: StoredTheme | undefined
}

/** Windows-safe `.theme.json` file name for a saved theme title. */
function themeDownloadName(name: string): string {
  const stem = name.replace(/[<>:"/\\|?*\u0000-\u001f]+/gu, '-').replace(/^[.\s]+|[.\s]+$/gu, '')
  const safe = stem === '' || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu.test(stem) ? 'theme' : stem
  return `${safe}.theme.json`
}

/**
 * Render the Appearance page.
 * @param props - copy, mirror, Host fields, and effects.
 * @returns the page, or a status line while preferences load or are unavailable.
 */
export function AppearanceSection({ t, service, effects, host }: AppearanceSectionProps) {
  const state = useSyncExternalStore(service.subscribe, service.getSnapshot)
  const theme = useSyncExternalStore(host.subscribe, host.getSnapshot)
  const [hostFailed, setHostFailed] = useState(false)
  const [defaultFullWidth, setDefaultFullWidth] = kit.useDefaultFullWidth()
  const effectiveFullWidth = state.view?.appearance.fullWidth ?? state.view?.appearance.fullWidthByDefault ?? defaultFullWidth
  useEffect(() => {
    document.body.dataset.layoutFullWidth = effectiveFullWidth ? 'true' : 'false'
  }, [effectiveFullWidth])
  const handleDefaultFullWidth = (next: boolean): void => {
    setDefaultFullWidth(next)
    document.body.dataset.layoutFullWidth = next ? 'true' : 'false'
    void service.update({ fullWidth: next })
  }
  const labT = kit.useLabT()
  const docScheme = kit.useLabTheme()
  const id = useId()
  const [builder, setBuilder] = useState<{ id?: string; name: string; spec: ThemeSpec } | undefined>()
  const [importing, setImporting] = useState(false)
  const [removing, setRemoving] = useState<StoredTheme>()
  const [resetting, setResetting] = useState(false)
  const [notice, setNotice] = useState<string>()
  if (state.status === 'loading') return <p className={css.status} role="status">{t('member.loading')}</p>
  if (state.view === undefined) {
    return <div role="status">
      <EmptyState illustration="missing" title={t('member.unavailableTitle')} body={t('member.unavailable')} />
    </div>
  }
  const { appearance: a, themes } = state.view
  const entries: Entry[] = [
    ...THEME_PRESETS.map(preset => ({
      id: preset.id, name: t(`member.preset.${preset.id}` as never), scheme: preset.colorScheme,
      spec: preset.spec, tokens: presetTokens(preset), custom: undefined,
    })),
    ...themes.map((theme) => {
      const { colorScheme, tokens } = generateTheme(theme.spec)
      return { id: theme.id, name: theme.name, scheme: colorScheme, spec: theme.spec, tokens, custom: theme }
    }),
  ]
  const lightEntries = entries.filter(entry => entry.scheme === 'light')
  const darkEntries = entries.filter(entry => entry.scheme === 'dark')
  const activeScheme = a.mode === 'system' ? docScheme : a.mode
  const galleries = activeScheme === 'dark'
    ? [
      { scheme: 'dark' as const, label: t('member.gallery.dark'), items: darkEntries },
      { scheme: 'light' as const, label: t('member.gallery.light'), items: lightEntries },
    ]
    : [
      { scheme: 'light' as const, label: t('member.gallery.light'), items: lightEntries },
      { scheme: 'dark' as const, label: t('member.gallery.dark'), items: darkEntries },
    ]
  const takenNames = (except?: string): string[] => themes.filter(theme => theme.id !== except).map(theme => theme.name.toLowerCase())
  const change = (patch: Parameters<MemberAppearanceService['update']>[0]): void => { void service.update(patch) }
  const choose = (entry: Entry): void => {
    change(entry.scheme === 'dark'
      ? { darkThemeId: entry.id, ...a.mode === 'light' ? { mode: 'dark' as const } : {} }
      : { lightThemeId: entry.id, ...a.mode === 'dark' ? { mode: 'light' as const } : {} })
  }
  const isActive = (entry: Entry): boolean => entry.id === (entry.scheme === 'dark' ? a.darkThemeId : a.lightThemeId)
    && (a.mode === 'system' || a.mode === entry.scheme)
  const save = async (existing: string | undefined, name: string, spec: ThemeSpec): Promise<string | undefined> => {
    const result = await service.saveTheme({ ...existing === undefined ? {} : { id: existing }, name, spec })
    return 'error' in result ? result.error : undefined
  }
  const copy = async (theme: Entry): Promise<void> => {
    setNotice((await effects.copyText(encodeThemeString(theme.spec, theme.name))) ? t('member.theme.copied') : t('member.theme.copyFailed'))
  }
  const slot = (scheme: 'light' | 'dark'): JSX.Element => (
    <div className={css.slot}>
      <span className={css.slotLabel}>{t(`member.slot.${scheme}`)}</span>
      <div className={css.slotControl}>
        <kit.SelectMenu
          ariaLabel={t(`member.slot.${scheme}`)}
          value={scheme === 'dark' ? a.darkThemeId : a.lightThemeId}
          options={entries.filter(entry => entry.scheme === scheme).map(entry => ({ id: entry.id, label: entry.name }))}
          onChange={(next) => { change(scheme === 'dark' ? { darkThemeId: next } : { lightThemeId: next }) }}
        />
      </div>
    </div>
  )
  const choice = <V extends string>(
    key: string, value: V, options: readonly V[], label: (v: V) => string, onChange: (v: V) => void,
  ): JSX.Element => (
    <SegmentedControl id={`${id}-${key}`} label={t(`member.${key}` as never)} value={value}
      options={options.map(option => ({ value: option, label: label(option) }))} onChange={onChange} />
  )
  const hostAccess = host.access()
  const hostLocked = hostAccess !== 'writable'
  const saveHost = (write: Promise<boolean>): void => {
    setHostFailed(false)
    void write.then((accepted) => { if (!accepted) setHostFailed(true) }, () => { setHostFailed(true) })
  }
  const fontList = (key: string, label: string, value: string, placeholder: string, onCommit: (next: string) => void): JSX.Element => (
    <div className={css.textField}>
      <kit.Input type="text" key={`${key}:${value}`} defaultValue={value} spellCheck={false} autoComplete="off" maxLength={200}
        placeholder={placeholder} aria-label={label} disabled={hostLocked}
        onBlur={(event) => { if (event.target.value !== value) onCommit(event.target.value) }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !isComposingKey(event)) event.currentTarget.blur()
        }} />
    </div>
  )
  const sizeRow = (role: 'code' | 'terminal'): JSX.Element => (
    <div className={css.row}><span>{t(`fontSize.${role}.title`)}</span>
      <kit.Slider min={FONT_SIZE_SPECS[role].min} max={FONT_SIZE_SPECS[role].max} step={1} value={theme.fontSizes[role]}
        ariaLabel={t(`fontSize.${role}.title`)} unit={t('member.typography.pxUnit')} disabled={hostLocked}
        onChange={(px) => { saveHost(host.setFontSize(role, px)) }} />
    </div>
  )
  const usedSlots = (theme: StoredTheme): string => [
    ...a.lightThemeId === theme.id ? [t('member.delete.slot.light')] : [],
    ...a.darkThemeId === theme.id ? [t('member.delete.slot.dark')] : [],
  ].join(' / ')
  return (
    <div className={css.page}>
      {state.error !== undefined && <ErrorBar>{t('member.saveFailed', { message: state.error })}</ErrorBar>}
      <p className={css.scope}>{t('member.scope')}</p>
      <section className={css.group} aria-label={t('member.mode')}>
        <div className={css.row}>
          <div><h2>{t('member.mode')}</h2><p>{t('member.mode.description')}</p></div>
          {choice('mode', a.mode, APPEARANCE_MODES, m => t(`member.mode.${m}`), (mode) => { change({ mode }) })}
        </div>
        {a.mode === 'system' && <div className={css.slots}>{slot('light')}{slot('dark')}</div>}
      </section>
      {hostAccess !== 'hidden' && theme.appearance !== undefined && <section className={css.group} aria-label={t('accent.title')}>
        <div className={css.row}>
          <div><h2>{t('accent.title')}</h2><p>{t('accent.description')}</p></div>
          <AccentPicker t={t} accent={theme.appearance.accent} disabled={hostLocked}
            onChange={(accent) => { saveHost(host.setAccent(accent)) }} />
        </div>
        <p>{t('member.host.note')}</p>
        {hostFailed && <ErrorBar onDismiss={() => { setHostFailed(false) }}>{t('member.host.saveFailed')}</ErrorBar>}
      </section>}
      <section className={css.group} aria-label={t('member.gallery')}>
        <div className={css.row}>
          <h2>{t('member.gallery')}<small>{t('member.gallery.count', { n: String(entries.length) })}</small></h2>
          <span className={css.actions}>
            <Button size="sm" onClick={() => { setImporting(true) }}>{t('member.theme.import')}</Button>
            <Button size="sm" variant="primary" onClick={() => { setBuilder({ name: '', spec: DEFAULT_THEME_SPEC }) }}>{t('member.theme.new')}</Button>
          </span>
        </div>
        {notice !== undefined && <p role="status" className={css.notice}>{notice}</p>}
        {galleries.map(gallery => (
          <div key={gallery.scheme} className={css.subGallery}>
            <h3 className={css.subHeading}>{gallery.label}</h3>
            <ul className={css.grid}>
              {gallery.items.map(entry => (
                <li key={entry.id} className={css.card} data-active={isActive(entry) || undefined}>
                  <button type="button" className={css.pick} aria-pressed={isActive(entry)} aria-label={entry.name} onClick={() => { choose(entry) }}>
                    <ThemePreview tokens={entry.tokens} />
                    <span className={css.name}>{entry.name}{isActive(entry) && <em>{t('member.theme.active')}</em>}</span>
                  </button>
                  <span className={css.cardActions}>
                    <Button size="sm" variant="ghost" aria-label={`${t('member.theme.duplicate')} ${entry.name}`} title={t('member.theme.duplicate')} onClick={() => {
                      setBuilder({ name: t('member.theme.copyName', { name: entry.name }), spec: entry.spec })
                    }}><IconCopyOutlineRegular size={14} /></Button>
                    <Button size="sm" variant="ghost" aria-label={`${t('member.theme.copy')} ${entry.name}`} title={t('member.theme.copy')} onClick={() => { void copy(entry) }}>
                      <IconShareOutlineRegular size={14} />
                    </Button>
                    {entry.custom !== undefined && <>
                      <Button size="sm" variant="ghost" aria-label={`${t('member.theme.edit')} ${entry.name}`} title={t('member.theme.edit')} onClick={() => { setBuilder({ id: entry.id, name: entry.name, spec: entry.spec }) }}>
                        <IconEditOutlineRegular size={14} />
                      </Button>
                      <Button size="sm" variant="ghost" aria-label={`${t('member.theme.export')} ${entry.name}`} title={t('member.theme.export')} onClick={() => {
                        effects.downloadText(themeDownloadName(entry.name), JSON.stringify({ name: entry.name, spec: entry.spec }, null, 2))
                      }}><IconDownloadOutlineRegular size={14} /></Button>
                      <Button size="sm" variant="ghost" aria-label={`${t('member.theme.delete')} ${entry.name}`} title={t('member.theme.delete')} onClick={() => { setRemoving(entry.custom) }}>
                        <IconTrashOutlineRegular size={14} />
                      </Button>
                    </>}
                  </span>
                </li>))}
            </ul>
          </div>
        ))}
      </section>
      <section className={css.group} aria-label={t('member.typography')}>
        <h2>{t('member.typography')}</h2>
        <div className={css.row}><span>{t('member.typography.uiFont')}</span>
          {choice('typography.uiFont', a.typography.uiFont, UI_FONTS, f => t(`member.typography.uiFont.${f}`), (uiFont) => {
            // The chosen interface font applies only with no text font list ahead of it.
            if (!hostLocked && host.textFontList() !== '') saveHost(host.setFontFamily('text', ''))
            change({ typography: { uiFont } })
          })}</div>
        {hostAccess !== 'hidden' && <div className={css.row}>
          <div><span>{t('member.typography.textFont')}</span><p>{t('member.typography.textFont.description')}</p></div>
          {fontList('text', t('member.typography.textFont'), host.textFontList(), t('member.typography.textFont.placeholder'),
            (next) => { saveHost(host.setFontFamily('text', next)) })}
        </div>}
        <div className={css.row}><span>{t('member.typography.codeFont')}</span>
          <div className={css.textField}>
            <kit.Input
              type="text"
              defaultValue={a.typography.codeFont}
              key={a.typography.codeFont}
              spellCheck={false}
              placeholder={t('member.typography.codeFont.placeholder')}
              aria-label={t('member.typography.codeFont')}
              onBlur={(event) => {
                if (event.target.value !== a.typography.codeFont) change({ typography: { codeFont: event.target.value } })
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !isComposingKey(event)) event.currentTarget.blur()
              }}
            />
          </div>
        </div>
        <div className={css.row}><span>{t('member.typography.baseSize')}</span>
          <kit.Slider
            min={BASE_SIZE_MIN}
            max={BASE_SIZE_MAX}
            step={1}
            value={a.typography.baseSize}
            ariaLabel={t('member.typography.baseSize')}
            unit={t('member.typography.pxUnit')}
            onChange={(baseSize) => { change({ typography: { baseSize } }) }}
          />
        </div>
        {hostAccess !== 'hidden' && <>
          {sizeRow('code')}
          <div className={css.row}>
            <div><span>{t('fontFamily.terminal.title')}</span><p>{t('fontFamily.terminal.description')}</p></div>
            {fontList('terminal', t('fontFamily.terminal.title'), theme.fontFamilies.terminal, t('fontFamily.placeholder'),
              (next) => { saveHost(host.setFontFamily('terminal', next)) })}
          </div>
          {sizeRow('terminal')}
        </>}
        <div className={css.row}><span>{t('member.typography.lineSpacing')}</span>
          {choice('typography.lineSpacing', a.typography.lineSpacing, LINE_SPACINGS, l => t(`member.typography.line.${l}`), (lineSpacing) => { change({ typography: { lineSpacing } }) })}</div>
      </section>
      <section className={css.group} aria-label={t('member.density')}>
        <h2>{t('member.density')}</h2>
        <div className={css.row}><span>{t('member.density')}</span>
          {choice('density', a.density, APPEARANCE_DENSITIES, d => t(`member.density.${d}`), (density) => { change({ density }) })}</div>
        <div className={css.row}><span>{t('member.message')}</span>
          {choice('message', a.messageDisplay, MESSAGE_DISPLAYS, m => t(`member.message.${m}`), (messageDisplay) => { change({ messageDisplay }) })}</div>
        <div className={css.row}>
          <span>{labT('fullWidth')}</span>
          <Switch checked={effectiveFullWidth} label={labT('fullWidth')} onChange={handleDefaultFullWidth} />
        </div>
      </section>
      <section className={css.group} aria-label={t('member.shape')}>
        <h2>{t('member.shape')}</h2>
        <div className={css.row}><span>{t('member.shape')}</span>
          {choice('shape', a.shape, SHAPES, s => t(`member.shape.${s}`), (shape) => { change({ shape }) })}</div>
        <div className={css.row}><span>{t('member.motion')}</span>
          {choice('motion', a.motion, MOTIONS, m => t(`member.motion.${m}`), (motion) => { change({ motion }) })}</div>
        {effects.translucentSidebar && <div className={css.row}>
          <div><span>{t('member.translucent')}</span><p>{t('member.translucent.description')}</p></div>
          <Switch checked={a.translucentSidebar} label={t('member.translucent')} onChange={(translucentSidebar) => { change({ translucentSidebar }) }} />
        </div>}
      </section>
      <div className={css.footer}>
        <Button onClick={() => { setResetting(true) }}>{t('member.reset')}</Button>
      </div>
      {builder !== undefined && <ThemeBuilder t={t}
        editing={builder.id === undefined ? undefined : { id: builder.id }} initialName={builder.name}
        initialSpec={builder.spec} takenNames={takenNames(builder.id)}
        onSave={(name, spec) => save(builder.id, name, spec)} onClose={() => { setBuilder(undefined) }} />}
      {importing && <ImportTheme t={t} takenNames={takenNames()} onSave={(name, spec) => save(undefined, name, spec)}
        onClose={() => { setImporting(false) }} />}
      {removing !== undefined && <Confirm t={t} title={t('member.delete.title', { name: removing.name })}
        body={usedSlots(removing) === '' ? t('member.delete.plain') : t('member.delete.inUse', { slots: usedSlots(removing) })}
        action={t('member.delete.confirm')} danger onClose={() => { setRemoving(undefined) }}
        onConfirm={() => { void service.deleteTheme(removing.id) }} />}
      {resetting && <Confirm t={t} title={t('member.reset.confirmTitle')} body={t('member.reset.confirmBody')} action={t('member.reset.confirm')}
        onClose={() => { setResetting(false) }} onConfirm={() => {
          setDefaultFullWidth(false)
          document.body.dataset.layoutFullWidth = 'false'
          if (!hostLocked) saveHost(host.reset())
          void service.reset()
        }} />}
    </div>
  )
}

/** Props of {@link Confirm}. */
interface ConfirmProps {
  t: T
  title: string
  body: string
  action: string
  /** Solid danger confirm button. */
  danger?: boolean
  onClose: () => void
  onConfirm: () => void
}

/** Confirmation dialog; the consequence text is the body. */
function Confirm({ t, title, body, action, danger = false, onClose, onConfirm }: ConfirmProps) {
  return (
    <ConfirmDialog soft title={title} confirmLabel={action} cancelLabel={t('member.builder.cancel')} closeLabel={t('member.builder.cancel')}
      danger={danger} onClose={onClose} onConfirm={() => { onConfirm(); onClose() }}>
      <p className={css.body}>{body}</p>
    </ConfirmDialog>
  )
}

export type { AppearancePrefs }
