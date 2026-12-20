/**
 * Unified "Add from Internet" modal, reusable KEY=VALUE environment variable editor, and client-side
 * preview helpers for auto-detecting GitHub links, URLs, npm/npx/uvx commands, SKILL.md, Claude plugins,
 * and standard `{ "mcpServers": ... }` JSON payloads.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/internet-install-dialog
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Globe, Plus, Sparkles, Trash2 } from 'lucide-react'
import {
  Dialog, IconWarningTriangleOutlineRegular, kit, Button,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { Outcome, UniversalExtensionInstallInput } from './controller.ts'
import type { CustomizeKey, CustomizeT } from './locales.ts'
import {
  EXTENSION_DOMAIN_CATEGORIES, normalizeExtensionCategory,
  type ExtensionDomainCategory, type ExtensionInspectionPreview, type MarketplaceCatalogRegistrationInput,
  type MarketplaceCatalogRegistrationResult, type NormalizedExtensionTrack, type PluginEntity,
} from './types.ts'
import css from './Customize.module.css'

const { Badge, Chip, I } = kit

/** One editable KEY=VALUE row in {@link EnvVarsEditor}. */
export interface EnvRow {
  readonly id: string
  readonly key: string
  readonly value: string
}

let envRowSeq = 0

/**
 * Create a new editable {@link EnvRow} with a unique local key.
 * @param key - initial variable name.
 * @param value - initial variable value.
 * @returns row entry for state arrays.
 */
export function makeEnvRow(key = '', value = ''): EnvRow {
  envRowSeq += 1
  return { id: `env-${String(envRowSeq)}`, key, value }
}

/**
 * Seed initial environment variable rows from a comma-separated `envHint` string (for example `SLACK_BOT_TOKEN, SLACK_TEAM_ID`).
 * @param envHint - optional comma-separated variable name list.
 * @returns array of blank-value rows ready for user input.
 */
export function seedEnvRowsFromHint(envHint: string | undefined): readonly EnvRow[] {
  if (envHint === undefined || envHint.trim() === '') return []
  return envHint
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
    .map(name => makeEnvRow(name, ''))
}

/**
 * Convert editable {@link EnvRow} entries into a clean record containing only rows with a non-empty key and value.
 * @param rows - editable environment variable rows.
 * @returns normalized key-value record, or undefined when no populated rows exist.
 */
export function envRowsToRecord(rows: readonly EnvRow[]): Readonly<Record<string, string>> | undefined {
  const out: Record<string, string> = {}
  let count = 0
  for (const row of rows) {
    const key = row.key.trim()
    if (key === '' || row.value === '') continue
    out[key] = row.value
    count += 1
  }
  return count === 0 ? undefined : out
}

/**
 * Editable list of `KEY=VALUE` environment variable rows used by MCP connector and internet install dialogs.
 * @param props - translator, current rows, and change callback.
 * @returns environment variable form section.
 */
export function EnvVarsEditor({
  t, rows, onChange,
}: {
  readonly t: CustomizeT
  readonly rows: readonly EnvRow[]
  readonly onChange: (next: readonly EnvRow[]) => void
}): ReactNode {
  return (
    <div className={css.fieldGroup}>
      <div className={css.fieldLabel}>{t('envVarsLabel')}</div>
      <div className={css.formHint}>{t('envVarsHint')}</div>
      {rows.length > 0 && (
        <div className={css.envList} role="group" aria-label={t('envVarsLabel')}>
          {rows.map((row, index) => (
            <div key={row.id} className={css.envRow}>
              <kit.Input
                aria-label={`${t('envKeyPlaceholder')} ${String(index + 1)}`}
                value={row.key}
                placeholder={t('envKeyPlaceholder')}
                onChange={(event) => {
                  onChange(rows.map(item => item.id === row.id ? { ...item, key: event.target.value } : item))
                }}
              />
              <kit.Input
                aria-label={`${t('envValuePlaceholder')} ${String(index + 1)}`}
                value={row.value}
                placeholder={t('envValuePlaceholder')}
                onChange={(event) => {
                  onChange(rows.map(item => item.id === row.id ? { ...item, value: event.target.value } : item))
                }}
              />
              <Button
                size="xs"
                variant="ghost"
                icon={<Trash2 size={14} />}
                aria-label={t('removeEnvVar')}
                onClick={() => { onChange(rows.filter(item => item.id !== row.id)) }}
              />
            </div>
          ))}
        </div>
      )}
      <div>
        <Button size="xs" variant="secondary" icon={<Plus size={14} />} onClick={() => { onChange([...rows, makeEnvRow()]) }}>
          {t('addEnvVar')}
        </Button>
      </div>
    </div>
  )
}

