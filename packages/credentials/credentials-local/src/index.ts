/**
 * File-backed credentials provider over `$ORSUS_HOME/.credentials.yaml`, layered
 * over the environment in this precedence order:
 *
 * ```text
 * $ORSUS_HOME/.credentials.yaml        (provider-managed, written by set/unset)
 * > inherited process environment    (fallback; this provider never writes it)
 * > <invocation cwd>/.env            (fallback; this provider never writes it)
 * > $ORSUS_HOME/.env                   (fallback; this provider never writes it)
 * ```
 *
 * The managed store wins because a credential the user explicitly saved in
 * the product must take effect consistently for every provider. The launch
 * environment, CI secrets included, applies only while the file stores no
 * value for the reference. See
 * `.agents/notes/implemented/architecture/2026-10-09-stored-credential-precedence.md`.
 *
 * The invoking project may supply a key, because the product trusts the
 * project it is launched in. It ranks below the managed store, so a key stored
 * through the Models page is never displaced by one a checkout happens to carry.
 *
 * The file is the provider-managed writable source: every write re-reads the
 * document under a cross-process writer lock before patching only its own key
 * — comments and the formatting of every untouched entry survive — external
 * edits hot-publish through the seam, and each reload replaces the snapshot
 * wholesale so a deleted entry never lingers in memory.
 *
 * The document holds credentials, which is why `refs` is a strict
 * `CredentialRef`-to-string mapping rather than a dotenv file; a foreign
 * top-level key another tool wrote is kept but resolves nothing: a store the
 * Harness owns and never materializes into the environment cannot also serve
 * as the user's environment layer; a store that doubled as the environment
 * layer would shadow non-secret entries behind its precedence, making them
 * silently unreachable.
 * @module @moonweaveai/orsus-credentials-local
 */

import { Context, Service } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { watch as chokidarWatch } from 'chokidar'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Document, isMap, isScalar, parseDocument, type YAMLError } from 'yaml'
import { withFileLock, writeFileAtomic } from '@moonweaveai/orsus-atomic-write'
import { canonicalizeWatchPath, resolveOrsusHome } from '@moonweaveai/orsus-home-paths'
import { launchEnvironmentOf } from '@moonweaveai/orsus-launch-environment'
import { CredentialProvider, credentialKey, credentialRef, isCredentialRefName, parseCredentialKey } from '@moonweaveai/orsus-credentials'
import type {
  ApiKeyRecord,
  CredentialInfo,
  CredentialKey,
  CredentialRecord,
  CredentialRecordEntry,
  CredentialRecordInfo,
  CredentialRef,
  ResolvedCredential,
} from '@moonweaveai/orsus-credentials'
import type { LaunchEnvironmentEntry } from '@moonweaveai/orsus-launch-environment'
import {
  assertKeychainService,
  createKeychainBackend,
  KeychainError,
  runKeychainCommand,
} from './keychain.ts'
import type { KeychainBackend, KeychainCommandRunner } from './keychain.ts'

export {
  createKeychainBackend,
  KeychainError,
  runKeychainCommand,
} from './keychain.ts'
export type {
  KeychainBackend,
  KeychainCommand,
  KeychainCommandResult,
  KeychainCommandRunner,
  KeychainFailureReason,
} from './keychain.ts'

/** Basename of the credentials document inside the harness home. */
export const CREDENTIALS_FILENAME = '.credentials.yaml'

/** Plugin config: file location and hot-reload behavior. */
export interface Config {
  /** Credentials document path; defaults to `.credentials.yaml` under the harness home. */
  path?: string
  /** Harness home used when `path` is omitted; defaults to `$ORSUS_HOME` or `~/.orsus`. */
  orsusHome?: string
  /** Watch the document and hot-publish external edits; defaults to true. */
  watch?: boolean
  /** Watcher write-settle window in milliseconds; defaults to 100. */
  debounceMs?: number
  /**
   * Where new secrets are stored: the private `0600` file, or the OS keychain
   * (macOS Keychain, Windows Credential Manager, Linux Secret Service). A
   * host without a usable keychain falls back to the file with a warning.
   * Defaults to `file`.
   */
  storage?: 'file' | 'keychain'
  /** Keychain service name that groups this store's entries; defaults to `moonweaveai-dsh`, where earlier releases saved entries. */
  keychainService?: string
  /**
   * Move every secret still in the file into the keychain at startup, once the
   * keychain is active. Defaults to false; {@link LocalCredentialProvider.migrateToKeychain} does the same on demand.
   */
  migrate?: boolean
}

/** Fully resolved provider parameters; defaulting happens here, never inline. */
interface ResolvedSpec {
  filename: string
  watch: boolean
  debounceMs: number
}

/**
 * Resolve the runtime spec from plugin config: an explicit `path` wins,
 * otherwise the document lives at `<harness home>/.credentials.yaml`.
 * @param config - raw plugin config.
 * @returns the resolved file location and watch behavior.
 */
export function resolveSpec(config: Config): ResolvedSpec {
  return {
    filename: resolve(config.path ?? join(resolveOrsusHome(config.orsusHome), CREDENTIALS_FILENAME)),
    watch: config.watch ?? true,
    debounceMs: config.debounceMs ?? 100,
  }
}

/** Fully resolved keychain parameters. */
interface ResolvedKeychainSpec {
  storage: 'file' | 'keychain'
  service: string
  migrate: boolean
}

/**
 * Resolve the keychain parameters from plugin config.
 * @param config - raw plugin config.
 * @returns the requested storage, the keychain service name, and the migration opt-in.
 * @throws TypeError when the service name needs quoting in a keychain command.
 */
export function resolveKeychainSpec(config: Config): ResolvedKeychainSpec {
  return {
    storage: config.storage ?? 'file',
    service: assertKeychainService(config.keychainService ?? 'moonweaveai-dsh'),
    migrate: config.migrate ?? false,
  }
}

/** Permission bits outside the owner; a credentials document must have none of them. */
const GROUP_OTHER_BITS = 0o077

/**
 * How long a record write waits for the cross-process writer lock. A record
 * mutation runs its caller's decision while holding the lock, and for the
 * operation this half exists to serve — an owner refreshing an expired token —
 * that decision includes a network round trip. The file-work default would
 * fail every other writer of this document for its duration. A contender's
 * wait is sized by the longest holder it can meet, and refs and records share
 * one file and one lock, so every writer of this document — reference writes
 * and record deletes included — waits this long, not only the mutation that
 * holds it. Like the retry cadence in `orsus-atomic-write`, this is a
 * robustness bound of the write protocol rather than a deployment choice: it
 * is sized by what a provider request costs, which no deployment varies.
 */
const DOCUMENT_LOCK_WAIT_MS = 30_000

/**
 * Reject a credentials document other OS users can read, before its contents
 * are read at all. The provider creates and replaces the file at `0600`, but a
 * hand-written or externally generated one carries whatever umask produced it,
 * and silently serving secrets out of a world-readable file would make the
 * mode the provider promises meaningless.
 *
 * POSIX only: Windows has no mode to inspect — its ACLs are not expressible
 * here — so the check is skipped rather than faked, and the file's protection
 * there is whatever the create and replace APIs express.
 * @param filename - absolute path of the document.
 * @throws when the path hierarchy is invalid or the file exists with group or other permission bits set.
 */
async function assertOwnerOnly(filename: string): Promise<void> {
  let mode: number
  try {
    mode = (await stat(filename)).mode
  } catch (error) {
    if (!isENOENT(error)) throw error
    await canonicalizeWatchPath(filename)
    return
  }
  /* v8 ignore next -- POSIX coverage cannot take the Windows peer; native Windows coverage does. */
  if (process.platform === 'win32') return
  /* v8 ignore start -- Windows has no POSIX mode enforcement; POSIX behavior tests enforce this peer. */
  const offending = mode & GROUP_OTHER_BITS
  if (offending === 0) return
  throw new Error(
    `credentials-local: ${filename} is readable beyond its owner (mode ${(mode & 0o777).toString(8)});`
    + ` run "chmod 600 ${filename}" before starting again`,
  )
  /* v8 ignore stop */
}

