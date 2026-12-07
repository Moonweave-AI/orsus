/**
 * Unified "Add from Internet" modal, reusable KEY=VALUE environment variable editor, and client-side
 * preview helpers for auto-detecting GitHub links, URLs, npm/npx/uvx commands, SKILL.md, Claude plugins,
 * and standard `{ "mcpServers": ... }` JSON payloads.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/internet-install-dialog
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Globe, Plus, Sparkles, Trash2 } from 'lucide-react'
import {
  Dialog, IconWarningTriangleOutlineRegular, lab,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { Outcome, UniversalExtensionInstallInput } from './controller.ts'
import type { CustomizeKey, CustomizeT } from './locales.ts'
import {
  EXTENSION_DOMAIN_CATEGORIES, normalizeExtensionCategory,
  type ExtensionDomainCategory, type ExtensionInspectionPreview, type NormalizedExtensionTrack,
} from './types.ts'
import css from './Customize.module.css'

const { Badge, Button, Chip, I } = lab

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
              <lab.Input
                aria-label={`${t('envKeyPlaceholder')} ${String(index + 1)}`}
                value={row.key}
                placeholder={t('envKeyPlaceholder')}
                onChange={(event) => {
                  onChange(rows.map(item => item.id === row.id ? { ...item, key: event.target.value } : item))
                }}
              />
              <lab.Input
                aria-label={`${t('envValuePlaceholder')} ${String(index + 1)}`}
                value={row.value}
                placeholder={t('envValuePlaceholder')}
                onChange={(event) => {
                  onChange(rows.map(item => item.id === row.id ? { ...item, value: event.target.value } : item))
                }}
              />
              <Button
                size="xs"
                v="ghost"
                icon={Trash2}
                aria-label={t('removeEnvVar')}
                onClick={() => { onChange(rows.filter(item => item.id !== row.id)) }}
              />
            </div>
          ))}
        </div>
      )}
      <div>
        <Button size="xs" v="secondary" icon={Plus} onClick={() => { onChange([...rows, makeEnvRow()]) }}>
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
  t, onClose, onInspect, onInstall,
}: {
  readonly t: CustomizeT
  readonly onClose: () => void
  readonly onInspect: (source: string) => Promise<Outcome>
  readonly onInstall: (input: UniversalExtensionInstallInput) => Promise<Outcome>
}): ReactNode {
  const [source, setSource] = useState('')
  const [customName, setCustomName] = useState('')
  const [category, setCategory] = useState<ExtensionDomainCategory | 'auto'>('auto')
  const [cwd, setCwd] = useState('')
  const [envRows, setEnvRows] = useState<readonly EnvRow[]>([])
  const [preview, setPreview] = useState<ExtensionInspectionPreview | null>(null)
  const [inspecting, setInspecting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const heuristicTrack = useMemo(() => quickDetectExtensionTrack(source), [source])
  const effectiveTrack = preview?.track ?? heuristicTrack
  const showProcessOptions = effectiveTrack === 'mcp-server' || effectiveTrack === 'claude-plugin'

  useEffect(() => {
    setPreview(null)
    setError(null)
  }, [source])

  const runInspect = (): void => {
    const trimmed = source.trim()
    if (trimmed === '' || inspecting || busy) return
    setInspecting(true)
    setError(null)
    void onInspect(trimmed).then((outcome) => {
      setInspecting(false)
      if (!outcome.ok) {
        setError(t(outcome.key))
        return
      }
      const parsed = readInspectionPreview(outcome.value)
      if (parsed === undefined) {
        setError(t('reason.extension.invalid-source'))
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
    setError(null)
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
      else setError(t(outcome.key))
    })
  }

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
          <Button v="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button v="secondary" disabled={source.trim() === '' || inspecting || busy} onClick={runInspect}>
            {inspecting ? t('inspectingSource') : t('detectSource')}
          </Button>
          <Button v="primary" kbd="⌘↵" aria-label={t('installAndEnable')} disabled={!valid} onClick={submit}>
            {busy ? t('installingExtension') : t('installAndEnable')}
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
        <lab.Field label={t('addFromInternetInputLabel')}>
          <textarea
            className={css.area}
            rows={4}
            aria-label={t('addFromInternetInputLabel')}
            placeholder={t('addFromInternetPlaceholder')}
            value={source}
            onChange={(event) => { setSource(event.target.value) }}
          />
        </lab.Field>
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
          </div>
        )}
        <lab.Field label={t('detectedTargetName')}>
          <lab.Input
            value={customName}
            onChange={(event) => { setCustomName(event.target.value) }}
            placeholder={preview?.name ?? ''}
          />
        </lab.Field>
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
            <lab.Field label={t('workingDirLabel')}>
              <lab.Input
                value={cwd}
                onChange={(event) => { setCwd(event.target.value) }}
                placeholder={t('workingDirPlaceholder')}
              />
            </lab.Field>
            <EnvVarsEditor t={t} rows={envRows} onChange={setEnvRows} />
          </>
        )}
      </div>
    </Dialog>
  )
}