/** Parsed client-side summary of an MCP JSON import string before sending to Host `importMcpServersJson`. */
export interface McpJsonPreview {
  readonly valid: boolean
  readonly serverNames: readonly string[]
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isServerDefinition(value: unknown): boolean {
  if (!isPlainRecord(value)) return false
  const hasCommand = typeof value['command'] === 'string' && value['command'].trim() !== ''
  const hasUrl = typeof value['url'] === 'string' && value['url'].trim() !== ''
  const hasServerUrl = typeof value['serverUrl'] === 'string' && value['serverUrl'].trim() !== ''
  const hasEndpoint = typeof value['endpoint'] === 'string' && value['endpoint'].trim() !== ''
  return hasCommand || hasUrl || hasServerUrl || hasEndpoint
}

/**
 * Validate and extract MCP server names from a pasted `{ "mcpServers": { ... } }` or direct server-map JSON string.
 * @param text - raw JSON entered by the user.
 * @returns validity flag and extracted server names.
 */
export function parseMcpServersPreview(text: string): McpJsonPreview {
  const trimmed = text.trim()
  if (trimmed === '') return { valid: false, serverNames: [] }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch (_error) {
    // Invalid JSON is reported inline to the user.
    return { valid: false, serverNames: [] }
  }
  if (!isPlainRecord(parsed)) return { valid: false, serverNames: [] }
  const container = isPlainRecord(parsed['mcpServers'])
    ? parsed['mcpServers']
    : isPlainRecord(parsed['servers'])
      ? parsed['servers']
      : parsed
  const serverNames: string[] = []
  for (const [name, entry] of Object.entries(container)) {
    if (name.trim() !== '' && isServerDefinition(entry)) serverNames.push(name.trim())
  }
  return { valid: true, serverNames }
}

/**
 * Fast synchronous client-side heuristic track preview while the user types or before Host inspection completes.
 * @param raw - pasted URL, command, package spec, or JSON.
 * @returns heuristic track classification, or undefined when empty.
 */
export function quickDetectExtensionTrack(raw: string): NormalizedExtensionTrack | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (isPlainRecord(parsed)) {
        if (isPlainRecord(parsed['mcpServers']) || isPlainRecord(parsed['servers'])) return 'mcp-server'
        if (typeof parsed['command'] === 'string' || typeof parsed['url'] === 'string') return 'mcp-server'
        if (isPlainRecord(parsed['orsus']) || isPlainRecord(parsed['dsh'])) return 'orsus-bundle'
        if (Array.isArray(parsed['skills']) || Array.isArray(parsed['commands']) || typeof parsed['claudePlugin'] === 'object') {
          return 'claude-plugin'
        }
        if (Object.values(parsed).some(isServerDefinition)) return 'mcp-server'
      }
    } catch (_error) {
      // Partial JSON while typing falls through to text heuristics.
      return undefined
    }
  }
  if (/^(?:npx|uvx|pipx\s+run|pypi:)/i.test(trimmed)) return 'mcp-server'
  if (/skill\.md(?:[?#].*)?$/i.test(trimmed) || /\/skills?\//i.test(trimmed) || /clawhub/i.test(trimmed)) return 'skill'
  if (/\.claude-plugin|claude-plugin|plugin\.json(?:[?#].*)?$/i.test(trimmed)) return 'claude-plugin'
  if (/^https?:\/\/[^/\s]+.*\/(?:mcp|sse)(?:\/|$|[?#])/i.test(trimmed)) return 'mcp-server'
  if (/mcp/i.test(trimmed) && !/@moonweaveai\/orsus-/i.test(trimmed)) return 'mcp-server'
  if (/^@moonweaveai\/(?:orsus|dsh)-/i.test(trimmed)) return 'orsus-bundle'
  return 'orsus-bundle'
}

const DOMAIN_LABEL_KEYS: Readonly<Record<ExtensionDomainCategory, CustomizeKey>> = {
  development: 'cat.development',
  research: 'cat.research',
  docs: 'cat.docs',
  'browser-desktop': 'cat.browser-desktop',
  'data-ops': 'cat.data-ops',
  communication: 'cat.communication',
  custom: 'cat.custom',
}

const TRACK_LABEL_KEYS: Readonly<Record<NormalizedExtensionTrack, CustomizeKey>> = {
  'orsus-bundle': 'detectedTrack.orsus-bundle',
  'mcp-server': 'detectedTrack.mcp-server',
  skill: 'detectedTrack.skill',
  'claude-plugin': 'detectedTrack.claude-plugin',
}

function readInspectionPreview(value: unknown): ExtensionInspectionPreview | undefined {
  if (!isPlainRecord(value)) return undefined
  const track = value['track']
  if (track !== 'orsus-bundle' && track !== 'mcp-server' && track !== 'skill' && track !== 'claude-plugin') {
    return undefined
  }
  const source = typeof value['source'] === 'string' ? value['source'] : ''
  const name = typeof value['name'] === 'string' ? value['name'] : ''
  const description = typeof value['description'] === 'string' ? value['description'] : ''
  const category = normalizeExtensionCategory(typeof value['category'] === 'string' ? value['category'] : undefined) ?? 'custom'
  const tags = Array.isArray(value['tags']) ? value['tags'].filter((x): x is string => typeof x === 'string') : []
  const warnings = Array.isArray(value['warnings']) ? value['warnings'].filter((x): x is string => typeof x === 'string') : []
  const mcpServers = Array.isArray(value['mcpServers']) ? value['mcpServers'] : []
  const skills = Array.isArray(value['skills']) ? value['skills'] : []
  return {
    track,
    source,
    name,
    description,
    category,
    tags,
    ...(typeof value['version'] === 'string' ? { version: value['version'] } : {}),
    ...(typeof value['bundleSpec'] === 'string' ? { bundleSpec: value['bundleSpec'] } : {}),
    mcpServers: mcpServers as ExtensionInspectionPreview['mcpServers'],
    skills: skills as ExtensionInspectionPreview['skills'],
    warnings,
  }
}

/**
 * Unified one-click modal for pasting any GitHub URL, SKILL.md link, npm/npx/uvx spec, Claude plugin, or MCP JSON.
 * Shows instant auto-detection preview badge, editable `env` variables, `cwd`, and domain category before installing.
 * @param props - translator, close callback, Host inspect callback, and Host install callback.
 * @returns modal dialog element.
 */
export function AddFromInternetDialog({
  t, onClose, onInspect, onInstall, onOpenInbox,
}: {
  readonly t: CustomizeT
  readonly onClose: () => void
  readonly onInspect: (source: string) => Promise<Outcome>
  readonly onInstall: (input: UniversalExtensionInstallInput) => Promise<Outcome>
  readonly onOpenInbox?: ((draftId?: string) => void) | undefined
}): ReactNode {
  const [source, setSource] = useState('')
  const [customName, setCustomName] = useState('')
  const [category, setCategory] = useState<ExtensionDomainCategory | 'auto'>('auto')
  const [cwd, setCwd] = useState('')
  const [envRows, setEnvRows] = useState<readonly EnvRow[]>([])
  const [preview, setPreview] = useState<ExtensionInspectionPreview | null>(null)
  const [inspecting, setInspecting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{
    readonly action: 'inspect' | 'install' | 'rollback'
    readonly outcome: Extract<Outcome, { readonly ok: false }>
  } | null>(null)

  const heuristicTrack = useMemo(() => quickDetectExtensionTrack(source), [source])
  const effectiveTrack = preview?.track ?? heuristicTrack
  const showProcessOptions = effectiveTrack === 'mcp-server' || effectiveTrack === 'claude-plugin'

  useEffect(() => {
    setPreview(null)
    setFailure(null)
  }, [source])

  const runInspect = (): void => {
    const trimmed = source.trim()
    if (trimmed === '' || inspecting || busy) return
    setInspecting(true)
    setFailure(null)
    void onInspect(trimmed).then((outcome) => {
      setInspecting(false)
      if (!outcome.ok) {
        setFailure({ action: 'inspect', outcome })
        return
      }
      const parsed = readInspectionPreview(outcome.value)
      if (parsed === undefined) {
        setFailure({ action: 'inspect', outcome: { ok: false, key: 'reason.extension.invalid-source' } })
        return
      }
      setPreview(parsed)
      if (customName.trim() === '' && parsed.name !== '') setCustomName(parsed.name)
      setCategory(parsed.category)
      const firstServer = parsed.mcpServers[0]
      if (firstServer?.cwd !== undefined && cwd === '') setCwd(firstServer.cwd)
      if (firstServer?.env !== undefined && envRows.length === 0) {
        setEnvRows(Object.entries(firstServer.env).map(([k, v]) => makeEnvRow(k, v)))
      }
    })
  }

  const valid = source.trim() !== '' && !busy

  const submit = (): void => {
    if (!valid) return
    setBusy(true)
    setFailure(null)
    const env = envRowsToRecord(envRows)
    const trimmedCwd = cwd.trim()
    const trimmedName = customName.trim()
    const payload: UniversalExtensionInstallInput = {
      source: source.trim(),
      ...(trimmedName === '' ? {} : { name: trimmedName }),
      ...(category === 'auto' ? {} : { category }),
      ...(env === undefined ? {} : { env }),
      ...(trimmedCwd === '' ? {} : { cwd: trimmedCwd }),
    }
    void onInstall(payload).then((outcome) => {
      setBusy(false)
      if (outcome.ok) onClose()
      else setFailure({ action: 'install', outcome })
    })
  }

  const runRollback = (): void => {
    const rollback = failure?.outcome.rollback
    if (rollback === undefined || busy || inspecting) return
    setBusy(true)
    void rollback().then((outcome) => {
      setBusy(false)
      if (outcome.ok) setFailure(null)
      else setFailure({ action: 'rollback', outcome })
    })
  }

  const failedOutcome = failure?.outcome ?? null
  const needsApproval = failedOutcome !== null && (failedOutcome.key === 'reason.CAPABILITY_APPROVAL_REQUIRED' || failedOutcome.key === 'reason.pending')
  const digestMismatch = failedOutcome?.key === 'reason.CAPABILITY_DIGEST_MISMATCH'
  const showRetry = failure !== null && failure.action !== 'rollback' && !digestMismatch && (failure.outcome.retryable === true || needsApproval)
  const retryHandler = failure?.action === 'inspect' ? runInspect : submit
  const retryDisabled = failure?.action === 'inspect' ? source.trim() === '' || inspecting || busy : !valid || inspecting

  return (
    <Dialog
      title={t('addFromInternetTitle')}
      description={t('addFromInternetDesc')}
      size="md"
      closeLabel={t('close')}
      onClose={onClose}
      onSubmit={submit}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="secondary" disabled={source.trim() === '' || inspecting || busy} onClick={runInspect}>
            {inspecting ? t('inspectingSource') : t('detectSource')}
          </Button>
          <Button variant="primary" kbd="⌘↵" aria-label={t('installAndEnable')} disabled={!valid} onClick={submit}>
            {busy ? t('installingExtension') : t('installAndEnable')}
          </Button>
        </>
      )}
    >
      <div className={css.form}>
        {failedOutcome !== null && (
          <div className={css.banner} data-v="danger" role="alert">
            <I icon={IconWarningTriangleOutlineRegular} size={14} />
            <span>{t(failedOutcome.key)}</span>
            {failedOutcome.draftId !== undefined && <Badge v="outline">{t('pendingDraftRef', { id: failedOutcome.draftId })}</Badge>}
            {needsApproval && (
              onOpenInbox !== undefined
                ? <Button size="xs" variant="secondary" onClick={() => { onOpenInbox(failedOutcome.draftId) }}>{t('openInboxAction')}</Button>
                : <span className={css.caption}>{t('openInboxHint')}</span>
            )}
            {digestMismatch && (
              <Button size="xs" variant="secondary" disabled={inspecting || busy} onClick={runInspect}>{t('reinspectSource')}</Button>
            )}
            {showRetry && (
              <Button size="xs" variant="secondary" disabled={retryDisabled} onClick={retryHandler}>{t('retry')}</Button>
            )}
            {failedOutcome.rollback !== undefined && (
              <Button size="xs" variant="secondary" disabled={busy || inspecting} onClick={runRollback}>{t('rollbackAction')}</Button>
            )}
          </div>
        )}
        <kit.Field label={t('addFromInternetInputLabel')}>
          <textarea
            className={css.area}
            rows={4}
            aria-label={t('addFromInternetInputLabel')}
            placeholder={t('addFromInternetPlaceholder')}
            value={source}
            onChange={(event) => { setSource(event.target.value) }}
          />
        </kit.Field>
        {effectiveTrack !== undefined && (
          <div className={css.previewBox} role="status">
            <div className={css.previewHead}>
              <Badge v="accent">{t(TRACK_LABEL_KEYS[effectiveTrack])}</Badge>
              {preview !== null && (
                <Badge v="outline">{t(DOMAIN_LABEL_KEYS[preview.category])}</Badge>
              )}
              {preview !== null && preview.mcpServers.length > 0 && (
                <Badge v="outline">{t('detectedSummaryMcp', { n: preview.mcpServers.length })}</Badge>
              )}
              {preview !== null && preview.skills.length > 0 && (
                <Badge v="outline">{t('detectedSummarySkills', { n: preview.skills.length })}</Badge>
              )}
            </div>
            {preview !== null && preview.name !== '' && (
              <div className={css.previewTitle}>
                <Globe size={13} aria-hidden="true" />{' '}
                {preview.name}
                {preview.version !== undefined && preview.version !== '' ? ` · ${preview.version}` : ''}
              </div>
            )}
            {preview !== null && preview.description !== '' && (
              <div className={css.ds}>{preview.description}</div>
            )}
            {preview !== null && (preview.mcpServers.length > 0 || preview.skills.length > 0) && (
              <div className={css.previewList}>
                {preview.mcpServers.map(srv => (
                  <Badge key={`mcp:${srv.serverName}`} v="outline">{`${t('marketKind.mcp')}: ${srv.serverName}`}</Badge>
                ))}
                {preview.skills.map(sk => (
                  <Badge key={`skill:${sk.slug}`} v="outline">
                    <Sparkles size={11} aria-hidden="true" />{' '}{sk.slug}
                  </Badge>
                ))}
              </div>
            )}
            <div className={css.caption}>{t('previewZeroExecHint')}</div>
          </div>
        )}
        <kit.Field label={t('detectedTargetName')}>
          <kit.Input
            value={customName}
            onChange={(event) => { setCustomName(event.target.value) }}
            placeholder={preview?.name ?? ''}
          />
        </kit.Field>
        <div className={css.fieldGroup}>
          <div className={css.fieldLabel}>{t('category')}</div>
          <div className={css.chips} role="group" aria-label={t('category')}>
            <Chip on={category === 'auto'} onClick={() => { setCategory('auto') }}>{t('categoryAuto')}</Chip>
            {EXTENSION_DOMAIN_CATEGORIES.map(domain => (
              <Chip key={domain} on={category === domain} onClick={() => { setCategory(domain) }}>
                {t(DOMAIN_LABEL_KEYS[domain])}
              </Chip>
            ))}
          </div>
        </div>
        {showProcessOptions && (
          <>
            <kit.Field label={t('workingDirLabel')}>
              <kit.Input
                value={cwd}
                onChange={(event) => { setCwd(event.target.value) }}
                placeholder={t('workingDirPlaceholder')}
              />
            </kit.Field>
            <EnvVarsEditor t={t} rows={envRows} onChange={setEnvRows} />
          </>
        )}
      </div>
    </Dialog>
  )
}

function splitCommandTokens(commandLine: string): { readonly command: string; readonly args: string[] } {
  const parts = commandLine.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []
  const cleaned = parts.map(part =>
    (part.startsWith('"') && part.endsWith('"')) || (part.startsWith("'") && part.endsWith("'"))
      ? part.slice(1, -1)
      : part,
  )
  return { command: cleaned[0] ?? '', args: cleaned.slice(1) }
}

/**
 * Build a full, round-trippable `{ "mcpServers": { ... } }` JSON string from installed MCP connectors,
 * preserving `transport`, `command`, `args`, `url`, `cwd`, `env` keys, and `headers` keys without exposing secret values.
 * @param connectors - MCP connector entities from the Customize model.
 * @returns formatted JSON string ready to re-import via `InternetInstallDialog` or `importMcpServersJson`.
 */
export function buildExportedMcpJson(connectors: readonly PluginEntity[]): string {
  const entries: Array<[string, Record<string, unknown>]> = []
  for (const connector of connectors) {
    if (!connector.installed) continue
    const serverName = connector.id.replace(/^mcp:/, '')
    const transport = connector.transport ?? 'streamable-http'
    if (transport === 'stdio') {
      const parsed = connector.command !== undefined && connector.command.trim() !== ''
        ? { command: connector.command.trim(), args: [...(connector.args ?? [])] }
        : splitCommandTokens(connector.desc)
      const record: Record<string, unknown> = {
        transport: 'stdio',
        ...(parsed.command === '' ? {} : { command: parsed.command }),
        ...(parsed.command === '' && parsed.args.length === 0 ? {} : { args: parsed.args }),
        ...(connector.cwd !== undefined && connector.cwd.trim() !== '' ? { cwd: connector.cwd.trim() } : {}),
        ...(connector.envKeys !== undefined && connector.envKeys.length > 0
          ? { env: Object.fromEntries(connector.envKeys.map(key => [key, ''])) }
          : {}),
      }
      entries.push([serverName, record])
    } else {
      const url = connector.url?.trim() || (/^https?:\/\//i.test(connector.desc.trim()) ? connector.desc.trim() : '')
      const record: Record<string, unknown> = {
        transport: 'streamable-http',
        ...(url === '' ? {} : { url }),
        ...(connector.headerKeys !== undefined && connector.headerKeys.length > 0
          ? { headers: Object.fromEntries(connector.headerKeys.map(key => [key, ''])) }
          : {}),
      }
      entries.push([serverName, record])
    }
  }
  return JSON.stringify({ mcpServers: Object.fromEntries(entries) }, null, 2)
}

const MARKETPLACE_GH_WEB_RE = new RegExp(
  '^https?:\\/\\/(?:www\\.)?github\\.com\\/([a-z0-9_.-]+)\\/([a-z0-9_.-]+?)(?:\\.git)?'
  + '(?:\\/(tree|blob)\\/([^/#?]+)(?:\\/([^#?]+))?)?(?:#([^?]+))?(?:\\?.*)?\\/?$',
  'i',
)
const MARKETPLACE_GH_SHORT_RE = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/([^#\s]+))?(?:#([^/\s]+))?$/

/** Auto-inferred GitHub repository fields parsed from a pasted marketplace catalog input. */
export interface InferredMarketplaceParts {
  readonly label?: string | undefined
  readonly branch?: string | undefined
  readonly subpath?: string | undefined
}

/**
 * Auto-infer GitHub `owner/repo`, branch, and subpath from a pasted marketplace catalog input.
 * @param raw - raw input typed or pasted into {@link AddMarketplaceDialog}.
 * @returns inferred target label, branch, and subpath when recognized.
 */
export function inferMarketplaceUrlParts(raw: string): InferredMarketplaceParts {
  const trimmed = raw.trim()
  if (trimmed === '') return {}
  const web = MARKETPLACE_GH_WEB_RE.exec(trimmed)
  if (web !== null) {
    const owner = web[1] as string
    const repo = (web[2] as string).replace(/\.git$/i, '')
    const mode = web[3]?.toLowerCase()
    const branch = (mode !== undefined ? web[4] : web[6])?.trim()
    const subpath = web[5]?.trim().replace(/^\/+|\/+$/g, '')
    return {
      label: `${owner}/${repo}`,
      ...(branch === undefined || branch === '' ? {} : { branch }),
      ...(subpath === undefined || subpath === '' ? {} : { subpath }),
    }
  }
  if (!trimmed.startsWith('@') && !/^https?:\/\//i.test(trimmed)) {
    const short = MARKETPLACE_GH_SHORT_RE.exec(trimmed)
    if (short !== null) {
      const owner = short[1] as string
      const repo = (short[2] as string).replace(/\.git$/i, '')
      const subpath = short[3]?.trim().replace(/^\/+|\/+$/g, '')
      const branch = short[4]?.trim()
      return {
        label: `${owner}/${repo}`,
        ...(branch === undefined || branch === '' ? {} : { branch }),
        ...(subpath === undefined || subpath === '' ? {} : { subpath }),
      }
    }
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      return { label: parsed.hostname }
    } catch (_error) {
      // Partial URL while typing shows no preview yet.
      return {}
    }
  }
  return {}
}

/**
 * Modal dialog for registering an external plugin/skill/MCP marketplace catalog (GitHub `owner/repo`, Git URL,
 * optional auto-inferred branch & subpath, or direct catalog JSON URL) via `ctx.pluginMarket`.
 * @param props - translator, close callback, and Host catalog registration callback.
 * @returns modal dialog element.
 */
export function AddMarketplaceDialog({
  t, onClose, onRegister,
}: {
  readonly t: CustomizeT
  readonly onClose: () => void
  readonly onRegister: (input: MarketplaceCatalogRegistrationInput) => Promise<MarketplaceCatalogRegistrationResult>
}): ReactNode {
  const [source, setSource] = useState('')
  const [branch, setBranch] = useState('')
  const [subpath, setSubpath] = useState('')
  const [branchTouched, setBranchTouched] = useState(false)
  const [subpathTouched, setSubpathTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const inferred = useMemo(() => inferMarketplaceUrlParts(source), [source])

  useEffect(() => {
    setError(null)
    if (!branchTouched) setBranch(inferred.branch ?? '')
    if (!subpathTouched) setSubpath(inferred.subpath ?? '')
  }, [inferred.branch, inferred.subpath, branchTouched, subpathTouched, source])

  const valid = source.trim() !== '' && !busy

  const submit = (): void => {
    if (!valid) return
    setBusy(true)
    setError(null)
    const trimmedBranch = branch.trim()
    const trimmedSubpath = subpath.trim()
    const payload: MarketplaceCatalogRegistrationInput = {
      source: source.trim(),
      ...(trimmedBranch === '' ? {} : { branch: trimmedBranch }),
      ...(trimmedSubpath === '' ? {} : { subpath: trimmedSubpath }),
    }
    void onRegister(payload).then((result) => {
      setBusy(false)
      if (result.ok) onClose()
      else setError(result.message ?? t('marketplaceAddFailed'))
    })
  }

  return (
    <Dialog
      title={t('addMarketplaceTitle')}
      description={t('addMarketplaceDesc')}
      size="md"
      closeLabel={t('close')}
      onClose={onClose}
      onSubmit={submit}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" kbd="⌘↵" aria-label={t('addMarketplaceSubmit')} disabled={!valid} onClick={submit}>
            {busy ? t('addingMarketplace') : t('addMarketplaceSubmit')}
          </Button>
        </>
      )}
    >
      <div className={css.form}>
        {error !== null && (
          <div className={css.banner} data-v="danger" role="alert">
            <I icon={IconWarningTriangleOutlineRegular} size={14} />
            <span>{error}</span>
          </div>
        )}
        <kit.Field label={t('addMarketplaceInputLabel')}>
          <kit.Input
            aria-label={t('addMarketplaceInputLabel')}
            value={source}
            onChange={(event) => { setSource(event.target.value) }}
            placeholder={t('addMarketplacePlaceholder')}
          />
        </kit.Field>
        {inferred.label !== undefined && (
          <div className={css.previewBox} role="status">
            <div className={css.previewHead}>
              <Badge v="accent">{t('marketplaceInferredPreview')}</Badge>
              <Badge v="outline">{inferred.label}</Badge>
              {inferred.branch !== undefined && <Badge v="outline">{inferred.branch}</Badge>}
              {inferred.subpath !== undefined && <Badge v="outline">{inferred.subpath}</Badge>}
            </div>
          </div>
        )}
        <div className={css.headerFields}>
          <kit.Field label={t('addMarketplaceBranchLabel')}>
            <kit.Input
              aria-label={t('addMarketplaceBranchLabel')}
              value={branch}
              onChange={(event) => { setBranch(event.target.value); setBranchTouched(true) }}
              placeholder={t('addMarketplaceBranchPlaceholder')}
            />
          </kit.Field>
          <kit.Field label={t('addMarketplaceSubpathLabel')}>
            <kit.Input
              aria-label={t('addMarketplaceSubpathLabel')}
              value={subpath}
              onChange={(event) => { setSubpath(event.target.value); setSubpathTouched(true) }}
              placeholder={t('addMarketplaceSubpathPlaceholder')}
            />
          </kit.Field>
        </div>
      </div>
    </Dialog>
  )
}