/** Whether a filesystem error means absence; every non-ENOENT failure must surface. */
function isENOENT(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

/**
 * Describe one YAML parse failure without quoting the source. The parser's own
 * message embeds the offending line, which here holds a secret.
 * @param error - the parser's error.
 * @returns the error code with its line and column.
 */
function describeYamlError(error: YAMLError): string {
  const at = error.linePos?.[0]
  /* v8 ignore next -- `prettyErrors` populates linePos on every error; the guard answers its optional type */
  const where = at === undefined ? '' : ` at line ${String(at.line)}, column ${String(at.col)}`
  return `${error.code}${where}`
}

/** The document layout this build reads and writes. */
export const DOCUMENT_VERSION = 1

/**
 * Names of the entries whose secrets live in the OS keychain. The document
 * keeps these names (and each record's tag) so the store can enumerate them;
 * the secret values are in the keychain only.
 */
export interface KeychainIndex {
  /** References stored in the keychain. */
  refs: Set<string>
  /** Records stored in the keychain, with the tag of each. */
  records: Map<string, CredentialRecord['kind']>
}

/** One parsed credentials document: the two key spaces it stores, keyed as written, plus the top-level keys it does not read. */
export interface CredentialsDocument {
  /** Reference entries, keyed by {@link CredentialRef}. */
  refs: Map<string, string>
  /** Stored records, keyed by {@link CredentialKey}. */
  records: Map<string, CredentialRecord>
  /** Entries whose secrets live in the OS keychain. */
  keychain: KeychainIndex
  /** Top-level keys this build does not read; they stay on disk and resolve nothing. */
  ignoredKeys: string[]
}

/**
 * Parse one credentials document. Inside `refs` and `records` everything is
 * rejected rather than skipped — a key that is not addressable, a wrong-typed
 * value, an unknown record tag or field — because a silently ignored entry
 * reads as "the credential I stored has no effect"; an unversioned root is
 * rejected too. An unknown top-level key is returned in `ignoredKeys` for the
 * caller to report, so a foreign entry another tool wrote does not stop boot.
 * Duplicate keys surface as parser errors. An empty document is an empty store
 * and needs no version.
 * @param text - the document's text.
 * @param filename - absolute path, quoted in errors.
 * @returns the parsed references, records, and ignored top-level keys.
 */
export function parseCredentialsDocument(text: string, filename: string): CredentialsDocument {
  // `prettyErrors` is on only for `linePos`; `error.message` is never used,
  // because the parser quotes the offending source line and in this document
  // that line is a secret. Only the code and position leave this function, and
  // the same rule governs every other diagnostic here — a key name is safe to
  // print, a value is not.
  const document = parseDocument(text, { prettyErrors: true, uniqueKeys: true })
  if (document.errors.length > 0) {
    throw new Error(`credentials-local: invalid document at ${filename}: ${
      document.errors.map(describeYamlError).join('; ')}`)
  }
  const root: unknown = document.toJS() ?? {}
  if (typeof root !== 'object' || root === null || Array.isArray(root)) {
    throw new TypeError(`credentials-local: ${filename} must be a mapping`)
  }
  const fields = root as Record<string, unknown>
  const keys = Object.keys(fields)
  // An empty (or comment-only) document is the empty store and needs no
  // version: there is nothing in it a later layout could have meant.
  if (keys.length === 0) return { refs: new Map(), records: new Map(), keychain: emptyKeychainIndex(), ignoredKeys: [] }
  if (!('version' in fields)) {
    throw new Error(
      `credentials-local: ${filename} uses the pre-release flat layout. Add \`version: ${DOCUMENT_VERSION}\``
      + ` and nest the existing ${keys.length} ${keys.length === 1 ? 'entry' : 'entries'} under \`refs:\`.`
      + ' No values need to change.',
    )
  }
  if (fields['version'] !== DOCUMENT_VERSION) {
    throw new Error(
      `credentials-local: ${filename} declares version ${JSON.stringify(fields['version'])};`
      + ` this build reads version ${DOCUMENT_VERSION}`,
    )
  }
  return {
    refs: parseRefs(fields['refs'], filename),
    records: parseRecords(fields['records'], filename),
    keychain: parseKeychainIndex(fields['keychain'], filename),
    ignoredKeys: keys.filter(key => !['version', 'refs', 'records', 'keychain'].includes(key)),
  }
}

/**
 * Render the version-1 layout for a pre-release flat document, or `undefined`
 * for anything else. The flat layout is recognized exactly — a non-empty
 * top-level mapping of addressable reference names to non-empty string
 * scalars, with no `version` key and no document directives — and the rewrite
 * nests the original lines verbatim under `refs:` at two spaces' indent, so
 * comments, blank lines, and each value's spelling survive byte for byte.
 * Anything the recognizer declines keeps {@link parseCredentialsDocument}'s
 * loud rejection: a document this build cannot prove it understands is never
 * rewritten. Remove with the pre-release stance at the first tagged release.
 * @param text - the document's text.
 * @returns the migrated text, or `undefined` when the text is not the recognized flat layout.
 */
export function renderFlatLayoutMigration(text: string): string | undefined {
  const document = parseDocument(text, { prettyErrors: true, uniqueKeys: true })
  if (document.errors.length > 0) return undefined
  const flat = document.contents
  if (!isMap(flat) || flat.items.length === 0) return undefined
  for (const line of text.split('\n')) {
    // A directive or document marker would not survive being indented into
    // the `refs:` block; no shipped writer ever emitted one here.
    if (/^(%|---|\.\.\.)/.test(line)) return undefined
  }
  for (const pair of flat.items) {
    if (!isScalar(pair.key) || typeof pair.key.value !== 'string' || pair.key.value === 'version') return undefined
    try {
      credentialRef(pair.key.value)
    } catch {
      // Only credentialRef's rejection of a non-POSIX name lands here; the
      // flat reader refused such a key too, so this is not the recognized
      // layout and the loud rejection stands.
      return undefined
    }
    if (!isScalar(pair.value) || typeof pair.value.value !== 'string' || pair.value.value.length === 0) return undefined
  }
  const body = text.split('\n').map(line => (line.length === 0 ? line : `  ${line}`)).join('\n')
  return `version: ${DOCUMENT_VERSION}\nrefs:\n${body}${text.endsWith('\n') ? '' : '\n'}`
}

/** Admit a `refs` section: POSIX-identifier keys over non-empty string values. */
function parseRefs(section: unknown, filename: string): Map<string, string> {
  const entries = new Map<string, string>()
  for (const [key, value] of Object.entries(asSection(section, 'refs', filename))) {
    // credentialRef throws on anything that is not a POSIX identifier, which
    // is exactly the constraint a stored reference must satisfy to be
    // addressable through the seam.
    credentialRef(key)
    // The key name is quoted, never the value: a wrong-typed entry is still a
    // secret the user meant to store.
    if (typeof value !== 'string') {
      throw new TypeError(`credentials-local: the value for "${key}" in ${filename} must be a string`)
    }
    if (value.length === 0) {
      throw new Error(`credentials-local: the value for "${key}" in ${filename} is empty; remove the key instead`)
    }
    entries.set(key, value)
  }
  return entries
}

/** An index with no keychain entries. */
function emptyKeychainIndex(): KeychainIndex {
  return { refs: new Set(), records: new Map() }
}

/**
 * Admit the `keychain` section: a list of reference names and a mapping of
 * record keys to their tags. It holds names only; a secret value here would
 * be a stored credential in the wrong place, so any other shape is refused.
 */
function parseKeychainIndex(section: unknown, filename: string): KeychainIndex {
  const fields = asSection(section, 'keychain', filename)
  for (const field of Object.keys(fields)) {
    if (field !== 'refs' && field !== 'records') {
      throw new Error(`credentials-local: "keychain" in ${filename} has unknown field "${field}"`)
    }
  }
  const index = emptyKeychainIndex()
  const refs = fields['refs']
  if (refs !== undefined && refs !== null) {
    if (!Array.isArray(refs)) throw new TypeError(`credentials-local: "keychain.refs" in ${filename} must be a list`)
    for (const name of refs) {
      if (typeof name !== 'string') {
        throw new TypeError(`credentials-local: "keychain.refs" in ${filename} must list reference names`)
      }
      credentialRef(name)
      index.refs.add(name)
    }
  }
  for (const [key, kind] of Object.entries(asSection(fields['records'], 'keychain.records', filename))) {
    parseCredentialKey(key)
    if (kind !== 'api-key' && kind !== 'grant') {
      throw new Error(`credentials-local: keychain record "${key}" in ${filename} has unknown kind`)
    }
    index.records.set(key, kind)
  }
  return index
}

/** Admit a `records` section: `<scope>/<id>` keys over tagged record mappings. */
function parseRecords(section: unknown, filename: string): Map<string, CredentialRecord> {
  const entries = new Map<string, CredentialRecord>()
  for (const [key, value] of Object.entries(asSection(section, 'records', filename))) {
    parseCredentialKey(key)
    entries.set(key, parseRecord(key, value, filename))
  }
  return entries
}

/**
 * Refuse an api-key record the read path could not admit, before it is
 * rendered: an empty key, an env name outside the reference grammar, or an
 * empty env value would persist a document `parseRecord` rejects at the next
 * boot — a durable-boundary write is validated where it is written.
 * @param key - the record's credential key, for the failure message.
 * @param record - the api-key record a mutation returned.
 */
function assertStorableApiKey(key: CredentialKey, record: ApiKeyRecord): void {
  if (record.key !== undefined && record.key.length === 0) {
    throw new TypeError(`credentials-local: record "${key}" has an empty key; omit the field instead`)
  }
  for (const [name, value] of Object.entries(record.env ?? {})) {
    credentialRef(name)
    if (value.length === 0) {
      throw new TypeError(`credentials-local: record "${key}" env "${name}" must be a non-empty string`)
    }
  }
}

/** One section of the document as a plain mapping; absent and null both mean empty. */
function asSection(section: unknown, name: string, filename: string): Record<string, unknown> {
  if (section === undefined || section === null) return {}
  if (typeof section !== 'object' || Array.isArray(section)) {
    throw new TypeError(`credentials-local: "${name}" in ${filename} must be a mapping`)
  }
  return section as Record<string, unknown>
}

/** Admit one record entry, rejecting an unknown tag or field rather than dropping it. */
function parseRecord(key: string, value: unknown, filename: string): CredentialRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`credentials-local: record "${key}" in ${filename} must be a mapping`)
  }
  const fields = value as Record<string, unknown>
  const kind = fields['kind']
  if (kind === 'api-key') {
    assertFields(key, fields, ['kind', 'key', 'env'], filename)
    const apiKey = fields['key']
    if (apiKey !== undefined && (typeof apiKey !== 'string' || apiKey.length === 0)) {
      throw new TypeError(`credentials-local: record "${key}" in ${filename} has a non-string or empty key`)
    }
    const env = parseRecordEnv(key, fields['env'], filename)
    return {
      kind: 'api-key',
      ...apiKey === undefined ? {} : { key: apiKey },
      ...env === undefined ? {} : { env },
    }
  }
  if (kind === 'grant') {
    assertFields(key, fields, ['kind', 'payload'], filename)
    if (!('payload' in fields)) {
      throw new Error(`credentials-local: record "${key}" in ${filename} has no payload`)
    }
    assertJsonValue(`record "${key}" payload in ${filename}`, fields['payload'], new Set())
    return { kind: 'grant', payload: fields['payload'] }
  }
  if (kind === undefined) throw new Error(`credentials-local: record "${key}" in ${filename} has no kind`)
  throw new Error(`credentials-local: record "${key}" in ${filename} has unknown kind ${JSON.stringify(kind)}`)
}

