/** Dialogs of MCP servers and plugin sets: add a server, export or import, and the confirmation of a removal. */

import { useMemo, useState, type ReactNode } from 'react'
import { CircleCheck, Plug } from 'lucide-react'
import { ErrorBar, Button, Dialog, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { BrandAppMark } from '../BrandAppMark.tsx'
import { CheckedDialogFooter } from '../CheckedDialogFooter.tsx'
import type { InstallPluginOptions, Outcome } from '../controller.ts'
import {
  EnvVarsEditor, envRowsToRecord, parseMcpServersPreview, seedEnvRowsFromHint, type EnvRow,
} from '../InternetInstallDialog.tsx'
import type { CustomizeT } from '../locales.ts'
import { MCP_CONNECTOR_TEMPLATES, type McpConnectorTemplate } from '../mcp-templates.ts'
import { SquircleGlyph } from '../SquircleGlyph.tsx'
import { plainErrorSentence } from './failure.ts'
import { connectorMark } from './model.ts'
import dir from './directory.module.css'
import css from '../Customize.module.css'

const { Segmented } = kit

type TestState =
  | { readonly status: 'idle' }
  | { readonly status: 'testing' }
  | { readonly status: 'ok'; readonly message: string }
  | { readonly status: 'error'; readonly message: string }

/**
 * Add an MCP server, from a template or by hand.
 * @param props - preselected template and commands.
 * @returns the dialog.
 */
export function AddConnectorDialog({
  t, initialTemplate, onClose, onAdd, onTest,
}: {
  readonly t: CustomizeT
  readonly initialTemplate?: McpConnectorTemplate | undefined
  readonly onClose: () => void
  readonly onAdd: (id: string, options: InstallPluginOptions) => Promise<Outcome>
  readonly onTest: (id: string, options: InstallPluginOptions) => Promise<Outcome>
}): ReactNode {
  const [selectedSlug, setSelectedSlug] = useState<string | null>(initialTemplate?.slug ?? null)
  const [auth, setAuth] = useState<'oauth' | 'apikey' | 'local'>(initialTemplate?.auth ?? 'oauth')
  const [name, setName] = useState(initialTemplate?.slug ?? '')
  const [target, setTarget] = useState(initialTemplate?.target ?? '')
  const [headerKey, setHeaderKey] = useState(initialTemplate?.headerKey ?? '')
  const [headerValue, setHeaderValue] = useState('')
  const [cwd, setCwd] = useState('')
  const [envRows, setEnvRows] = useState<readonly EnvRow[]>(() => seedEnvRowsFromHint(initialTemplate?.envHint))
  const [envHint, setEnvHint] = useState<string | undefined>(initialTemplate?.envHint)
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [testState, setTestState] = useState<TestState>({ status: 'idle' })

  const applyTemplate = (tpl: McpConnectorTemplate): void => {
    setSelectedSlug(tpl.slug)
    setAuth(tpl.auth)
    setName(tpl.slug)
    setTarget(tpl.target)
    setHeaderKey(tpl.headerKey ?? '')
    setHeaderValue('')
    setCwd('')
    setEnvRows(seedEnvRowsFromHint(tpl.envHint))
    setEnvHint(tpl.envHint)
    setSubmitError(null)
    setTestState({ status: 'idle' })
  }

  const showHeaders = auth === 'apikey' || (auth === 'oauth' && initialTemplate === undefined)
  const buildOptions = (): InstallPluginOptions => {
    const transport = auth === 'local' ? 'stdio' as const : 'streamable-http' as const
    const trimmedKey = headerKey.trim()
    const trimmedVal = headerValue.trim()
    const headers = showHeaders && trimmedKey !== '' && trimmedVal !== ''
      ? { [trimmedKey]: trimmedVal }
      : undefined
    const env = transport === 'stdio' ? envRowsToRecord(envRows) : undefined
    const trimmedCwd = transport === 'stdio' ? cwd.trim() : ''
    return {
      auth,
      transport,
      target: target.trim(),
      ...(headers === undefined ? {} : { headers }),
      ...(env === undefined ? {} : { env }),
      ...(trimmedCwd === '' ? {} : { cwd: trimmedCwd }),
    }
  }

  const valid = name.trim() !== '' && target.trim() !== '' && !busy

  const runTest = (): void => {
    const trimmedTarget = target.trim()
    const trimmedName = name.trim()
    if (trimmedName === '' || trimmedTarget === '') return
    if (auth !== 'local' && !/^https?:\/\/\S+/i.test(trimmedTarget)) {
      setTestState({ status: 'error', message: t('connectorTestInvalidUrl') })
      return
    }
    if (auth === 'local' && trimmedTarget.split(/\s+/).filter(Boolean).length === 0) {
      setTestState({ status: 'error', message: t('connectorTestInvalidCmd') })
      return
    }
    setTestState({ status: 'testing' })
    const opts = buildOptions()
    void onTest(`mcp:${trimmedName}`, opts).then((outcome) => {
      if (!outcome.ok) {
        setTestState({ status: 'error', message: t(outcome.key) })
        return
      }
      const val = outcome.value
      if (typeof val === 'object' && val !== null && 'ok' in val && val.ok === true && 'tools' in val && Array.isArray(val.tools)) {
        setTestState({ status: 'ok', message: t('connectorTestOk', { n: val.tools.length }) })
      } else {
        const rawErr = typeof val === 'object' && val !== null && 'error' in val && typeof val.error === 'string'
          ? val.error
          : undefined
        setTestState({
          status: 'error',
          message: rawErr === undefined ? t('connectorTestFailed') : plainErrorSentence(t, rawErr, 'fail.unreachable'),
        })
      }
    })
  }

  const submit = (): void => {
    if (!valid) return
    setBusy(true)
    setSubmitError(null)
    void onAdd(`mcp:${name.trim()}`, buildOptions()).then((outcome) => {
      setBusy(false)
      if (outcome.ok) onClose()
      else setSubmitError(t(outcome.key))
    })
  }

  const title = initialTemplate === undefined ? t('addConnector') : t('connect.title', { name: initialTemplate.name })
  return (
    <Dialog
      soft
      title={title}
      head={initialTemplate === undefined ? undefined : (
        <div className={dir.dialogHead}>
          <BrandAppMark name={initialTemplate.name} mark={connectorMark(initialTemplate.slug)} />
          <div>
            <h2 className={dir.blockTitle}>{title}</h2>
            <div className={dir.meta}>{t(initialTemplate.descKey)}</div>
          </div>
        </div>
      )}
      size="md"
      closeLabel={t('close')}
      onClose={onClose}
      onSubmit={submit}
      footer={(
        <CheckedDialogFooter t={t} onClose={onClose}
          check={{ label: testState.status === 'testing' ? t('testingConnection') : t('testConnection'), disabled: !valid || testState.status === 'testing', run: runTest }}
          submit={{ label: t('connect'), disabled: !valid, run: submit }} />
      )}
    >
      <div className={css.form} data-fields="form">
        {submitError !== null && <ErrorBar onDismiss={() => { setSubmitError(null) }}>{submitError}</ErrorBar>}
        {initialTemplate === undefined && (
          <div className={css.fieldGroup}>
            <div className={css.fieldLabel}>{t('quickTemplates')}</div>
            <div className={css.tplPicker} role="group" aria-label={t('quickTemplates')}>
              {MCP_CONNECTOR_TEMPLATES.map(tpl => (
                <button
                  key={tpl.slug}
                  type="button"
                  className={css.tplChip}
                  aria-pressed={selectedSlug === tpl.slug}
                  onClick={() => { applyTemplate(tpl) }}
                >
                  <SquircleGlyph icon={Plug} brand={tpl.slug} tone={tpl.slug} size="sm" />
                  <span>{tpl.name}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className={css.fieldGroup}>
          <div className={css.fieldLabel}>{t('connectorAuth')}</div>
          <Segmented aria-label={t('connectorAuth')} value={auth} onChange={(next) => { setAuth(next); setTestState({ status: 'idle' }) }} items={[
            { id: 'oauth', label: t('connectorOauth') },
            { id: 'apikey', label: t('connectorApiKey') },
            { id: 'local', label: t('connectorLocal') },
          ]} />
        </div>
        <kit.Field label={t('name')}>
          <kit.Input value={name} onChange={(event) => { setName(event.target.value); setTestState({ status: 'idle' }) }} placeholder={t('connectorNamePlaceholder')} />
        </kit.Field>
        <kit.Field
          label={auth === 'local' ? t('connectorCommand') : t('connectorUrl')}
          {...(envHint !== undefined && auth === 'local' ? { hint: t('connectorEnvHint', { vars: envHint }) } : {})}
        >
          <kit.Input
            value={target}
            onChange={(event) => { setTarget(event.target.value); setTestState({ status: 'idle' }) }}
            placeholder={auth === 'local' ? t('connectorCommandPlaceholder') : t('connectorUrlPlaceholder')}
          />
        </kit.Field>
        {showHeaders && (
          <div className={css.headerFields}>
            <kit.Field label={t('connectorHeaderName')}>
              <kit.Input value={headerKey} onChange={(event) => { setHeaderKey(event.target.value); setTestState({ status: 'idle' }) }} placeholder={t('connectorHeaderNamePlaceholder')} />
            </kit.Field>
            <kit.Field label={t('connectorHeaderValue')}>
              <kit.Input type="password" value={headerValue} onChange={(event) => { setHeaderValue(event.target.value); setTestState({ status: 'idle' }) }} placeholder={initialTemplate?.headerPlaceholder ?? t('connectorHeaderValuePlaceholder')} />
            </kit.Field>
          </div>
        )}
        {auth === 'local' && (
          <>
            <kit.Field label={t('workingDirLabel')}>
              <kit.Input
                value={cwd}
                onChange={(event) => { setCwd(event.target.value); setTestState({ status: 'idle' }) }}
                placeholder={t('workingDirPlaceholder')}
              />
            </kit.Field>
            <EnvVarsEditor t={t} rows={envRows} onChange={(next) => { setEnvRows(next); setTestState({ status: 'idle' }) }} />
          </>
        )}
        {testState.status === 'ok' && (
          <div className={css.banner} data-v="success" role="status">
            <CircleCheck size={14} aria-hidden="true" />
            <span>{testState.message}</span>
          </div>
        )}
        {testState.status === 'error' && (
          <ErrorBar onDismiss={() => { setTestState({ status: 'idle' }) }}>
            <span>{testState.message}</span>
          </ErrorBar>
        )}
      </div>
    </Dialog>
  )
}

/**
 * Export or import a plugin set or an MCP configuration.
 * @param props - mode, starting text, and commands.
 * @returns the dialog.
 */
export function ExchangeDialog({
  t, mode, initial, onClose, onImportPlugins, onImportMcpJson,
}: {
  readonly t: CustomizeT
  readonly mode: 'export-plugins' | 'import-plugins' | 'export-mcp' | 'import-mcp'
  readonly initial: string
  readonly onClose: () => void
  readonly onImportPlugins: (ids: readonly string[]) => Promise<Outcome>
  readonly onImportMcpJson: (json: string) => Promise<Outcome>
}): ReactNode {
  const isExport = mode === 'export-plugins' || mode === 'export-mcp'
  const isMcpImport = mode === 'import-mcp'
  const [text, setText] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const title = mode === 'export-plugins' ? t('exportPluginSet') : mode === 'import-plugins' ? t('importPluginSet') : mode === 'export-mcp' ? t('exportMcpJson') : t('importMcpJson')
  const mcpPreview = useMemo(() => (isMcpImport ? parseMcpServersPreview(text) : null), [isMcpImport, text])
  const parsedPluginIds = useMemo(() => {
    if (isExport || isMcpImport || text.trim() === '') return null
    try {
      const parsed: unknown = JSON.parse(text)
      if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === 'string')
      if (parsed !== null && typeof parsed === 'object') return Object.keys(parsed)
      return null
    } catch (_error) {
      // Invalid JSON is surfaced inline to the user.
      return null
    }
  }, [isExport, isMcpImport, text])

  const canSubmit = !busy && (
    isMcpImport
      ? mcpPreview !== null && mcpPreview.valid && mcpPreview.serverNames.length > 0
      : parsedPluginIds !== null && parsedPluginIds.length > 0
  )

  const fieldError = (() => {
    if (isExport || text.trim() === '') return undefined
    if (isMcpImport) {
      if (mcpPreview === null || !mcpPreview.valid) return t('invalidJson')
      if (mcpPreview.serverNames.length === 0) return t('mcpImportEmpty')
      return undefined
    }
    return parsedPluginIds === null ? t('invalidJson') : undefined
  })()

  const submit = (): void => {
    if (!canSubmit) return
    setBusy(true)
    setSubmitError(null)
    const runAction = isMcpImport ? onImportMcpJson(text) : onImportPlugins(parsedPluginIds ?? [])
    void runAction.then((outcome) => {
      setBusy(false)
      if (outcome.ok) onClose()
      else setSubmitError(t(outcome.key))
    })
  }
  return (
    <Dialog soft title={title} size="md" closeLabel={t('close')} onClose={onClose} {...(isExport ? {} : { onSubmit: submit })}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{t('close')}</Button>
        {!isExport && <Button variant="primary" kbd="⌘↵" disabled={!canSubmit} onClick={submit}>{t('install')}</Button>}
      </>}>
      <div className={css.form} data-fields="form">
        {submitError !== null && <ErrorBar onDismiss={() => { setSubmitError(null) }}>{submitError}</ErrorBar>}
        <kit.Field
          label={t('importJsonLabel')}
          {...(fieldError !== undefined ? { error: fieldError } : isMcpImport ? { hint: t('mcpImportHint') } : {})}
        >
          <textarea className={css.area} rows={8} readOnly={isExport} value={text} onChange={(event) => { if (!isExport) setText(event.target.value) }} aria-label={t('importJsonLabel')} />
        </kit.Field>
        {isMcpImport && mcpPreview !== null && mcpPreview.valid && mcpPreview.serverNames.length > 0 && (
          <div className={css.banner} data-v="success" role="status">
            <CircleCheck size={14} aria-hidden="true" />
            <span>{t('mcpImportPreviewCount', { n: mcpPreview.serverNames.length, names: mcpPreview.serverNames.join(t('list.sep')) })}</span>
          </div>
        )}
      </div>
    </Dialog>
  )
}

/**
 * Ask before something is removed.
 * @param props - question, consequences, and commands.
 * @returns the dialog.
 */
export function Confirm({ t, title, lines, confirm, onConfirm, onClose }: {
  readonly t: CustomizeT
  readonly title: string
  readonly lines: readonly string[]
  readonly confirm: string
  readonly onConfirm: () => void
  readonly onClose: () => void
}): ReactNode {
  return (
    <Dialog soft title={title} size="sm" closeLabel={t('close')} onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="danger-solid" onClick={onConfirm}>{confirm}</Button></>}>
      <ul className={css.cons}>{lines.map(line => <li key={line}>{line}</li>)}</ul>
    </Dialog>
  )
}