/** Reject a field the tag does not define, so a typo is not silently dropped. */
function assertFields(key: string, fields: Record<string, unknown>, allowed: string[], filename: string): void {
  for (const field of Object.keys(fields)) {
    if (!allowed.includes(field)) {
      throw new Error(`credentials-local: record "${key}" in ${filename} has unknown field "${field}"`)
    }
  }
}

/** Admit an api-key record's provider environment: POSIX names over non-empty strings. */
function parseRecordEnv(key: string, env: unknown, filename: string): Record<string, string> | undefined {
  if (env === undefined) return undefined
  if (typeof env !== 'object' || env === null || Array.isArray(env)) {
    throw new TypeError(`credentials-local: record "${key}" in ${filename} has a non-mapping env`)
  }
  const parsed: Record<string, string> = {}
  for (const [name, value] of Object.entries(env as Record<string, unknown>)) {
    credentialRef(name)
    if (typeof value !== 'string' || value.length === 0) {
      throw new TypeError(
        `credentials-local: record "${key}" env "${name}" in ${filename} must be a non-empty string`,
      )
    }
    parsed[name] = value
  }
  return parsed
}

/**
 * Reject a payload that cannot survive a JSON round trip, on the way in and on
 * the way out. The seam promises owners their payload comes back exactly as
 * written, and both directions can break that: a document may spell `.inf` or
 * an alias cycle, and an owner may hand over a `Date`, a class instance, or a
 * `bigint` that this document has no faithful spelling for. Neither the value
 * nor any nested value is quoted in a diagnostic.
 * @param where - the subject named in a diagnostic, already free of any value.
 * @param value - the payload or nested value to admit.
 * @param seen - objects on the current path, for cycle detection.
 * @throws TypeError naming `where` when the value cannot round-trip.
 */
function assertJsonValue(where: string, value: unknown, seen: Set<object>): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return
    throw new TypeError(`credentials-local: ${where} holds a non-finite number`)
  }
  if (typeof value === 'object') {
    if (seen.has(value)) throw new TypeError(`credentials-local: ${where} is cyclic`)
    if (Object.getPrototypeOf(value) === Object.prototype || Array.isArray(value)) {
      seen.add(value)
      for (const nested of Object.values(value)) assertJsonValue(where, nested, seen)
      seen.delete(value)
      return
    }
  }
  throw new TypeError(`credentials-local: ${where} holds a value JSON cannot represent`)
}

/**
 * The comment-preserving mutable tree one edit renders from. Editing the
 * parsed document rather than rebuilding it keeps comments and the formatting
 * of every untouched entry; an absent document starts a fresh one.
 * @param text - the current document text, `undefined` while the file is absent.
 * @returns the tree to edit, carrying this build's version stamp.
 */
function mutableDocument(text: string | undefined): Document {
  // `text` only ever caches content that parsed successfully, so this re-parse
  // for the mutable comment-preserving tree cannot fail. `intAsBigInt` keeps an
  // integer beyond 2^53 in a foreign top-level entry exact when re-serialized.
  const document = text === undefined ? new Document({}) : parseDocument(text, { intAsBigInt: true })
  // Stamped on every edit so a document this provider creates is readable by
  // the same parser that admitted the one it edits; an existing stamp is
  // rewritten to the identical value.
  document.setIn(['version'], DOCUMENT_VERSION)
  return document
}

/**
 * Render the next document text with one reference set or deleted.
 * @param text - the current document text, `undefined` while the file is absent.
 * @param ref - the reference to write.
 * @param value - the value to store in the file, or `undefined` to delete the file entry.
 * @param inKeychain - whether the keychain now holds the secret, which the `keychain` index records.
 * @returns the text to persist.
 */
function renderRef(
  text: string | undefined,
  ref: CredentialRef,
  value: string | undefined,
  inKeychain: boolean,
): string {
  const document = mutableDocument(text)
  if (value === undefined) deleteSectionEntry(document, 'refs', ref)
  else document.setIn(['refs', ref], value)
  indexKeychainRef(document, ref, inKeychain)
  return document.toString()
}

/** Drop the `keychain` section once it holds no field. */
function pruneKeychainSection(document: Document): void {
  const section: unknown = document.get('keychain', true)
  if (isMap(section) && section.items.length === 0) document.delete('keychain')
}

/**
 * Add or remove one reference name in the `keychain.refs` list.
 * @param document - the mutable tree being edited.
 * @param ref - the reference name.
 * @param present - whether the keychain now holds the secret.
 */
function indexKeychainRef(document: Document, ref: string, present: boolean): void {
  const listed = document.getIn(['keychain', 'refs']) as { toJSON(): string[] } | null | undefined
  const current = new Set<string>(listed?.toJSON() ?? [])
  if (present === current.has(ref)) return
  if (present) current.add(ref)
  else current.delete(ref)
  if (current.size === 0) document.deleteIn(['keychain', 'refs'])
  else document.setIn(['keychain', 'refs'], document.createNode([...current].sort()))
  pruneKeychainSection(document)
}

/**
 * Add or remove one record entry in the `keychain.records` mapping.
 * @param document - the mutable tree being edited.
 * @param key - the record key.
 * @param kind - the record's tag while the keychain holds it, `undefined` when it does not.
 */
function indexKeychainRecord(document: Document, key: string, kind: CredentialRecord['kind'] | undefined): void {
  if (kind === undefined) {
    if (!document.hasIn(['keychain', 'records', key])) return
    document.deleteIn(['keychain', 'records', key])
    const records: unknown = document.getIn(['keychain', 'records'], true)
    if (isMap(records) && records.items.length === 0) document.deleteIn(['keychain', 'records'])
    pruneKeychainSection(document)
    return
  }
  document.setIn(['keychain', 'records', key], kind)
}

/**
 * Render the next document text with one record written or deleted. The record
 * node is replaced wholesale rather than edited field by field: records are
 * machine-written, so there is no hand formatting inside one to preserve.
 * @param text - the current document text, `undefined` while the file is absent.
 * @param key - the record to write.
 * @param record - the record to store in the file, or `undefined` to delete the file entry.
 * @param keychainKind - the tag to index while the keychain holds the record, or `undefined` to drop the index entry.
 * @returns the text to persist.
 */
function renderRecord(
  text: string | undefined,
  key: CredentialKey,
  record: CredentialRecord | undefined,
  keychainKind: CredentialRecord['kind'] | undefined,
): string {
  const document = mutableDocument(text)
  if (record === undefined) deleteSectionEntry(document, 'records', key)
  else document.setIn(['records', key], record)
  indexKeychainRecord(document, key, keychainKind)
  return document.toString()
}

/**
 * Remove one entry from a section, taking its annotation with it. A comment
 * block written above a section's first entry annotates that entry, but the
 * parser attaches it to the section's map rather than to the pair — leaving it
 * behind would move it onto whichever entry became first, which reads as an
 * annotation of a credential nobody wrote it for.
 * @param document - the mutable tree being edited.
 * @param section - the section holding the entry.
 * @param key - the entry to remove.
 */
function deleteSectionEntry(document: Document, section: 'refs' | 'records', key: string): void {
  // The entry may live only in the keychain, in which case the file has nothing to remove.
  if (!document.hasIn([section, key])) return
  const map: unknown = document.get(section, true)
  /* v8 ignore next -- both callers render a delete only for an entry they just
     found in the parsed snapshot, so the section it lives in is always a map;
     the guard is what narrows `get`'s `unknown`. */
  if (isMap(map)) {
    const first = map.items[0]
    /* v8 ignore next -- a map that holds the entry has a first item, and the
       parser admits only scalar keys, so only the identity test can be false. */
    if (first !== undefined && isScalar(first.key) && first.key.value === key) {
      map.commentBefore = null
    }
  }
  document.deleteIn([section, key])
}

/**
 * Structural equality over two admitted JSON values. Records reach this after
 * {@link assertJsonValue}, so the walk meets only JSON shapes; key order is
 * ignored because an external editor may reorder a record's fields without
 * changing what it stores.
 * @param left - one value.
 * @param right - the other value.
 * @returns whether the two carry the same JSON content.
 */
function sameJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) return false
  if (Array.isArray(left) !== Array.isArray(right)) return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every(key => key in right
    && sameJsonValue((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]))
}

/** Where the provider stores new secrets; see {@link LocalCredentialProvider.storageStatus}. */
export interface CredentialStorageStatus {
  /** Storage the configuration asked for. */
  requested: 'file' | 'keychain'
  /** Storage new secrets go to now. */
  active: 'file' | 'keychain'
  /** Keychain backend name while a keychain is reachable. */
  backend?: string
  /** Why a requested keychain is not active; absent when the request was honored. */
  fallback?: 'platform-unsupported' | 'keychain-unavailable'
}

/** Names of the entries {@link LocalCredentialProvider.migrateToKeychain} moved; never values. */
export interface KeychainMigrationResult {
  /** References now stored in the keychain. */
  refs: string[]
  /** Record keys now stored in the keychain. */
  records: string[]
}

/** Error raised when a signed-out session attempts to write user-scoped credentials. */
const SIGNED_OUT_WRITE_ERROR = 'Sign in required to modify credentials'
const PRINCIPAL_REF_SCOPE = 'principal-ref'
/**
 * Record scopes that hold the sign-ins of one person, each with the vault scope its records are stored under while an
 * account is signed in: model provider OAuth, and connected apps.
 */
const USER_SCOPES = [
  { scope: 'llm-pi-ai', vault: 'principal-oauth' },
  { scope: 'integrations', vault: 'principal-integrations' },
] as const
const PRINCIPAL_REF_PREFIX = `${PRINCIPAL_REF_SCOPE}/`
const HEX_PATTERN = /^[0-9a-f]+$/
const IDENTITY_RECORD_KEYS = ['orsus-account-platform/identity', 'cantilune-account-platform/identity'] as const
const RESCOPED_REF_ALIASES: Readonly<Record<string, readonly string[]>> = {
  ORSUS_API_KEY: ['CANTILUNE_API_KEY', 'DSH_API_KEY'],
}

/** Encode a principal account id into a CredentialKey-safe lowercase segment prefix. */
function encodePrincipalUid(uid: string): string {
  return `u${Buffer.from(uid, 'utf8').toString('hex')}`
}

/** Map one principal account id and reference name to its internal vault record key. */
function principalRefKey(uid: string, ref: CredentialRef): CredentialKey {
  return credentialKey(PRINCIPAL_REF_SCOPE, `${encodePrincipalUid(uid)}--${Buffer.from(ref, 'utf8').toString('hex')}`)
}

/** Decode an internal principal-ref record key back to its hex-encoded account id and reference name. */
function decodePrincipalRefKey(key: string): { uidHex: string; ref: CredentialRef } | undefined {
  if (!key.startsWith(PRINCIPAL_REF_PREFIX)) return undefined
  const body = key.slice(PRINCIPAL_REF_PREFIX.length)
  const sep = body.indexOf('--')
  if (sep <= 1 || !body.startsWith('u')) return undefined
  const uidHex = body.slice(1, sep)
  const refHex = body.slice(sep + 2)
  if (!HEX_PATTERN.test(uidHex) || refHex.length === 0 || refHex.length % 2 !== 0 || !HEX_PATTERN.test(refHex)) {
    return undefined
  }
  const decoded = Buffer.from(refHex, 'hex').toString('utf8')
  if (!isCredentialRefName(decoded)) return undefined
  return { uidHex, ref: credentialRef(decoded) }
}

/** Whether a record key belongs to a user-scoped scope, addressed without its account. */
function isUserScopedKey(key: string): boolean {
  return USER_SCOPES.some(entry => key.startsWith(`${entry.scope}/`))
}

/** Map a user-scoped record key to the internal vault record key of one principal account. */
function principalRecordKey(uid: string, key: CredentialKey): CredentialKey {
  const entry = USER_SCOPES.find(candidate => key.startsWith(`${candidate.scope}/`))
  return entry === undefined
    ? key
    : credentialKey(entry.vault, `${encodePrincipalUid(uid)}--${key.slice(entry.scope.length + 1)}`)
}

/** Decode an internal principal record key back to its hex-encoded account id and the key callers use. */
function decodePrincipalRecordKey(key: string): { uidHex: string; userKey: CredentialKey } | undefined {
  const entry = USER_SCOPES.find(candidate => key.startsWith(`${candidate.vault}/`))
  if (entry === undefined) return undefined
  const body = key.slice(entry.vault.length + 1)
  const sep = body.indexOf('--')
  if (sep <= 1 || !body.startsWith('u')) return undefined
  const uidHex = body.slice(1, sep)
  const id = body.slice(sep + 2)
  if (!HEX_PATTERN.test(uidHex) || id.length === 0) return undefined
  return { uidHex, userKey: credentialKey(entry.scope, id) }
}

/** Extract the non-empty secret string stored inside one principal-ref grant record. */
function readPrincipalRefValue(record: CredentialRecord | undefined): string | undefined {
  if (record?.kind !== 'grant' || typeof record.payload !== 'object' || record.payload === null) return undefined
  const value: unknown = Reflect.get(record.payload, 'value')
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Keychain account of one reference. */
function refAccount(ref: string): string {
  return `ref:${ref}`
}

/** Keychain account of one record. */
function recordAccount(key: string): string {
  return `record:${key}`
}

/** File-backed credentials provider (`$ORSUS_HOME/.credentials.yaml`). */
export class LocalCredentialProvider extends CredentialProvider {
  static Config: z<Config> = z.object({
    path: z.string(),
    orsusHome: z.string(),
    watch: z.boolean().default(true),
    debounceMs: z.number().min(0).default(100),
    storage: z.union(['file', 'keychain']).default('file'),
    keychainService: z.string(),
    migrate: z.boolean().default(false),
  })

  private readonly spec: ResolvedSpec
  private readonly keychainSpec: ResolvedKeychainSpec
  /**
   * Raw text of the last read or persisted document; `undefined` while the
   * file is absent. Watcher events whose content equals this cache are no-ops,
   * which is also the self-write suppression.
   */
  private text: string | undefined
  /** Parsed reference snapshot; replaced wholesale on every reload. */
  private values = new Map<string, string>()
  /** Parsed record snapshot; replaced wholesale on every reload. */
  private records = new Map<string, CredentialRecord>()
  /** References whose secrets live in the keychain; replaced wholesale on every reload. */
  private keychainRefs = new Set<string>()
  /** Records whose secrets live in the keychain, with their tags; replaced wholesale on every reload. */
  private keychainRecords = new Map<string, CredentialRecord['kind']>()
  /** The reachable keychain, or `undefined` while none is in use. */
  private keychain: KeychainBackend | undefined
  /** Where secrets are stored now, and why it differs from the request; see {@link storageStatus}. */
  private status: CredentialStorageStatus
  /**
   * Single exclusive operation chain: watcher reloads and line edits run one
   * at a time in queue order (settled tail), so an edit can never render from
   * text a concurrent reload is busy replacing.
   */
  private operations: Promise<void> = Promise.resolve()
  /** Set at dispose: refuse new writes and let in-flight work no-op. */
  private closed = false

  /** Opaque read of {@link closed}: control flow cannot narrow it across awaits. */
  private isClosed(): boolean {
    return this.closed
  }

  constructor(ctx: Context, public config: Config) {
    super(ctx)
    // Programmatic construction may bypass Schemastery normalization; resolve
    // the same defaults in one explicit step either way.
    this.spec = resolveSpec(config)
    this.keychainSpec = resolveKeychainSpec(config)
    this.status = { requested: this.keychainSpec.storage, active: 'file' }
  }

  /**
   * The keychain backend this host would use; tests and embedders replace it
   * to supply another process boundary.
   * @returns the backend, or `undefined` when the platform has no supported keychain.
   */
  protected openKeychain(): KeychainBackend | undefined {
    return createKeychainBackend(process.platform, this.keychainRunner(), this.keychainSpec.service)
  }

  /**
   * The process boundary keychain commands go through.
   * @returns the runner; defaults to a shell-free child process.
   */
  protected keychainRunner(): KeychainCommandRunner {
    return runKeychainCommand
  }

  /**
   * Report where new secrets go and why.
   * @returns the requested and active storage, the backend name while the keychain is active, and the fallback reason otherwise.
   */
  storageStatus(): CredentialStorageStatus {
    return { ...this.status }
  }

  /**
   * The managed document, plus the invoking directory's and Harness home's
   * `.env` files this provider falls back to.
   */
  override secretPaths(): readonly string[] {
    return [this.spec.filename, resolve('.env'), join(resolveOrsusHome(this.config.orsusHome), '.env')]
  }

  /** The managed document, which every write replaces through a temporary sibling under a sibling lock. */
  override replacedSecretPaths(): readonly string[] {
    return [this.spec.filename]
  }

  /** The inherited-environment value for a reference, or `undefined` when empty or unset. */
  private inherited(ref: CredentialRef): string | undefined {
    const entry = launchEnvironmentOf(this.ctx).getFrom(ref, ['process'])
    return entry !== undefined && entry.value.length > 0 ? entry.value : undefined
  }

  /**
   * The `.env` fallback for a reference — below the managed store, never above
   * it. The invoking project ranks over the user's home file, matching the
   * environment layering: the more specific location wins.
   */
  private dotenvFallback(ref: CredentialRef): LaunchEnvironmentEntry | undefined {
    const entry = launchEnvironmentOf(this.ctx).getFrom(ref, ['project-env', 'user-env'])
    return entry !== undefined && entry.value.length > 0 ? entry : undefined
  }

  async* [Service.init](): AsyncGenerator<() => Promise<void> | void, void, void> {
    yield async () => {
      // Drain: refuse new operations, then settle the queued ones so disposal
      // completes only once storage is quiescent.
      this.closed = true
      await this.operations
    }
    await this.loadInitial()
    await this.prepareKeychain()
    if (this.keychain !== undefined && this.keychainSpec.migrate) {
      try {
        await this.migrateToKeychain()
      } catch (error) {
        this.ctx.logger.warn('credentials-local: migration to the keychain stopped; remaining entries stay in %s', this.spec.filename)
        this.ctx.logger.warn(error)
      }
    }
    if (!this.spec.watch) return
    const watcher = chokidarWatch(await canonicalizeWatchPath(this.spec.filename), {
      ignoreInitial: true,
      awaitWriteFinish: {
        stabilityThreshold: this.spec.debounceMs,
        pollInterval: Math.max(1, Math.min(this.spec.debounceMs, 10)),
      },
    })
    watcher.on('all', () => {
      if (this.closed) return
      this.queueRefresh()
    })
    watcher.on('ready', () => {
      // The initial load raced the watcher's own setup: a change written
      // between that read and the watcher becoming active never fires an
      // event. One reconcile at ready closes the gap.
      if (this.closed) return
      this.queueRefresh()
    })
    const reportWatcherError = (error: unknown): void => {
      // A watcher error after disposal is not actionable: the watched home is
      // going away with this provider, and logging it would be noise.
      if (this.closed) return
      this.ctx.logger.warn('credentials-local: watcher error on %s', this.spec.filename)
      this.ctx.logger.warn(error)
    }
    watcher.on('error', reportWatcherError)
    yield async () => {
      // Quiesce: stop accepting events, close the watcher, then wait out any
      // queued or in-flight operation so nothing publishes after disposal.
      this.closed = true
      // `close()` drops every listener but leaves a scheduled write-settle
      // poll; its straggler stats the document this teardown is deleting,
      // which Windows reports as EPERM, and an 'error' emission with no
      // listener is rethrown as an uncaught exception. Re-attach across the
      // close so that straggler stays inside this provider.
      const closing = watcher.close()
      watcher.on('error', reportWatcherError)
      await closing
      await this.operations
    }
  }

  /** Active account id when `activePrincipalScope` names a signed-in account. */
  private activeAccountUid(): string | undefined {
    if (this.activePrincipalScope === null) return undefined
    if (this.activePrincipalScope.startsWith('account-') && this.activePrincipalScope.length > 'account-'.length) {
      return this.activePrincipalScope.slice('account-'.length)
    }
    return undefined
  }

  /** Whether a non-null principal scope is currently signed out (no active user). */
  private isSignedOutScope(): boolean {
    return this.activePrincipalScope !== null && this.activeAccountUid() === undefined
  }

  /** Account id designated as the pre-vault legacy local owner, if recorded in the identity state. */
  private legacyOwnerAccountUid(): string | undefined {
    for (const key of IDENTITY_RECORD_KEYS) {
      const record = this.records.get(key)
      if (record?.kind !== 'grant' || typeof record.payload !== 'object' || record.payload === null) continue
      const ownerId: unknown = Reflect.get(record.payload, 'legacyOwnerId')
      if (typeof ownerId === 'string' && ownerId.length > 0) return ownerId
    }
    return undefined
  }

  /** Whether `uid` is the signed-in account designated to inherit pre-vault unscoped entries. */
  private isLegacyOwnerAccount(uid: string | undefined): boolean {
    return uid !== undefined && uid === this.legacyOwnerAccountUid()
  }

  /** Look up a ref (and rescoped legacy aliases such as `CANTILUNE_API_KEY` for `ORSUS_API_KEY`) in top-level file/keychain refs. */
  private async resolveTopLevelFileOrKeychainRef(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    const candidates = [ref, ...(RESCOPED_REF_ALIASES[ref] ?? []).map(alias => credentialRef(alias))]
    for (const candidate of candidates) {
      const stored = this.values.get(candidate)
      if (stored !== undefined) return { value: stored, source: 'file' }
      const sealed = await this.readKeychainRef(candidate)
      if (sealed !== undefined) return { value: sealed, source: 'keychain' }
    }
    return undefined
  }

  /** Remap a user-scoped record key into the active principal's vault when signed in. */
  private resolveStorageRecordKey(key: CredentialKey): CredentialKey {
    const uid = this.activeAccountUid()
    return uid === undefined ? key : principalRecordKey(uid, key)
  }

  /**
   * Switch the active principal scope and notify live listeners for every known
   * reference and user-scoped record so model catalogs, settings cards, and connected apps refresh.
   * @param scope - `'account-<id>'`, `'signed-out'`, or `null` for legacy local-owner mode.
   */
  override setPrincipalScope(scope: string | null): void {
    if (scope === this.activePrincipalScope) return
    const affectedRefs = new Set<CredentialRef>()
    for (const ref of this.values.keys()) affectedRefs.add(credentialRef(ref))
    for (const ref of this.keychainRefs) affectedRefs.add(credentialRef(ref))
    const affectedRecords = new Set<CredentialKey>()
    for (const key of new Set([...this.records.keys(), ...this.keychainRecords.keys()])) {
      const refEntry = decodePrincipalRefKey(key)
      if (refEntry !== undefined) {
        affectedRefs.add(refEntry.ref)
        continue
      }
      if (isUserScopedKey(key)) {
        affectedRecords.add(parseCredentialKey(key))
        continue
      }
      const principalEntry = decodePrincipalRecordKey(key)
      if (principalEntry !== undefined) affectedRecords.add(principalEntry.userKey)
    }
    this.activePrincipalScope = scope
    for (const ref of affectedRefs) this.notifyUpdated(ref)
    for (const key of affectedRecords) this.notifyRecordUpdated(key)
  }

  protected override async resolveCredential(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    if (this.isSignedOutScope()) return undefined
    const uid = this.activeAccountUid()
    if (uid !== undefined) {
      const storageKey = principalRefKey(uid, ref)
      const fileValue = readPrincipalRefValue(this.records.get(storageKey))
      if (fileValue !== undefined) return { value: fileValue, source: 'file' }
      const sealedValue = readPrincipalRefValue(await this.readKeychainRecord(storageKey))
      if (sealedValue !== undefined) return { value: sealedValue, source: 'keychain' }
      if (uid === this.legacyOwnerAccountUid()) {
        return this.resolveTopLevelFileOrKeychainRef(ref)
      }
      return undefined
    }
    const direct = await this.resolveTopLevelFileOrKeychainRef(ref)
    if (direct !== undefined) return direct
    const envCandidates = [ref, ...(RESCOPED_REF_ALIASES[ref] ?? []).map(alias => credentialRef(alias))]
    for (const candidate of envCandidates) {
      const inherited = this.inherited(candidate)
      if (inherited !== undefined) return { value: inherited, source: 'env' }
      const fallback = this.dotenvFallback(candidate)
      if (fallback !== undefined) return { value: fallback.value, source: fallback.source }
    }
    return undefined
  }

  override async describe(ref: CredentialRef): Promise<CredentialInfo> {
    if (this.isSignedOutScope()) return { configured: false, writable: false }
    const uid = this.activeAccountUid()
    if (uid !== undefined) {
      const storageKey = principalRefKey(uid, ref)
      if (readPrincipalRefValue(this.records.get(storageKey)) !== undefined) {
        return { configured: true, source: 'file', writable: true }
      }
      if (readPrincipalRefValue(await this.readKeychainRecord(storageKey)) !== undefined) {
        return { configured: true, source: 'keychain', writable: true }
      }
      if (uid === this.legacyOwnerAccountUid()) {
        const inheritedLegacy = await this.resolveTopLevelFileOrKeychainRef(ref)
        if (inheritedLegacy !== undefined) {
          return { configured: true, source: inheritedLegacy.source, writable: true }
        }
      }
      return { configured: false, writable: true }
    }
    const direct = await this.resolveTopLevelFileOrKeychainRef(ref)
    if (direct !== undefined) return { configured: true, source: direct.source, writable: true }
    // Every reference is writable: a set writes the managed file, which
    // outranks every fallback, and an unset exposes the fallback again.
    const envCandidates = [ref, ...(RESCOPED_REF_ALIASES[ref] ?? []).map(alias => credentialRef(alias))]
    for (const candidate of envCandidates) {
      if (this.inherited(candidate) !== undefined) return { configured: true, source: 'env', writable: true }
      const fallback = this.dotenvFallback(candidate)
      if (fallback !== undefined) return { configured: true, source: fallback.source, writable: true }
    }
    return { configured: false, writable: true }
  }

  override async set(ref: CredentialRef, value: string): Promise<void> {
    if (this.isSignedOutScope()) throw new Error(SIGNED_OUT_WRITE_ERROR)
    if (value.length === 0) {
      throw new Error(`credentials-local: an empty value cannot be stored for "${ref}"; use unset`)
    }
    const uid = this.activeAccountUid()
    if (uid !== undefined) {
      const storageKey = principalRefKey(uid, ref)
      await this.writeRawRecord(
        storageKey,
        () => Promise.resolve({ kind: 'grant', payload: { ref: String(ref), value } }),
        undefined,
      )
      this.notifyUpdated(ref)
      return
    }
    await this.write(ref, value)
  }

  override async unset(ref: CredentialRef): Promise<void> {
    if (this.isSignedOutScope()) throw new Error(SIGNED_OUT_WRITE_ERROR)
    const uid = this.activeAccountUid()
    if (uid !== undefined) {
      const storageKey = principalRefKey(uid, ref)
      let changed = await this.deleteRawRecord(storageKey, undefined)
      if (uid === this.legacyOwnerAccountUid()) {
        const legacyTargets = [ref, ...(RESCOPED_REF_ALIASES[ref] ?? []).map(alias => credentialRef(alias))]
        for (const target of legacyTargets) {
          if (this.values.has(target) || this.keychainRefs.has(target)) {
            await this.write(target, undefined)
            changed = true
          }
        }
      }
      if (changed) this.notifyUpdated(ref)
      return
    }
    await this.write(ref, undefined)
  }

  protected override async readCredentialRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    if (this.isSignedOutScope() && isUserScopedKey(key)) return undefined
    const storageKey = this.resolveStorageRecordKey(key)
    const direct = this.records.get(storageKey) ?? await this.readKeychainRecord(storageKey)
    if (direct !== undefined) return direct
    if (storageKey !== key && isUserScopedKey(key) && this.isLegacyOwnerAccount(this.activeAccountUid())) {
      return this.records.get(key) ?? await this.readKeychainRecord(key)
    }
    return undefined
  }

  override describeRecord(key: CredentialKey): Promise<CredentialRecordInfo> {
    if (this.isSignedOutScope() && isUserScopedKey(key)) {
      return Promise.resolve({ configured: false, writable: false })
    }
    const storageKey = this.resolveStorageRecordKey(key)
    const stored = this.records.get(storageKey)
    const sealedKind = this.keychainRecords.get(storageKey)
    if (stored === undefined && sealedKind !== undefined) {
      return Promise.resolve({ configured: true, kind: sealedKind, writable: true })
    }
    if (stored !== undefined) return Promise.resolve({ configured: true, kind: stored.kind, writable: true })
    if (storageKey !== key && isUserScopedKey(key) && this.isLegacyOwnerAccount(this.activeAccountUid())) {
      const legacyStored = this.records.get(key)
      if (legacyStored !== undefined) return Promise.resolve({ configured: true, kind: legacyStored.kind, writable: true })
      const legacySealed = this.keychainRecords.get(key)
      if (legacySealed !== undefined) return Promise.resolve({ configured: true, kind: legacySealed, writable: true })
    }
    // Presence is the whole fact here: no layer ranks above this document for
    // a record, so nothing can shadow one, and an api-key record carrying
    // neither a key nor environment values is a deliberate statement rather
    // than a blank.
    return Promise.resolve({ configured: false, writable: true })
  }

  override listRecords(): Promise<readonly CredentialRecordEntry[]> {
    const entries = new Map<string, CredentialRecord['kind']>(this.keychainRecords)
    for (const [key, record] of this.records) entries.set(key, record.kind)
    if (this.activePrincipalScope === null) {
      return Promise.resolve([...entries].map(([key, kind]) => ({
        // The parser has already proven every stored key addressable.
        key: parseCredentialKey(key),
        kind,
      })))
    }
    const uid = this.activeAccountUid()
    const uidHex = uid === undefined ? undefined : Buffer.from(uid, 'utf8').toString('hex')
    const inheritLegacy = this.isLegacyOwnerAccount(uid)
    const visible = new Map<CredentialKey, CredentialRecord['kind']>()
    const legacyCandidates: [CredentialKey, CredentialRecord['kind']][] = []
    for (const [key, kind] of entries) {
      if (key.startsWith(PRINCIPAL_REF_PREFIX)) continue
      if (isUserScopedKey(key)) {
        if (inheritLegacy) legacyCandidates.push([parseCredentialKey(key), kind])
        continue
      }
      if (USER_SCOPES.some(entry => key.startsWith(`${entry.vault}/`))) {
        const decoded = decodePrincipalRecordKey(key)
        if (uidHex === undefined || decoded === undefined || decoded.uidHex !== uidHex) continue
        visible.set(decoded.userKey, kind)
        continue
      }
      visible.set(parseCredentialKey(key), kind)
    }
    for (const [key, kind] of legacyCandidates) {
      if (!visible.has(key)) visible.set(key, kind)
    }
    return Promise.resolve([...visible].map(([key, kind]) => ({ key, kind })))
  }

  protected override async modifyCredentialRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    if (this.isSignedOutScope() && isUserScopedKey(key)) {
      throw new Error(SIGNED_OUT_WRITE_ERROR)
    }
    const storageKey = this.resolveStorageRecordKey(key)
    const legacyFallbackKey = storageKey !== key && isUserScopedKey(key) ? key : undefined
    return this.writeRawRecord(storageKey, mutate, key, legacyFallbackKey)
  }

  override async deleteRecord(key: CredentialKey): Promise<void> {
    if (this.isSignedOutScope() && isUserScopedKey(key)) {
      throw new Error(SIGNED_OUT_WRITE_ERROR)
    }
    const storageKey = this.resolveStorageRecordKey(key)
    const removedScoped = await this.deleteRawRecord(storageKey, undefined)
    let removedLegacy = false
    if (storageKey !== key && isUserScopedKey(key) && this.isLegacyOwnerAccount(this.activeAccountUid())) {
      removedLegacy = await this.deleteRawRecord(key, undefined)
    }
    if (removedScoped || removedLegacy) this.notifyRecordUpdated(key)
  }

  private async writeRawRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
    notifyKey: CredentialKey | undefined,
    legacyFallbackKey?: CredentialKey,
  ): Promise<CredentialRecord | undefined> {
    if (this.isClosed()) throw new Error(`credentials-local is disposed: cannot modify "${key}"`)
    return this.enqueue(async () => {
      if (this.isClosed()) {
        throw new Error(`credentials-local was disposed before the queued "${key}" modify ran`)
      }
      await mkdir(dirname(this.spec.filename), { recursive: true, mode: 0o700 })
      return withFileLock(this.spec.filename, async () => {
        // Read-modify-write: `mutate` must decide against the record as it
        // stands now, not as this process last saw it — another process may
        // have rotated it since.
        await this.reconcileFromDisk()
        const direct = this.records.get(key) ?? await this.readKeychainRecord(key)
        const current = direct !== undefined
          ? direct
          : legacyFallbackKey !== undefined && this.isLegacyOwnerAccount(this.activeAccountUid())
            ? (this.records.get(legacyFallbackKey) ?? await this.readKeychainRecord(legacyFallbackKey))
            : undefined
        const next = await mutate(current)
        if (next === undefined) return current
        // Admitted before it is rendered: what the read path would refuse is
        // refused here first, so a caller can never persist a document the
        // next boot rejects, and a value refused here has not been stored.
        if (next.kind === 'grant') assertJsonValue(`record "${key}" payload`, next.payload, new Set())
        else assertStorableApiKey(key, next)
        const keychain = this.activeKeychain()
        // The secret reaches the keychain first: a failed keychain write leaves the document untouched.
        if (keychain !== undefined) await keychain.write(recordAccount(key), JSON.stringify(next))
        const inFile = keychain === undefined
        const nextText = renderRecord(this.text, key, inFile ? next : undefined, inFile ? undefined : next.kind)
        // 0600: a document holding secrets is never world-readable.
        await writeFileAtomic(this.spec.filename, nextText, { mode: 0o600, dirMode: 0o700 })
        this.text = nextText
        if (keychain === undefined) {
          this.records.set(key, next)
          if (this.keychainRecords.delete(key)) await this.discardKeychainCopy(recordAccount(key))
        } else {
          this.records.delete(key)
          this.keychainRecords.set(key, next.kind)
        }
        // After the commit, on the same terms as a reference write.
        if (notifyKey !== undefined) this.notifyRecordUpdated(notifyKey)
        return next
      }, { waitMs: DOCUMENT_LOCK_WAIT_MS })
    })
  }

  private async deleteRawRecord(
    key: CredentialKey,
    notifyKey: CredentialKey | undefined,
  ): Promise<boolean> {
    if (this.isClosed()) throw new Error(`credentials-local is disposed: cannot delete "${key}"`)
    return this.enqueue(async () => {
      if (this.isClosed()) {
        throw new Error(`credentials-local was disposed before the queued "${key}" delete ran`)
      }
      await mkdir(dirname(this.spec.filename), { recursive: true, mode: 0o700 })
      return withFileLock(this.spec.filename, async () => {
        await this.reconcileFromDisk()
        const sealed = this.keychainRecords.has(key)
        if (!this.records.has(key) && !sealed) return false
        // A secret the keychain cannot delete must not look deleted.
        if (sealed) await this.requireKeychain('delete').delete(recordAccount(key))
        const nextText = renderRecord(this.text, key, undefined, undefined)
        await writeFileAtomic(this.spec.filename, nextText, { mode: 0o600, dirMode: 0o700 })
        this.text = nextText
        this.records.delete(key)
        this.keychainRecords.delete(key)
        if (notifyKey !== undefined) this.notifyRecordUpdated(notifyKey)
        return true
      }, { waitMs: DOCUMENT_LOCK_WAIT_MS })
    })
  }

  /** Queue one exclusive document operation behind every earlier one. */
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.operations.then(operation)
    this.operations = task.then(() => undefined, () => undefined)
    return task
  }

  /** Queue a reload; `refresh()` contains its own failures, so the queued task never rejects. */
  private queueRefresh(): void {
    void this.enqueue(() => this.refresh())
  }

  /** Queue one line edit; disposal is checked on entry and again when the queued edit runs. */
  private async write(ref: CredentialRef, value: string | undefined): Promise<void> {
    const verb = value === undefined ? 'unset' : 'set'
    if (this.isClosed()) {
      throw new Error(`credentials-local is disposed: cannot ${verb} "${ref}"`)
    }
    return this.enqueue(async () => {
      if (this.isClosed()) {
        throw new Error(`credentials-local was disposed before the queued "${ref}" ${verb} ran`)
      }
      // The writer lock's exclusive create needs the parent to exist; 0700
      // because the harness home holds user-private data.
      await mkdir(dirname(this.spec.filename), { recursive: true, mode: 0o700 })
      await withFileLock(this.spec.filename, async () => {
        // Read-modify-write: fold in any on-disk state this process has not
        // observed yet — an external edit still inside the watcher debounce
        // window, a change the watcher missed, or another process's write —
        // so the line edit below can never resurrect a stale document.
        await this.reconcileFromDisk()
        const sealed = this.keychainRefs.has(ref)
        if (value === undefined && !this.values.has(ref) && !sealed) return
        const keychain = value === undefined ? undefined : this.activeKeychain()
        // The keychain changes first: a failed keychain write or delete leaves the
        // document untouched, so a secret never looks removed while it still exists.
        if (value === undefined) {
          if (sealed) await this.requireKeychain('delete').delete(refAccount(ref))
        } else if (keychain !== undefined) {
          await keychain.write(refAccount(ref), value)
        }
        const fileValue = keychain === undefined ? value : undefined
        const nextText = renderRef(this.text, ref, fileValue, keychain !== undefined)
        // 0600: a document holding secrets is never world-readable.
        await writeFileAtomic(this.spec.filename, nextText, { mode: 0o600, dirMode: 0o700 })
        this.text = nextText
        if (fileValue === undefined) this.values.delete(ref)
        else this.values.set(ref, fileValue)
        if (keychain === undefined) this.keychainRefs.delete(ref)
        else this.keychainRefs.add(ref)
        if (sealed && keychain === undefined && value !== undefined) await this.discardKeychainCopy(refAccount(ref))
        // After the commit: a broken observer must never make the durable
        // write look failed.
        this.notifyUpdated(ref)
      }, { waitMs: DOCUMENT_LOCK_WAIT_MS })
    })
  }

  /**
   * Boot read: an absent file is an empty store; an invalid one fails the
   * plugin's activation, because a credentials document that exists but
   * cannot be trusted must never be treated as "no credentials stored". The
   * one exception is the recognized pre-release flat layout, which is
   * upgraded in place first — a key stored by an earlier build must survive
   * the layout change without a hand edit.
   */
  private async loadInitial(): Promise<void> {
    await assertOwnerOnly(this.spec.filename)
    let text: string
    try {
      text = await readFile(this.spec.filename, 'utf8')
    } catch (error) {
      if (!isENOENT(error)) throw error
      return
    }
    if (renderFlatLayoutMigration(text) !== undefined) text = await this.migrateFlatDocument()
    const document = parseCredentialsDocument(text, this.spec.filename)
    this.warnIgnoredKeys(document)
    this.values = document.refs
    this.records = document.records
    this.keychainRefs = document.keychain.refs
    this.keychainRecords = document.keychain.records
    this.text = text
  }

  /** The keychain, only while new secrets are stored there. */
  private activeKeychain(): KeychainBackend | undefined {
    return this.status.active === 'keychain' ? this.keychain : undefined
  }

  /**
   * The reachable keychain, or a refusal naming the operation. Operations
   * that must reach a stored secret (delete, migrate) fail loudly instead of
   * pretending the secret is gone.
   */
  private requireKeychain(operation: 'write' | 'delete'): KeychainBackend {
    if (this.keychain === undefined) throw new KeychainError('keychain', operation, 'unavailable')
    return this.keychain
  }

  /** The keychain secret of an indexed reference, or `undefined` when none is indexed or no keychain is reachable. */
  private async readKeychainRef(ref: CredentialRef): Promise<string | undefined> {
    if (this.keychain === undefined || !this.keychainRefs.has(ref)) return undefined
    return this.keychain.read(refAccount(ref))
  }

  /** The keychain record of an indexed key; the stored JSON is admitted by the same parser as the file's records. */
  private async readKeychainRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    if (this.keychain === undefined || !this.keychainRecords.has(key)) return undefined
    const text = await this.keychain.read(recordAccount(key))
    if (text === undefined) return undefined
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch (error) {
      // The parser's message can quote the stored text, which is a secret.
      throw new KeychainError(this.keychain.name, 'read', 'corrupt-entry', undefined, { cause: error })
    }
    return parseRecord(key, raw, `the ${this.keychain.name} keychain`)
  }

  /**
   * Remove a secret's leftover keychain copy after the entry moved to the
   * file. The move is committed, so a failure here only leaves an orphan item
   * and is reported rather than thrown.
   */
  private async discardKeychainCopy(account: string): Promise<void> {
    try {
      await this.keychain?.delete(account)
    } catch (error) {
      this.ctx.logger.warn('credentials-local: the keychain item %s could not be removed after the entry moved to the file', account)
      this.ctx.logger.warn(error)
    }
  }

  /**
   * Choose the storage for this boot. A host that cannot provide the
   * requested keychain keeps the file, warns, and reports the reason through
   * {@link storageStatus}. A keychain stays open for reading when the document
   * already indexes entries there, whatever the request says.
   */
  private async prepareKeychain(): Promise<void> {
    const requested = this.keychainSpec.storage
    const indexed = this.keychainRefs.size + this.keychainRecords.size
    this.status = { requested, active: 'file' }
    if (requested === 'file' && indexed === 0) return
    const backend = this.openKeychain()
    const reachable = backend !== undefined && await backend.probe()
    if (!reachable) {
      this.status = { requested, active: 'file', fallback: backend === undefined ? 'platform-unsupported' : 'keychain-unavailable' }
      this.ctx.logger.warn(
        'credentials-local: the OS keychain is not available on this host (%s); secrets stay in %s and %d keychain entries cannot be read',
        this.status.fallback,
        this.spec.filename,
        indexed,
      )
      return
    }
    this.keychain = backend
    this.status = { requested, active: requested, backend: backend.name }
  }

  /**
   * Move every secret still stored in the file into the OS keychain. Each
   * entry is written to the keychain first and removed from the file only
   * after that write succeeded, so a failure part-way leaves every entry in
   * exactly one place and a retry continues where it stopped. The file keeps
   * the entry names in its `keychain` index. No change events fire: the
   * values do not change.
   * @returns the names that moved, never their values.
   * @throws KeychainError when no keychain is reachable or a keychain write fails.
   */
  async migrateToKeychain(): Promise<KeychainMigrationResult> {
    if (this.isClosed()) throw new Error('credentials-local is disposed: cannot migrate to the keychain')
    const keychain = this.requireKeychain('write')
    return this.enqueue(async () => {
      await mkdir(dirname(this.spec.filename), { recursive: true, mode: 0o700 })
      return withFileLock(this.spec.filename, async () => {
        await this.reconcileFromDisk()
        const moved: KeychainMigrationResult = { refs: [], records: [] }
        for (const [ref, value] of [...this.values]) {
          await keychain.write(refAccount(ref), value)
          await this.commitText(renderRef(this.text, credentialRef(ref), undefined, true))
          this.values.delete(ref)
          this.keychainRefs.add(ref)
          moved.refs.push(ref)
        }
        for (const [key, record] of [...this.records]) {
          await keychain.write(recordAccount(key), JSON.stringify(record))
          await this.commitText(renderRecord(this.text, parseCredentialKey(key), undefined, record.kind))
          this.records.delete(key)
          this.keychainRecords.set(key, record.kind)
          moved.records.push(key)
        }
        return moved
      }, { waitMs: DOCUMENT_LOCK_WAIT_MS })
    })
  }

  /** Persist one rendered document at `0600` and remember it as the last known text. */
  private async commitText(text: string): Promise<void> {
    await writeFileAtomic(this.spec.filename, text, { mode: 0o600, dirMode: 0o700 })
    this.text = text
  }

  /**
   * One-shot upgrade of the recognized pre-release flat layout, before the
   * watcher exists. The rewrite runs under the document's writer lock and
   * re-reads first — a concurrent boot may have migrated already — and
   * whatever the re-read finds that is not the flat layout is returned
   * untouched for the ordinary parse. Values are carried verbatim; only the
   * enclosing layout changes. Remove with the pre-release stance at the
   * first tagged release.
   * @returns the document text this boot should parse.
   */
  private async migrateFlatDocument(): Promise<string> {
    return withFileLock(this.spec.filename, async () => {
      const current = await readFile(this.spec.filename, 'utf8')
      const migrated = renderFlatLayoutMigration(current)
      /* v8 ignore next 2 -- the losing side of the cross-process migration race:
         another boot rewrote the document between the unlocked recognize and
         this lock. That interleaving cannot be scheduled deterministically
         through a whole boot (migration.spec drives it best-effort); the
         decision itself is the recognizer's covered versioned-document decline. */
      if (migrated === undefined) return current
      // 0600: a document holding secrets is never world-readable.
      await writeFileAtomic(this.spec.filename, migrated, { mode: 0o600, dirMode: 0o700 })
      this.ctx.logger.info(
        'credentials-local: migrated %s to the version %d layout; values are unchanged',
        this.spec.filename,
        DOCUMENT_VERSION,
      )
      return migrated
    }, { waitMs: DOCUMENT_LOCK_WAIT_MS })
  }

  /**
   * Re-read the document after a watcher event. Unchanged content (including
   * this provider's own writes) is a no-op; an unreadable document keeps the
   * last good snapshot and warns — a live hot-reload must never take the
   * process down.
   */
  private async refresh(): Promise<void> {
    if (this.closed) return
    try {
      await this.reconcileFromDisk()
    } catch (error) {
      this.ctx.logger.warn('credentials-local: reload failed at %s; keeping the last good document', this.spec.filename)
      this.ctx.logger.warn(error)
    }
  }

  /**
   * Compare the on-disk text against the cache and publish any difference
   * into the seam. Absence publishes the empty store; an unreadable or
   * invalid document throws, so each caller picks its policy — a reload warns
   * and keeps the last good snapshot, a write fails loud rather than
   * overwriting a document it could not understand.
   */
  private async reconcileFromDisk(): Promise<void> {
    // Re-checked on every reload and before every write: an external editor or
    // a restored backup can loosen the mode after boot.
    await assertOwnerOnly(this.spec.filename)
    let text: string | undefined
    try {
      text = await readFile(this.spec.filename, 'utf8')
    } catch (error) {
      if (!isENOENT(error)) throw error
      text = undefined
    }
    if (text === this.text || this.isClosed()) return
    const next = text === undefined
      ? {
        refs: new Map<string, string>(),
        records: new Map<string, CredentialRecord>(),
        keychain: emptyKeychainIndex(),
        ignoredKeys: [],
      }
      : parseCredentialsDocument(text, this.spec.filename)
    this.warnIgnoredKeys(next)
    const changedRefs = this.changedRefs(this.values, next.refs, this.keychainRefs, next.keychain.refs)
    const changedRecords = this.changedRecords(this.records, next.records, this.keychainRecords, next.keychain.records)
    this.text = text
    this.values = next.refs
    this.records = next.records
    this.keychainRefs = next.keychain.refs
    this.keychainRecords = next.keychain.records
    if (this.activePrincipalScope === null) {
      for (const ref of changedRefs) this.notifyUpdated(ref)
      for (const key of changedRecords) this.notifyRecordUpdated(key)
      return
    }
    const uid = this.activeAccountUid()
    const uidHex = uid === undefined ? undefined : Buffer.from(uid, 'utf8').toString('hex')
    for (const key of changedRecords) {
      if (key.startsWith(PRINCIPAL_REF_PREFIX)) {
        const decoded = decodePrincipalRefKey(key)
        if (decoded !== undefined && decoded.uidHex === uidHex) this.notifyUpdated(decoded.ref)
      } else if (USER_SCOPES.some(entry => key.startsWith(`${entry.vault}/`))) {
        const decoded = decodePrincipalRecordKey(key)
        if (decoded !== undefined && decoded.uidHex === uidHex) this.notifyRecordUpdated(decoded.userKey)
      } else if (!isUserScopedKey(key)) {
        this.notifyRecordUpdated(key)
      } else if (uid !== undefined && this.isLegacyOwnerAccount(uid)) {
        const scopedKey = principalRecordKey(uid, key)
        if (!this.records.has(scopedKey) && !this.keychainRecords.has(scopedKey)) {
          this.notifyRecordUpdated(key)
        }
      }
    }
  }

  /** Report top-level keys that resolve nothing; only key names are printed, never values. */
  private warnIgnoredKeys(document: CredentialsDocument): void {
    if (document.ignoredKeys.length === 0) return
    this.ctx.logger.warn(
      'credentials-local: ignoring unknown top-level keys %s in %s; only `refs` and `records` entries resolve',
      document.ignoredKeys.map(key => JSON.stringify(key)).join(', '),
      this.spec.filename,
    )
  }

  /** Entries whose stored value changed; the parser has already proven every key addressable. */
  private changedRefs(
    prev: Map<string, string>,
    next: Map<string, string>,
    prevSealed: Set<string>,
    nextSealed: Set<string>,
  ): CredentialRef[] {
    const changed: CredentialRef[] = []
    for (const key of new Set([...prev.keys(), ...next.keys(), ...prevSealed, ...nextSealed])) {
      if (prev.get(key) === next.get(key) && prevSealed.has(key) === nextSealed.has(key)) continue
      changed.push(credentialRef(key))
    }
    return changed
  }

  /** Records whose stored value changed; the parser has already proven every key addressable. */
  private changedRecords(
    prev: Map<string, CredentialRecord>,
    next: Map<string, CredentialRecord>,
    prevSealed: Map<string, CredentialRecord['kind']>,
    nextSealed: Map<string, CredentialRecord['kind']>,
  ): CredentialKey[] {
    const changed: CredentialKey[] = []
    for (const key of new Set([...prev.keys(), ...next.keys(), ...prevSealed.keys(), ...nextSealed.keys()])) {
      if (sameJsonValue(prev.get(key), next.get(key)) && prevSealed.get(key) === nextSealed.get(key)) continue
      changed.push(parseCredentialKey(key))
    }
    return changed
  }
}

export default LocalCredentialProvider
