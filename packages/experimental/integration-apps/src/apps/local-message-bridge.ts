/**
 * Structural host bridge connecting `integration-apps` to Orsus's local WeChat database reader (`messageRuntime` /
 * `wechatFeedOnboarding`) and local QQ capture store without module-global state or extra package dependencies.
 * @module @moonweaveai/orsus-experimental-integration-apps/local-message-bridge
 */

import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { Context } from '@moonweaveai/cordis'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import {
  candidateOrsusDataRoots, discoverLiveQqBridgeEndpoints, discoverLocalWindowsQqUins, discoverStockQqInstall,
  findPreparedQqBridge, focusPreparedQqBridgeLogin, isStockQqRunningOnPlatform, launchPreparedQqBridge,
  prepareCrossPlatformQqBridge, queryQqBridgeIpc, quitStockQqGracefully,
} from './qq-silent-bridge.ts'
import { probeActiveLocalOneBot } from './qqbot-v2.ts'
import { WindowsChatPreviews } from './windows-chat-preview.ts'
import { windowsNotificationDbPath } from './windows-notification-reader.ts'

const execFileAsync = promisify(execFile)

/** Relationship of one local WeChat directory entry to the signed-in account. */
export type LocalWechatContactKind = 'friend' | 'group' | 'official' | 'other'

/** One friend, group, or official account read from the local WeChat database. */
export interface LocalWechatContact {
  readonly contactId: string
  readonly conversationId: string
  readonly kind: LocalWechatContactKind
  readonly name: string
  readonly nickname: string | null
  readonly remark: string | null
  readonly alias: string | null
  readonly memberCount: number | null
}

/** One member of a local WeChat group. */
export interface LocalWechatGroupMember {
  readonly contactId: string
  readonly name: string
  readonly memberName: string | null
  readonly nickname: string | null
  readonly remark: string | null
  readonly friend: boolean
  readonly owner: boolean
}

/** Group facts and member page returned by the local WeChat reader. */
export interface LocalWechatGroupPage {
  readonly group: (LocalWechatContact & {
    readonly ownerId: string | null
    readonly ownerName: string | null
    readonly announcement: string | null
  }) | null
  readonly members: readonly LocalWechatGroupMember[]
  readonly nextCursor: string | null
}

/** One stored attachment on a captured local WeChat message. */
export interface LocalWechatAttachment {
  readonly mediaId: string
  readonly kind: string
  readonly name: string | null
  readonly state: string
}

/** One captured local WeChat message with resolved sender display name. */
export interface LocalWechatMessage {
  readonly messageId: string
  readonly conversationId: string
  readonly senderId: string
  readonly senderName: string | null
  readonly fromSelf: boolean
  readonly text: string
  readonly occurredAt: string
  readonly attachments: readonly LocalWechatAttachment[]
}

/** One active local WeChat conversation with its latest message. */
export interface LocalWechatConversation {
  readonly conversationId: string
  readonly name: string | null
  readonly kind: LocalWechatContactKind | null
  readonly memberCount: number | null
  readonly lastMessage: LocalWechatMessage
}

/** Health of one configured local WeChat capture source. */
export interface LocalSourceHealth {
  readonly id: string
  readonly enabled: boolean
  readonly state: string
  readonly observations?: number | null
  readonly lastSuccessMs?: string | null
  readonly error: string | null
  readonly lockedDatabases?: number
}

/** One authorized local WeChat account. */
export interface LocalWechatAccount {
  readonly accountId: string
  readonly sourceId: string
  readonly health: LocalSourceHealth
}

/** Change marker for live WeChat updates. */
export interface LocalWechatChangeMarker {
  readonly messages: string
  readonly contacts: string | null
}

/** One discovered local WeChat account candidate. */
export interface LocalWechatCandidate {
  readonly id: string
  readonly label: string
}

/** Discovery / onboarding status returned by `wechatFeedOnboarding`. */
export type LocalWechatSetupState =
  | { readonly status: 'ready'; readonly candidates: readonly LocalWechatCandidate[]; readonly connected?: string }
  | { readonly status: 'unavailable'; readonly reason: string }

/** Structural view of `ctx.messageRuntime`. */
export interface LocalMessageRuntimeFace {
  wechatAccounts(): Promise<readonly LocalWechatAccount[]>
  wechatContacts(
    account: string,
    request: { readonly kind?: LocalWechatContactKind; readonly search?: string; readonly cursor?: string; readonly limit: number },
  ): Promise<{
    readonly items: readonly LocalWechatContact[]
    readonly nextCursor: string | null
    readonly counts: Readonly<Record<string, number>>
    readonly version: string | null
  }>
  wechatConversations(
    account: string,
    request: { readonly kind?: LocalWechatContactKind; readonly search?: string; readonly cursor?: string; readonly limit: number },
  ): Promise<{ readonly items: readonly LocalWechatConversation[]; readonly nextCursor: string | null }>
  wechatGroup(
    account: string,
    conversationId: string,
    request: { readonly cursor?: string; readonly limit: number },
  ): Promise<LocalWechatGroupPage>
  wechatMessages(
    account: string,
    conversationId: string,
    request: { readonly cursor?: string; readonly limit: number },
  ): Promise<{ readonly items: readonly LocalWechatMessage[]; readonly nextCursor: string | null }>
  wechatChangeMarker(account: string): Promise<LocalWechatChangeMarker>
  call(request: {
    readonly method: string
    readonly role: 'query'
    readonly params: Readonly<Record<string, unknown>>
  }): Promise<unknown>
  health(): Promise<{
    readonly runtime: string
    readonly sources: readonly LocalSourceHealth[]
    readonly qq?: { readonly state: string; readonly online: boolean }
  }>
}

/** Structural view of `ctx.wechatFeedOnboarding`. */
export interface LocalWechatOnboardingFace {
  discover(signal: AbortSignal): Promise<LocalWechatSetupState>
  connect(candidate: string, signal: AbortSignal): Promise<LocalWechatSetupState>
}

/** Live incremental capture readiness of local WeChat 4.2 WCDB4 sync. */
export type WechatLiveSyncState = 'active' | 'fda-needed' | 'keychain-needed' | 'no-local-account' | 'reader-missing'

/** Live real-time bridge readiness of local silent QQ sync. */
export type QqLiveSyncState =
  | 'active-onebot'
  | 'active-bridge'
  | 'bridge-waiting-login'
  | 'stock-qq-conflict'
  | 'bridge-ready-to-start'
  | 'onebot-needed'
  | 'history-only'

/** Guided action accepted by {@link AutoLocalMessageBridge.runWechatLiveAction}. */
export type WechatLiveAction = 'open-fda' | 'reveal-host-app' | 'resync'

/** Guided action accepted by {@link AutoLocalMessageBridge.runQqLiveAction}. */
export type QqLiveAction = 'switch-qq-bridge' | 'start-qq-bridge' | 'focus-qq-login' | 'resync'

/** Responsible macOS enclosing application bundle that owns macOS TCC permissions for this process. */
export interface ResponsibleHostApp {
  readonly name: string
  readonly appPath?: string | undefined
}

/** Diagnostic snapshot for local WeChat 4.x live incremental synchronization across Windows, macOS, and Linux. */
export interface WechatLiveSyncDiagnosis {
  readonly liveSync: WechatLiveSyncState
  readonly platform?: NodeJS.Platform | undefined
  readonly hostAppName: string
  readonly hostAppPath?: string | undefined
  readonly latestMessageAt?: string | undefined
}

/** Diagnostic snapshot for local silent NTQQ bridge synchronization across Windows, macOS, and Linux. */
export interface QqLiveSyncDiagnosis {
  readonly liveSync: QqLiveSyncState
  readonly platform?: NodeJS.Platform | undefined
  readonly stockQqRunning: boolean
  readonly bridgeAppPath?: string | undefined
  readonly latestMessageAt?: string | undefined
}

/** Snapshot of local WeChat and QQ accounts discovered by {@link AutoLocalMessageBridge}. */
export interface DiscoveredLocalAccounts {
  readonly wechatAccounts: readonly string[]
  readonly qqAccounts: readonly string[]
  readonly wechatLiveSync?: WechatLiveSyncState | undefined
  readonly wechatHostApp?: string | undefined
  readonly qqLiveSync?: QqLiveSyncState | undefined
}

/** Effect-scoped bridge to local authorized WeChat WCDB4 and silent NTQQ stores & bridges. */
export interface AutoLocalMessageBridge {
  /** On-demand desktop previews, only for a Windows host with a local user profile. */
  readonly windowsPreviews?: WindowsChatPreviews
  /** Synchronous snapshot of verified local WeChat and QQ accounts discovered so far. */
  discovered(): DiscoveredLocalAccounts
  /** Discover authorized local native store and verify readable accounts non-interactively. */
  warmup(): Promise<void>
  /** Runtime face backed by the verified local native sidecar and live bridge sockets, or undefined when disposed. */
  runtime(): LocalMessageRuntimeFace | undefined
  /** Onboarding face exposing verified local WeChat candidates when Electron Desktop assets are absent. */
  onboarding(): LocalWechatOnboardingFace | undefined
  /** Inspect WeChat 4.2 live WCDB4 sync status and activate `capture_apply` automatically when readable. */
  diagnoseWechatLive(account?: string): Promise<WechatLiveSyncDiagnosis>
  /** Run one explicit WeChat live-sync guidance action (open Full Disk Access, reveal host app, or resync). */
  runWechatLiveAction(action: WechatLiveAction, account?: string): Promise<WechatLiveSyncDiagnosis>
  /** Inspect live silent NTQQ bridge availability, stock QQ conflicts, and latest synced timestamp. */
  diagnoseQqLive(account?: string): Promise<QqLiveSyncDiagnosis>
  /** Run one QQ silent bridge action (auto-switch from stock QQ, auto-start, focus login, or resync). */
  runQqLiveAction(action: QqLiveAction, account?: string): Promise<QqLiveSyncDiagnosis>
  /** Terminate any spawned sidecar, stop watchers, and release pending requests. */
  dispose(): void
}

/** Host services captured by `integration-apps` when mounted in Cordis. */
export interface LocalMessageHost {
  /** A separate permission on the connection admits use of Windows conversation previews. */
  readonly windowsPreviews?: WindowsChatPreviews
  readonly runtime?: LocalMessageRuntimeFace
  readonly onboarding?: LocalWechatOnboardingFace
  readonly discovered?: () => DiscoveredLocalAccounts
  readonly diagnoseWechatLive?: (account?: string) => Promise<WechatLiveSyncDiagnosis>
  readonly runWechatLiveAction?: (action: WechatLiveAction, account?: string) => Promise<WechatLiveSyncDiagnosis>
  readonly diagnoseQqLive?: (account?: string) => Promise<QqLiveSyncDiagnosis>
  readonly runQqLiveAction?: (action: QqLiveAction, account?: string) => Promise<QqLiveSyncDiagnosis>
}

/** Lazy resolver returning the Host's current local message services. */
export type LocalMessageHostResolver = () => LocalMessageHost

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function asRuntime(value: unknown): LocalMessageRuntimeFace | undefined {
  const rec = asRecord(value)
  if (
    rec !== undefined
    && typeof rec['wechatAccounts'] === 'function'
    && typeof rec['wechatContacts'] === 'function'
    && typeof rec['wechatConversations'] === 'function'
    && typeof rec['wechatGroup'] === 'function'
    && typeof rec['wechatMessages'] === 'function'
    && typeof rec['wechatChangeMarker'] === 'function'
    && typeof rec['call'] === 'function'
    && typeof rec['health'] === 'function'
  ) {
    return value as LocalMessageRuntimeFace
  }
  return undefined
}

function asOnboarding(value: unknown): LocalWechatOnboardingFace | undefined {
  const rec = asRecord(value)
  if (rec !== undefined && typeof rec['discover'] === 'function' && typeof rec['connect'] === 'function') {
    return value as LocalWechatOnboardingFace
  }
  return undefined
}

const MAX_NATIVE_FRAME_BYTES = 1_048_576
const SHA256_HEX = /^[a-f0-9]{64}$/u
const VALID_ACCOUNT_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{2,127}$/u
const NUMERIC_QQ_ACCOUNT = /^[1-9][0-9]{4,15}$/u

function encodeNativeFrame(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  if (body.length > MAX_NATIVE_FRAME_BYTES) throw new Error('native_frame_too_large')
  const header = Buffer.alloc(4)
  header.writeUInt32BE(body.length)
  return Buffer.concat([header, body])
}

class NativeFrameDecoder {
  private readonly chunks: Buffer[] = []
  private total = 0

  push(chunk: Buffer): unknown[] {
    this.chunks.push(chunk)
    this.total += chunk.length
    const out: unknown[] = []
    for (;;) {
      if (this.total < 4) return out
      const merged = Buffer.concat(this.chunks)
      const len = merged.readUInt32BE(0)
      if (len > MAX_NATIVE_FRAME_BYTES) throw new Error('native_frame_too_large')
      if (merged.length < 4 + len) {
        this.chunks.splice(0, this.chunks.length, merged)
        this.total = merged.length
        return out
      }
      const body = merged.subarray(4, 4 + len)
      const rest = merged.subarray(4 + len)
      this.chunks.splice(0, this.chunks.length, rest)
      this.total = rest.length
      const decoded: unknown = JSON.parse(body.toString('utf8'))
      out.push(decoded)
    }
  }
}

function cleanSidecarEnv(ownerHome?: string, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  const allowed = [
    'PATH', 'HOME', 'TMPDIR', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT',
    'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP',
    'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME',
  ]
  for (const key of allowed) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  if (ownerHome !== undefined && ownerHome !== '') {
    env['HOME'] = ownerHome
    if (platform === 'win32') env['USERPROFILE'] = ownerHome
  }
  return env
}

function candidateOsHomes(explicitOsHome: string | undefined): readonly string[] {
  if (explicitOsHome !== undefined) return [explicitOsHome]
  const out: string[] = []
  const push = (dir: string): void => {
    if (dir !== '' && !out.includes(dir)) out.push(dir)
  }
  push(homedir())
  try {
    push(userInfo().homedir)
  } catch (_err: unknown) {
    // Password database unavailable in restricted container; fall back to homedir().
  }
  return out
}

function checkStoreCredentials(
  executable: string,
  storeHome: string,
  ownerHome: string,
  platform: NodeJS.Platform,
  spawnImpl: typeof spawn,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(ok)
    }
    const child = spawnImpl(executable, ['--check-credentials', '--home', storeHome], {
      cwd: dirname(executable),
      env: cleanSidecarEnv(ownerHome, platform),
      stdio: ['ignore', 'ignore', 'ignore'],
      ...(platform === 'win32' ? { windowsHide: true } : {}),
    })
    const timer = setTimeout(() => {
      child.kill()
      finish(false)
    }, 4000)
    timer.unref()
    child.on('error', () => { finish(false) })
    child.on('exit', (code) => { finish(code === 0) })
  })
}

async function readCordisAccountIds(filePath: string, into: Set<string>): Promise<void> {
  try {
    const info = await lstat(filePath)
    if (!info.isFile() || info.size > 524_288) return
    const text = await readFile(filePath, 'utf8')
    const jsonMatches = text.matchAll(/"accountIds"\s*:\s*\[([^\]]*)\]/gu)
    for (const match of jsonMatches) {
      const inner = match[1] ?? ''
      for (const token of inner.matchAll(/"([^"]+)"/gu)) {
        const candidate = token[1]?.trim() ?? ''
        if (VALID_ACCOUNT_ID.test(candidate) && candidate !== 'all_users') into.add(candidate)
      }
    }
  } catch (_err: unknown) {
    // Missing or unreadable patch file; ignore and continue.
  }
}

async function readBridgeJsonAccount(filePath: string, into: Set<string>): Promise<void> {
  try {
    const info = await lstat(filePath)
    if (!info.isFile() || info.size > 16_384) return
    const raw: unknown = JSON.parse(await readFile(filePath, 'utf8'))
    const parsed = asRecord(raw)
    const acct = typeof parsed?.['account'] === 'string' ? parsed['account'].trim() : ''
    if (NUMERIC_QQ_ACCOUNT.test(acct)) into.add(acct)
  } catch (_err: unknown) {
    // Missing or unreadable bridge config; ignore.
  }
}

async function scanWechatAccountsDir(dirPath: string, into: Set<string>): Promise<void> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      const name = entry.name
      if (name === 'all_users' || !VALID_ACCOUNT_ID.test(name)) continue
      try {
        const msgDir = await lstat(join(dirPath, name, 'db_storage', 'message'))
        if (msgDir.isDirectory() && !msgDir.isSymbolicLink()) into.add(name)
      } catch (_err: unknown) {
        // Not a complete WeChat db_storage directory.
      }
    }
  } catch (_err: unknown) {
    // Directory missing or blocked by OS permissions.
  }
}

interface VerifiedNativeStore {
  readonly executable: string
  readonly storeHome: string
  readonly ownerHome: string
  readonly candidateAccounts: readonly string[]
}

function packagedMessagesRuntimeDir(): string | undefined {
  const resourcesPath = (process as NodeJS.Process & { readonly resourcesPath?: string }).resourcesPath
  return typeof resourcesPath === 'string' && resourcesPath !== '' ? join(resourcesPath, 'runtime', 'messages') : undefined
}

function devMessagesReleaseDir(): string | undefined {
  try {
    return fileURLToPath(new URL('../../../messages/service-rs/target/release', import.meta.url))
  } catch (_err: unknown) {
    return undefined
  }
}

async function readWindowsWechatCustomFilesDir(
  home: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string | undefined> {
  const appData = env['APPDATA']?.trim() || join(home, 'AppData', 'Roaming')
  const iniCandidates = [
    join(appData, 'Tencent', 'WeChat', 'All Users', 'config', '3ebffe94.ini'),
    join(home, 'Documents', 'WeChat Files', 'All Users', 'config', '3ebffe94.ini'),
  ]
  for (const iniPath of iniCandidates) {
    try {
      const raw = (await readFile(iniPath, 'utf8')).trim()
      if (raw === '' || raw === 'MyDocument:') continue
      if (raw.length <= 260 && /^[A-Za-z]:[/\\]/u.test(raw)) return raw
    } catch (_err: unknown) {
      // Custom Windows WeChat path file absent.
    }
  }
  return undefined
}

async function candidateWechatStorageRoots(
  osHomes: readonly string[],
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
): Promise<readonly string[]> {
  const roots: string[] = []
  const push = (dir: string | undefined): void => {
    if (dir !== undefined && dir !== '' && !roots.includes(dir)) roots.push(dir)
  }
  for (const home of osHomes) {
    if (platform === 'darwin') {
      push(join(home, 'Library', 'Containers', 'com.tencent.xinWeChat', 'Data', 'Documents', 'xwechat_files'))
      push(join(home, 'Documents', 'xwechat_files'))
    } else if (platform === 'win32') {
      const custom = await readWindowsWechatCustomFilesDir(home, env)
      if (custom !== undefined) {
        push(join(custom, 'xwechat_files'))
        push(custom)
      }
      const userProfile = env['USERPROFILE']?.trim() || home
      const appData = env['APPDATA']?.trim() || join(home, 'AppData', 'Roaming')
      push(join(userProfile, 'Documents', 'xwechat_files'))
      push(join(home, 'Documents', 'xwechat_files'))
      push(join(appData, 'Tencent', 'xwechat', 'xwechat_files'))
      push(join(userProfile, 'Documents', 'WeChat Files'))
      push(join(home, 'Documents', 'WeChat Files'))
    } else {
      push(join(home, 'Documents', 'xwechat_files'))
      push(join(home, 'xwechat_files'))
      push(join(home, '.xwechat', 'xwechat_files'))
      push(join(home, '.local', 'share', 'wechat', 'xwechat_files'))
      push(join(home, '.local', 'share', 'WeChat', 'xwechat_files'))
    }
  }
  return roots
}

async function discoverAuthorizedNativeStore(
  osHomes: readonly string[],
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  spawnImpl: typeof spawn,
): Promise<VerifiedNativeStore | undefined> {
  const exeName = platform === 'win32' ? 'message-service.exe' : 'message-service'
  const packagedDir = packagedMessagesRuntimeDir()
  for (const osHome of osHomes) {
    const appRoots = candidateOrsusDataRoots(osHome, platform, env)
    for (const appRoot of appRoots) {
      const verifiedBins: string[] = []
      const nativeDir = join(appRoot, 'message-native')
      try {
        const nativeEntries = (await readdir(nativeDir)).filter(name => SHA256_HEX.test(name)).sort()
        for (const digest of nativeEntries) {
          const binPath = join(nativeDir, digest, exeName)
          try {
            const info = await lstat(binPath)
            const executableOk = platform === 'win32' || (info.mode & 0o111) !== 0
            if (!info.isFile() || info.isSymbolicLink() || !executableOk) continue
            const actual = createHash('sha256').update(await readFile(binPath)).digest('hex')
            if (actual === digest) verifiedBins.push(binPath)
          } catch (_err: unknown) {
            // Skip unverified or unreadable binary.
          }
        }
      } catch (_err: unknown) {
        // No extracted message-native binaries in this root; check packaged desktop runtime below.
      }
      for (const fallbackDir of [packagedDir, devMessagesReleaseDir()]) {
        if (fallbackDir === undefined) continue
        const fallbackBin = join(fallbackDir, exeName)
        try {
          const info = await lstat(fallbackBin)
          const executableOk = platform === 'win32' || (info.mode & 0o111) !== 0
          if (info.isFile() && !info.isSymbolicLink() && executableOk && !verifiedBins.includes(fallbackBin)) {
            verifiedBins.push(fallbackBin)
          }
        } catch (_err: unknown) {
          // Bundled or dev binary not present in this checkout.
        }
      }
      if (verifiedBins.length === 0) continue

      const storeDirs: string[] = []
      const pushStoreDir = async (candidateDir: string): Promise<void> => {
        if (storeDirs.includes(candidateDir)) return
        try {
          const db = await lstat(join(candidateDir, 'messages.sqlcipher'))
          if (db.isFile() && !db.isSymbolicLink()) storeDirs.push(candidateDir)
        } catch (_err: unknown) {
          // Store directory not present.
        }
      }
      const orsusHome = env['ORSUS_HOME']?.trim() || process.env['ORSUS_HOME']?.trim()
      if (orsusHome !== undefined && orsusHome !== '') {
        await pushStoreDir(join(orsusHome, 'messages'))
      }
      for (const name of ['messages', 'message-media-current']) {
        await pushStoreDir(join(appRoot, name))
      }
      if (storeDirs.length === 0) continue

      let matched: { readonly executable: string; readonly storeHome: string } | undefined
      for (const executable of verifiedBins) {
        for (const storeHome of storeDirs) {
          if (await checkStoreCredentials(executable, storeHome, osHome, platform, spawnImpl)) {
            matched = { executable, storeHome }
            break
          }
        }
        if (matched !== undefined) break
      }
      if (matched === undefined) continue

      const accountSet = new Set<string>()
      await readCordisAccountIds(join(appRoot, 'cordis.patch.yml'), accountSet)
      try {
        const rootEntries = await readdir(appRoot)
        for (const name of rootEntries.filter(n => n.startsWith('message-recovery-rollback-')).sort().reverse()) {
          await readCordisAccountIds(join(appRoot, name, 'cordis.patch.yml'), accountSet)
        }
      } catch (_err: unknown) {
        // Ignore rollback scan failure.
      }
      if (platform === 'darwin') {
        await readBridgeJsonAccount(join(osHome, 'Applications', 'Orsus-QQ.app', 'Contents', 'Resources', 'app', 'orsus-bridge.json'), accountSet)
        await readBridgeJsonAccount(join(osHome, 'Applications', 'Cantilune-QQ.app', 'Contents', 'Resources', 'app', 'cantilune-bridge.json'), accountSet)
      } else {
        await readBridgeJsonAccount(join(appRoot, 'Orsus-QQ', 'resources', 'app', 'orsus-bridge.json'), accountSet)
        if (platform === 'win32') {
          for (const uin of await discoverLocalWindowsQqUins([osHome], env)) accountSet.add(uin)
        }
      }
      for (const wxRoot of await candidateWechatStorageRoots([osHome], platform, env)) {
        await scanWechatAccountsDir(wxRoot, accountSet)
      }
      if (accountSet.size === 0) continue
      return {
        executable: matched.executable,
        storeHome: matched.storeHome,
        ownerHome: osHome,
        candidateAccounts: [...accountSet],
      }
    }
  }
  return undefined
}

function classifyWechatKind(conversationId: string): LocalWechatContactKind {
  if (conversationId.endsWith('@chatroom') || conversationId.includes('@im.chatroom')) return 'group'
  if (conversationId.startsWith('gh_')) return 'official'
  return 'friend'
}

function mapRawAttachment(raw: unknown): LocalWechatAttachment | undefined {
  const rec = asRecord(raw)
  if (rec === undefined) return undefined
  const mediaId = typeof rec['mediaId'] === 'string' && rec['mediaId'] !== '' ? rec['mediaId'] : ''
  const kind = typeof rec['kind'] === 'string' && rec['kind'] !== '' ? rec['kind'] : 'file'
  const name = typeof rec['name'] === 'string' ? rec['name'] : null
  const state = typeof rec['state'] === 'string' && rec['state'] !== '' ? rec['state'] : 'available'
  return mediaId === '' ? undefined : { mediaId, kind, name, state }
}

/**
 * Normalize an explicit source timestamp. Missing metadata must never appear to be a new message.
 * @param raw - ISO timestamp, Unix seconds or Unix milliseconds supplied by the reader.
 * @returns UTC instant or an empty string when no reliable instant was supplied.
 */
export function chatTimestamp(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim() : raw
  const numeric = typeof value === 'number' || (typeof value === 'string' && /^\d+(?:\.\d+)?$/u.test(value))
  const ms = numeric ? Number(value) * (Number(value) < 10_000_000_000 ? 1000 : 1)
    : typeof value === 'string' && /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/u.test(value) ? Date.parse(value) : Number.NaN
  return ms > 0 && ms <= 8_640_000_000_000_000 ? new Date(ms).toISOString() : ''
}

function mapRawWechatMessage(raw: unknown, account: string, fallbackConvId: string): LocalWechatMessage | undefined {
  const rec = asRecord(raw)
  if (rec === undefined) return undefined
  const messageId = typeof rec['messageId'] === 'string' && rec['messageId'] !== ''
    ? rec['messageId']
    : typeof rec['id'] === 'string' ? rec['id'] : ''
  if (messageId === '') return undefined
  const conversationId = typeof rec['conversationId'] === 'string' && rec['conversationId'] !== ''
    ? rec['conversationId']
    : fallbackConvId
  const senderId = typeof rec['senderId'] === 'string' ? rec['senderId'] : ''
  const senderName = typeof rec['senderName'] === 'string' && rec['senderName'].trim() !== '' ? rec['senderName'].trim() : null
  const text = typeof rec['content'] === 'string'
    ? rec['content']
    : typeof rec['text'] === 'string' ? rec['text'] : ''
  const occurredAt = chatTimestamp(rec['occurredAt'])
  const rawAtts = Array.isArray(rec['attachments']) ? rec['attachments'] : []
  const attachments = rawAtts.map(mapRawAttachment).filter((item): item is LocalWechatAttachment => item !== undefined)
  const fromSelf = rec['fromSelf'] === true || (senderId !== '' && senderId === account)
  return { messageId, conversationId, senderId, senderName, fromSelf, text, occurredAt, attachments }
}

const SNAPSHOT_FRESH_MS = 30_000
const FDA_WATCH_INTERVAL_MS = 4000
const MACOS_FDA_SETTINGS_URI = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'

type ExecRunner = (file: string, args: readonly string[]) => Promise<{ readonly stdout: string }>

const defaultExecRunner: ExecRunner = async (file, args) => {
  const res = await execFileAsync(file, [...args], { encoding: 'utf8', timeout: 15_000, windowsHide: true })
  return { stdout: res.stdout }
}

/**
 * Detect the outermost macOS `.app` bundle owning this Node process so Full Disk Access prompts can name and reveal
 * the exact application to enable in System Settings.
 * @param platform - operating system platform; non-macOS returns `{ name: 'Orsus' }`.
 * @param runExec - optional command runner override for tests.
 * @returns detected bundle name and absolute `.app` path when found.
 */
export async function detectResponsibleMacHostApp(
  platform: NodeJS.Platform = process.platform,
  runExec: ExecRunner = defaultExecRunner,
): Promise<ResponsibleHostApp> {
  if (platform !== 'darwin') return { name: 'Orsus' }
  let pid = process.pid
  let outermost: ResponsibleHostApp | undefined
  const seen = new Set<number>()
  for (let hop = 0; hop < 12 && pid > 1 && !seen.has(pid); hop += 1) {
    seen.add(pid)
    let line = ''
    try {
      const out = await runExec('/bin/ps', ['-o', 'ppid=,comm=', '-p', String(pid)])
      line = out.stdout.trim()
    } catch (_err: unknown) {
      break
    }
    const parsed = /^(\d+)\s+(.+)$/u.exec(line)
    if (parsed === null || parsed[1] === undefined || parsed[2] === undefined) break
    const comm = parsed[2].trim()
    const appMatch = /^(.+?\.app)(?:\/|$)/u.exec(comm)
    if (appMatch?.[1] !== undefined) {
      const appPath = appMatch[1]
      const display = basename(appPath, '.app')
      if (display !== '' && !display.endsWith('Helper')) {
        outermost = { name: display, appPath }
      }
    }
    pid = Number(parsed[1])
  }
  if (outermost !== undefined) return outermost
  const bundleId = process.env['__CFBundleIdentifier']?.trim() ?? ''
  if (/^[A-Za-z0-9.-]+$/u.test(bundleId)) {
    try {
      const out = await runExec('/usr/bin/osascript', ['-e', `POSIX path of (path to application id "${bundleId}")`])
      const resolved = out.stdout.trim().replace(/\/+$/u, '')
      if (resolved.startsWith('/') && resolved.endsWith('.app')) {
        return { name: basename(resolved, '.app'), appPath: resolved }
      }
    } catch (_err: unknown) {
      // Bundle id may not map to an installed LaunchServices application.
    }
  }
  if (process.execPath.startsWith('/')) {
    const execAppMatch = /^(.+?\.app)(?:\/|$)/u.exec(process.execPath)
    if (execAppMatch?.[1] !== undefined) {
      return { name: basename(execAppMatch[1], '.app'), appPath: execAppMatch[1] }
    }
    return { name: basename(process.execPath), appPath: process.execPath }
  }
  return { name: 'Orsus' }
}

interface VerifiedWechatReader {
  readonly executable: string
  readonly sha256: string
}

async function discoverVerifiedWechatReader(
  appSupportRoot: string,
  platform: NodeJS.Platform,
): Promise<VerifiedWechatReader | undefined> {
  const nativeRoot = join(appSupportRoot, 'message-native')
  const candidateNames = platform === 'win32'
    ? ['wechat-reader.exe', 'wechat-scan.exe']
    : ['wechat-reader', 'wechat-scan']
  const libNames = platform === 'win32'
    ? ['orsus_message_store.dll', 'cantilune_message_store.dll']
    : platform === 'linux'
      ? ['liborsus_message_store.so', 'libcantilune_message_store.so']
      : ['liborsus_message_store.dylib', 'libcantilune_message_store.dylib']
  const uid = platform === 'win32' ? undefined : process.getuid?.()
  let dirs: string[] = []
  try {
    dirs = await readdir(nativeRoot)
  } catch (_err: unknown) {
    // Fall through to packaged desktop runtime check below.
  }
  for (const dirName of dirs.sort().reverse()) {
    if (!SHA256_HEX.test(dirName)) continue
    const dirPath = join(nativeRoot, dirName)
    for (const candidateName of candidateNames) {
      const exePath = join(dirPath, candidateName)
      let st
      try {
        st = await lstat(exePath)
      } catch (_err: unknown) {
        continue
      }
      if (!st.isFile() || st.isSymbolicLink()) continue
      if (platform !== 'win32' && ((st.mode & 0o111) === 0 || (st.mode & 0o022) !== 0)) continue
      if (uid !== undefined && st.uid !== uid) continue
      let bytes: Buffer
      try {
        bytes = await readFile(exePath)
      } catch (_err: unknown) {
        continue
      }
      const exeSha = createHash('sha256').update(bytes).digest('hex')
      if (candidateName.startsWith('wechat-scan')) {
        if (exeSha === dirName) return { executable: exePath, sha256: exeSha }
        continue
      }
      for (const libName of libNames) {
        const libPath = join(dirPath, libName)
        let libBytes: Buffer
        try {
          libBytes = await readFile(libPath)
        } catch (_err: unknown) {
          continue
        }
        if (createHash('sha256').update(libBytes).digest('hex') === dirName) {
          return { executable: exePath, sha256: exeSha }
        }
      }
    }
  }
  for (const fallbackDir of [packagedMessagesRuntimeDir(), devMessagesReleaseDir()]) {
    if (fallbackDir === undefined) continue
    for (const candidateName of candidateNames) {
      const exePath = join(fallbackDir, candidateName)
      try {
        const st = await lstat(exePath)
        if (!st.isFile() || st.isSymbolicLink()) continue
        if (platform !== 'win32' && (st.mode & 0o111) === 0) continue
        const exeSha = createHash('sha256').update(await readFile(exePath)).digest('hex')
        return { executable: exePath, sha256: exeSha }
      } catch (_err: unknown) {
        // Candidate not bundled.
      }
    }
  }
  return undefined
}

type WechatDbProbe =
  | { readonly status: 'readable'; readonly account: string; readonly root: string }
  | { readonly status: 'fda-needed' }
  | { readonly status: 'missing' }

function fsErrorCode(err: unknown): string | undefined {
  return err instanceof Error && 'code' in err && typeof err.code === 'string' ? err.code : undefined
}

async function probeWechatDbStorageRoot(
  osHomes: readonly string[],
  preferredAccount: string | undefined,
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
): Promise<WechatDbProbe> {
  let denied = false
  const roots = await candidateWechatStorageRoots(osHomes, platform, env)
  for (const base of roots) {
    let entries: string[]
    try {
      entries = await readdir(base)
    } catch (err: unknown) {
      const code = fsErrorCode(err)
      if (code === 'EPERM' || code === 'EACCES') denied = true
      continue
    }
    const candidates = preferredAccount !== undefined && entries.includes(preferredAccount)
      ? [preferredAccount, ...entries.filter(item => item !== preferredAccount)]
      : entries
    for (const account of candidates) {
      if (account === 'all_users' || !VALID_ACCOUNT_ID.test(account)) continue
      const dbStorage = join(base, account, 'db_storage')
      const msgDir = join(dbStorage, 'message')
      try {
        const st = await lstat(msgDir)
        if (st.isDirectory() && !st.isSymbolicLink()) {
          await readdir(msgDir)
          return { status: 'readable', account, root: dbStorage }
        }
      } catch (err: unknown) {
        const code = fsErrorCode(err)
        if (code === 'EPERM' || code === 'EACCES') denied = true
      }
    }
  }
  return denied ? { status: 'fda-needed' } : { status: 'missing' }
}

/**
 * Send one JSON-line request to a verified private local NTQQ bridge IPC endpoint (`bridge.sock` on macOS/Linux,
 * or Windows Named Pipe `\\.\pipe\orsus-qq-bridge-...` on Windows).
 */
export const queryQqBridgeSocket = queryQqBridgeIpc

function decodeQqArkCard(rawData: string): string {
  const trimmed = rawData.trim()
  if (!trimmed.startsWith('{')) return '[卡片]'
  try {
    const parsed = asRecord(JSON.parse(trimmed))
    if (parsed === undefined) return '[卡片]'
    const app = typeof parsed['app'] === 'string' ? parsed['app'] : ''
    const prompt = typeof parsed['prompt'] === 'string' ? parsed['prompt'].trim() : ''
    const meta = asRecord(parsed['meta'])
    const detail = asRecord(meta?.['detail_1'])
    const news = asRecord(meta?.['news'])
    const music = asRecord(meta?.['music'])
    const loc = asRecord(meta?.['Location.Search']) ?? asRecord(meta?.['location'])
    const contact = asRecord(meta?.['contact'])
    if (app.includes('miniapp') || detail !== undefined) {
      const title = typeof detail?.['title'] === 'string' ? detail['title'].trim() : ''
      const desc = typeof detail?.['desc'] === 'string' ? detail['desc'].trim() : ''
      const url = typeof detail?.['qqdocurl'] === 'string' ? detail['qqdocurl'].trim() : ''
      const head = [title, desc].filter(Boolean).join(': ') || prompt
      return `[小程序] ${head}${url !== '' ? `\n${url}` : ''}`.trim()
    }
    if (app.includes('map') || loc !== undefined) {
      const name = typeof loc?.['name'] === 'string' ? loc['name'].trim() : ''
      const addr = typeof loc?.['address'] === 'string' ? loc['address'].trim() : ''
      return `[位置] ${[name, addr].filter(Boolean).join(' ') || prompt}`.trim()
    }
    if (music !== undefined) {
      const title = typeof music['title'] === 'string' ? music['title'].trim() : ''
      const desc = typeof music['desc'] === 'string' ? music['desc'].trim() : ''
      const url = typeof music['jumpUrl'] === 'string' ? music['jumpUrl'].trim() : ''
      return `[音乐] ${[title, desc].filter(Boolean).join(' - ') || prompt}${url !== '' ? `\n${url}` : ''}`.trim()
    }
    if (contact !== undefined) {
      const nick = typeof contact['nickname'] === 'string' ? contact['nickname'].trim() : ''
      return `[名片] ${nick || prompt}`.trim()
    }
    if (news !== undefined) {
      const title = typeof news['title'] === 'string' ? news['title'].trim() : ''
      const desc = typeof news['desc'] === 'string' ? news['desc'].trim() : ''
      const url = typeof news['jumpUrl'] === 'string' ? news['jumpUrl'].trim() : ''
      return `[链接] ${[title, desc].filter(Boolean).join(' - ') || prompt}${url !== '' ? `\n${url}` : ''}`.trim()
    }
    return prompt !== '' ? `[卡片] ${prompt}` : '[卡片]'
  } catch (_err: unknown) {
    return '[卡片]'
  }
}

function decodeQqBridgeElementText(elementsRaw: unknown): {
  readonly content: string
  readonly attachments: readonly Record<string, unknown>[]
} {
  const elements = Array.isArray(elementsRaw) ? elementsRaw : []
  const parts: string[] = []
  const attachments: Record<string, unknown>[] = []
  for (const item of elements) {
    const el = asRecord(item)
    if (el === undefined) continue
    const etype = Number(el['elementType'])
    if (etype === 1) {
      const te = asRecord(el['textElement'])
      if (te !== undefined) {
        if (te['atType'] === 1) parts.push('@all')
        else if (te['atType'] === 2 || te['atType'] === 4) {
          const target = typeof te['atNtName'] === 'string' && te['atNtName'] !== ''
            ? te['atNtName']
            : typeof te['atNtUid'] === 'string' && te['atNtUid'] !== ''
              ? te['atNtUid']
              : typeof te['atUid'] === 'string' ? te['atUid'] : ''
          if (target !== '') parts.push(`@${target}`)
        } else if (typeof te['content'] === 'string' && te['content'] !== '') {
          parts.push(te['content'])
        }
      }
    } else if (etype === 6) {
      const fe = asRecord(el['faceElement'])
      const label = typeof fe?.['faceText'] === 'string' && fe['faceText'] !== ''
        ? fe['faceText']
        : typeof fe?.['faceIndex'] === 'number' ? String(fe['faceIndex']) : ''
      parts.push(label !== '' ? `[表情:${label}]` : '[表情]')
    } else if (etype === 7) {
      const re = asRecord(el['replyElement'])
      const elems = Array.isArray(re?.['sourceMsgTextElems'])
        ? re['sourceMsgTextElems'].filter((v): v is string => typeof v === 'string' && v.trim() !== '').join('')
        : ''
      const quoted = (typeof re?.['sourceMsgText'] === 'string' && re['sourceMsgText'].trim() !== '' ? re['sourceMsgText'].trim() : elems)
      const seq = typeof re?.['replayMsgSeq'] === 'string' || typeof re?.['replayMsgSeq'] === 'number' ? String(re['replayMsgSeq']) : ''
      parts.push(quoted !== '' ? `[引用: ${quoted}]` : seq !== '' ? `[引用 #${seq}]` : '[引用消息]')
    } else if (etype === 8) {
      const ge = asRecord(el['grayTipElement'])
      const revoke = asRecord(ge?.['revokeElement'])
      const jsonTip = asRecord(ge?.['jsonGrayTipElement'])
      const xmlTip = asRecord(ge?.['xmlElement'])
      const tipText = (typeof jsonTip?.['recentAbstract'] === 'string' && jsonTip['recentAbstract'].trim() !== '' ? jsonTip['recentAbstract'].trim() : '')
        || (typeof xmlTip?.['content'] === 'string' ? xmlTip['content'].replace(/<[^>]+>/gu, '').trim() : '')
        || (revoke !== undefined ? '撤回了一条消息' : '')
      parts.push(tipText !== '' ? `[系统消息] ${tipText}` : '[系统消息]')
    } else if (etype === 10) {
      const ark = asRecord(el['arkElement'])
      const raw = typeof ark?.['bytesData'] === 'string' ? ark['bytesData'] : ''
      parts.push(decodeQqArkCard(raw))
    } else if (etype === 11) {
      const mf = asRecord(el['marketFaceElement'])
      const name = typeof mf?.['faceName'] === 'string' && mf['faceName'].trim() !== '' ? mf['faceName'].trim() : ''
      parts.push(name !== '' ? `[商城表情: ${name}]` : '[商城表情]')
    } else if (etype === 16) {
      const mf = asRecord(el['multiForwardMsgElement'])
      const name = typeof mf?.['fileName'] === 'string' && mf['fileName'].trim() !== '' ? mf['fileName'].trim() : ''
      parts.push(name !== '' ? `[合并转发: ${name}]` : '[合并转发]')
    } else if (etype === 21) {
      const av = asRecord(el['avRecordElement'])
      const text = typeof av?.['text'] === 'string' && av['text'].trim() !== '' ? av['text'].trim() : ''
      parts.push(text !== '' ? `[音视频通话: ${text}]` : '[音视频通话]')
    }
    const media = asRecord(el['media'])
    if (media !== undefined) {
      const kind = typeof media['kind'] === 'string' && media['kind'] !== '' ? media['kind'] : 'file'
      const transcript = typeof media['transcript'] === 'string' && media['transcript'].trim() !== '' ? media['transcript'].trim() : ''
      if (kind === 'audio' && transcript !== '') {
        const dur = typeof media['duration'] === 'number' && media['duration'] > 0 ? ` ${media['duration']}s` : ''
        parts.push(`[语音${dur}] ${transcript}`)
      }
      attachments.push({
        ...(typeof media['mediaId'] === 'string' ? { mediaId: media['mediaId'] } : {}),
        kind,
        name: typeof media['name'] === 'string' ? media['name'] : null,
        state: typeof media['state'] === 'string' ? media['state'] : 'unknown',
      })
    }
  }
  return { content: parts.join(' ').replace(/\s+/gu, ' ').trim(), attachments }
}

function mapQqBridgeRawMessage(
  item: unknown,
  account: string,
  fallbackConvId?: string,
): Record<string, unknown> | undefined {
  const m = asRecord(item)
  if (m === undefined) return undefined
  const msgId = typeof m['msgId'] === 'string' ? m['msgId'] : ''
  const msgSeq = typeof m['msgSeq'] === 'string' ? m['msgSeq'] : ''
  if (msgId === '') return undefined
  const chatType = Number(m['chatType'])
  const peerUid = typeof m['peerUid'] === 'string' ? m['peerUid'] : ''
  const convId = fallbackConvId ?? (
    peerUid !== '' && (chatType === 1 || chatType === 2 || chatType === 8)
      ? `qq:${chatType === 1 ? 'private' : chatType === 2 ? 'group' : 'device'}:${peerUid}`
      : ''
  )
  if (convId === '') return undefined
  const senderUin = typeof m['senderUin'] === 'string' ? m['senderUin'] : ''
  const senderUid = typeof m['senderUid'] === 'string' ? m['senderUid'] : ''
  const senderId = senderUin || senderUid
  const remark = typeof m['sendRemarkName'] === 'string' && m['sendRemarkName'].trim() !== '' ? m['sendRemarkName'].trim() : ''
  const member = typeof m['sendMemberName'] === 'string' && m['sendMemberName'].trim() !== '' ? m['sendMemberName'].trim() : ''
  const nick = typeof m['sendNickName'] === 'string' && m['sendNickName'].trim() !== '' ? m['sendNickName'].trim() : ''
  const occurredAt = chatTimestamp(m['msgTime'])
  const decoded = decodeQqBridgeElementText(m['elements'])
  return {
    accountId: account,
    messageId: msgSeq !== '' ? `${msgSeq}:${msgId}` : msgId,
    conversationId: convId,
    senderId,
    senderName: remark || member || nick || senderId || 'QQ',
    fromSelf: senderUin !== '' && senderUin === account,
    content: decoded.content,
    attachments: decoded.attachments,
    occurredAt,
  }
}

async function readLiveQqBridgeBufferedEvents(
  socketPath: string,
  account: string,
): Promise<readonly Record<string, unknown>[]> {
  let rawEvents: unknown
  try {
    rawEvents = await queryQqBridgeSocket(socketPath, { method: 'events', account, after: 0 }, 1000)
  } catch (_err: unknown) {
    return []
  }
  const list = Array.isArray(rawEvents) ? rawEvents : []
  const out: Record<string, unknown>[] = []
  for (const entry of list) {
    const rec = asRecord(entry)
    const mapped = mapQqBridgeRawMessage(rec?.['message'], account)
    if (mapped !== undefined) out.push(mapped)
  }
  return out
}

/**
 * Check whether a live QQ bridge IPC socket reports `ready: true` for the requested account.
 * @param socketPath - path or endpoint of the live QQ bridge IPC socket.
 * @param account - target QQ account UIN or `'*'` wildcard.
 * @returns `true` when the socket responds within 600ms and is ready for `account`.
 */
async function isLiveQqBridgeSocketReady(socketPath: string, account: string): Promise<boolean> {
  let statusRaw: unknown
  try {
    statusRaw = await queryQqBridgeSocket(socketPath, { method: 'status', account }, 600)
  } catch (_err: unknown) {
    return false
  }
  const status = asRecord(statusRaw)
  return status?.['ready'] === true && (account === '*' || status['account'] === account)
}

async function readLiveQqBridgeConversations(
  sockets: readonly string[],
  account: string,
): Promise<readonly Record<string, unknown>[]> {
  for (const sock of sockets) {
    if (!(await isLiveQqBridgeSocketReady(sock, account))) continue
    let contactsRaw: unknown
    try {
      contactsRaw = await queryQqBridgeSocket(sock, { method: 'contacts', account }, 1500)
    } catch (_err: unknown) {
      continue
    }
    const info = asRecord(asRecord(contactsRaw)?.['info'])
    const changed = Array.isArray(info?.['changedList']) ? info['changedList'] : []
    const byConv = new Map<string, Record<string, unknown>>()
    for (const item of changed) {
      const c = asRecord(item)
      if (c === undefined) continue
      const chatType = Number(c['chatType'])
      const peerUid = typeof c['peerUid'] === 'string' ? c['peerUid'] : ''
      if (peerUid === '' || (chatType !== 1 && chatType !== 2 && chatType !== 8)) continue
      const kind = chatType === 1 ? 'private' : chatType === 2 ? 'group' : 'device'
      const remark = typeof c['remark'] === 'string' && c['remark'].trim() !== '' ? c['remark'].trim() : ''
      const peerName = typeof c['peerName'] === 'string' && c['peerName'].trim() !== '' ? c['peerName'].trim() : ''
      const lastMessageAt = chatTimestamp(c['msgTime']) || undefined
      const convId = `qq:${kind}:${peerUid}`
      byConv.set(convId, {
        accountId: account,
        conversationId: convId,
        conversationName: remark || peerName || peerUid,
        ...(lastMessageAt === undefined ? {} : { lastMessageAt }),
      })
    }
    const liveEvents = await readLiveQqBridgeBufferedEvents(sock, account)
    for (const ev of liveEvents) {
      const convId = typeof ev['conversationId'] === 'string' ? ev['conversationId'] : ''
      const occurredAt = typeof ev['occurredAt'] === 'string' ? ev['occurredAt'] : undefined
      if (convId === '') continue
      const prev = byConv.get(convId)
      const prevAt = typeof prev?.['lastMessageAt'] === 'string' ? prev['lastMessageAt'] : ''
      if (prev === undefined) {
        byConv.set(convId, {
          accountId: account,
          conversationId: convId,
          conversationName: typeof ev['senderName'] === 'string' ? ev['senderName'] : convId.replace(/^qq:(?:group|private|device):/u, ''),
          lastMessage: ev,
          ...(occurredAt === undefined ? {} : { lastMessageAt: occurredAt }),
        })
      } else if (occurredAt && occurredAt >= prevAt) {
        byConv.set(convId, { ...prev, lastMessage: ev, lastMessageAt: occurredAt })
      }
    }
    const rows = [...byConv.values()].sort((left, right) => {
      const rightAt = typeof right['lastMessageAt'] === 'string' ? right['lastMessageAt'] : ''
      const leftAt = typeof left['lastMessageAt'] === 'string' ? left['lastMessageAt'] : ''
      return rightAt.localeCompare(leftAt)
    })
    if (rows.length > 0) return rows
  }
  return []
}

async function readLiveQqBridgeMessages(
  sockets: readonly string[],
  account: string,
  conversationId: string,
  limit: number,
): Promise<readonly Record<string, unknown>[]> {
  const match = /^qq:(private|group|device):(.+)$/u.exec(conversationId)
  if (match === null || match[2] === undefined || match[2] === '') return []
  const chatType = match[1] === 'private' ? 1 : match[1] === 'group' ? 2 : 8
  const peerUid = match[2]
  for (const sock of sockets) {
    if (!(await isLiveQqBridgeSocketReady(sock, account))) continue
    let historyRaw: unknown
    try {
      historyRaw = await queryQqBridgeSocket(sock, {
        method: 'history',
        account,
        peer: { chatType, peerUid },
        before: '0',
      }, 2000)
    } catch (_err: unknown) {
      continue
    }
    const history = asRecord(historyRaw)
    const msgList = Array.isArray(history?.['msgList']) ? history['msgList'] : []
    const byId = new Map<string, Record<string, unknown>>()
    for (const item of msgList) {
      const mapped = mapQqBridgeRawMessage(item, account, conversationId)
      if (mapped === undefined) continue
      const mid = typeof mapped['messageId'] === 'string' ? mapped['messageId'] : ''
      if (mid !== '') byId.set(mid, mapped)
    }
    const liveEvents = await readLiveQqBridgeBufferedEvents(sock, account)
    for (const ev of liveEvents) {
      if (ev['conversationId'] !== conversationId) continue
      const mid = typeof ev['messageId'] === 'string' ? ev['messageId'] : ''
      if (mid !== '') byId.set(mid, ev)
    }
    const rows = [...byId.values()]
    rows.sort((left, right) => {
      const rightAt = typeof right['occurredAt'] === 'string' ? right['occurredAt'] : ''
      const leftAt = typeof left['occurredAt'] === 'string' ? left['occurredAt'] : ''
      return rightAt.localeCompare(leftAt)
    })
    if (rows.length > 0) return rows.slice(0, limit)
  }
  return []
}

interface AccountSnapshot {
  readonly conversations: readonly Record<string, unknown>[]
  readonly latestByConv: ReadonlyMap<string, LocalWechatMessage>
  readonly kindByConv: ReadonlyMap<string, LocalWechatContactKind>
  readonly memberCountByConv: ReadonlyMap<string, number>
  readonly fetchedAt: number
}

class ReadOnlyNativeSidecar {
  private readonly pending = new Map<number, {
    readonly resolve: (value: unknown) => void
    readonly reject: (error: Error) => void
    readonly timer: ReturnType<typeof setTimeout>
  }>()
  private readonly handleProcessExit = (): void => {
    try { this.child.kill('SIGKILL') } catch (_err: unknown) { /* already exited */ }
  }
  private nextId = 0
  private closed = false
  supportsWechatDirectory = false

  private constructor(
    private readonly child: ReturnType<typeof spawn>,
  ) {
    process.on('exit', this.handleProcessExit)
    const decoder = new NativeFrameDecoder()
    child.stderr?.resume()
    child.stdout?.on('data', (chunk: Buffer) => {
      try {
        for (const frame of decoder.push(chunk)) {
          const msg = asRecord(frame)
          if (msg === undefined || typeof msg['id'] !== 'number') continue
          const entry = this.pending.get(msg['id'])
          if (entry === undefined) continue
          this.pending.delete(msg['id'])
          clearTimeout(entry.timer)
          const err = asRecord(msg['error'])
          if (err !== undefined) {
            entry.reject(new Error(typeof err['message'] === 'string' ? err['message'] : 'native_query_failed'))
          } else {
            entry.resolve(msg['result'])
          }
        }
      } catch (_err: unknown) {
        this.failAll(new Error('native_invalid_frame'))
        child.kill('SIGKILL')
      }
    })
    child.on('error', () => { this.failAll(new Error('native_sidecar_error')) })
    child.on('exit', () => { this.failAll(new Error('native_sidecar_closed')) })
  }

  static async open(
    executable: string,
    storeHome: string,
    ownerHome: string,
    accounts: readonly string[],
    platform: NodeJS.Platform,
    spawnImpl: typeof spawn,
  ): Promise<ReadOnlyNativeSidecar> {
    const child = spawnImpl(
      executable,
      ['--home', storeHome, '--accounts', JSON.stringify(accounts), '--conversations', '[]', '--max-frame', String(MAX_NATIVE_FRAME_BYTES)],
      {
        cwd: dirname(executable),
        env: cleanSidecarEnv(ownerHome, platform),
        stdio: ['pipe', 'pipe', 'pipe'],
        ...(platform === 'win32' ? { windowsHide: true } : {}),
      },
    )
    const session = new ReadOnlyNativeSidecar(child)
    try {
      const hs = asRecord(await session.send('handshake', { protocol_version: 1 }, 8000))
      if (hs?.['protocol_version'] !== 1 || hs['storage'] !== 'sqlcipher') {
        throw new Error('native_handshake_mismatch')
      }
      const firstWechat = accounts.find(acc => !NUMERIC_QQ_ACCOUNT.test(acc))
      if (firstWechat !== undefined) {
        let probeRes: unknown
        try {
          probeRes = await session.send('query', { method: 'list_contacts', account: firstWechat, limit: 1 }, 4000)
        } catch (_err: unknown) {
          // Older native binaries lack list_contacts and fall back to list_conversations + get_messages.
        }
        const probeRec = asRecord(probeRes)
        if (probeRec !== undefined && Array.isArray(probeRec['items'])) {
          session.supportsWechatDirectory = true
        }
      }
      return session
    } catch (error: unknown) {
      session.close()
      throw error
    }
  }

  get alive(): boolean {
    return !this.closed && this.child.exitCode === null && !this.child.killed
  }

  send(method: string, params: Readonly<Record<string, unknown>>, timeoutMs = 25_000): Promise<unknown> {
    if (!this.alive || this.child.stdin === null) {
      return Promise.reject(new Error('native_sidecar_closed'))
    }
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('native_query_timeout'))
      }, timeoutMs)
      timer.unref()
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.child.stdin?.write(encodeNativeFrame({ jsonrpc: '2.0', id, method, params }))
      } catch (err: unknown) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(err instanceof Error ? err : new Error('native_write_failed'))
      }
    })
  }

  private failAll(error: Error): void {
    this.closed = true
    process.off('exit', this.handleProcessExit)
    for (const [id, entry] of this.pending) {
      this.pending.delete(id)
      clearTimeout(entry.timer)
      entry.reject(error)
    }
  }

  close(): void {
    this.failAll(new Error('native_sidecar_closed'))
    try { this.child.stdin?.end() } catch (_err: unknown) { /* ignore closed pipe */ }
    if (this.child.exitCode === null && !this.child.killed) {
      try { this.child.kill('SIGKILL') } catch (_err: unknown) { /* process already exited */ }
    }
  }
}

/**
 * Create an effect-scoped bridge to an already-authorized local Orsus/Cantilune native message store and live NTQQ
 * `bridge.sock`, enabling zero-key one-click WeChat and QQ reads, automatic live `capture_apply` when disk access is
 * granted, and 1-click guided setup/switching.
 * @param options - optional overrides for home directory, platform, subprocess spawner, command runner, and change hook.
 * @returns lifecycle-managed {@link AutoLocalMessageBridge} (call `dispose()` on plugin unload).
 */
export function createAutoLocalMessageBridge(options?: {
  readonly osHome?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly stockQqRoots?: readonly string[] | undefined
  readonly spawnImpl?: typeof spawn | undefined
  readonly execImpl?: ExecRunner | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onStateChange?: (() => void) | undefined
  readonly desktopRefreshMs?: number | undefined
  readonly onObserverUnavailable?: ((app: 'qq' | 'wechat') => void) | undefined
}): AutoLocalMessageBridge {
  const osHomes = candidateOsHomes(options?.osHome)
  const platform = options?.platform ?? process.platform
  const env = options?.env ?? process.env
  const spawnImpl = options?.spawnImpl ?? spawn
  const runExec = options?.execImpl ?? defaultExecRunner
  const bridgeSockets = discoverLiveQqBridgeEndpoints(osHomes, platform, env)
  const windowsPreviews = platform === 'win32' && process.platform === 'win32' && options?.osHome === undefined
    ? new WindowsChatPreviews(undefined, async (app) => {
      const profiles = new Map<string, string>()
      if (app === 'qq') {
        const home = env['USERPROFILE']?.trim() || homedir()
        for (const account of await discoverLocalWindowsQqUins([home], env)) {
          profiles.set(account, join(home, 'Documents', 'Tencent Files', account, 'nt_qq', 'nt_db'))
        }
      } else {
        for (const root of await candidateWechatStorageRoots(osHomes, platform, env)) {
          const accounts = new Set<string>()
          await scanWechatAccountsDir(root, accounts)
          for (const account of accounts) profiles.set(account, join(root, account, 'db_storage', 'message'))
        }
      }
      return profiles
    }, options?.desktopRefreshMs, options?.onObserverUnavailable, windowsNotificationDbPath(homedir(), env)) : undefined

  let disposed = false
  const isDisposed = (): boolean => disposed
  let storeInfo: VerifiedNativeStore | undefined
  let sidecar: ReadOnlyNativeSidecar | undefined
  let verifiedWechat: string[] = []
  let verifiedQq: string[] = []
  let inflightWarmup: Promise<void> | undefined
  let inflightQqAction: Promise<QqLiveSyncDiagnosis> | undefined
  let qqAutoStartFailed = false
  const failedBridgeLaunches = new Set<string>()
  let hostAppCache: ResponsibleHostApp | undefined
  let lastWechatLiveSync: WechatLiveSyncState | undefined
  let lastQqLiveSync: QqLiveSyncState | undefined
  let appliedCaptureKey: string | undefined
  let lastWechatCaptureSuccessMs: string | undefined
  let fdaWatchTimer: ReturnType<typeof setInterval> | undefined
  const verifiedBridgeApps = new Map<string, number>()
  const snapshots = new Map<string, AccountSnapshot>()
  const inflightSnapshots = new Map<string, Promise<AccountSnapshot>>()

  const resolveHostApp = async (): Promise<ResponsibleHostApp> => {
    hostAppCache ??= await detectResponsibleMacHostApp(platform, runExec)
    return hostAppCache
  }

  const stopFdaWatcher = (): void => {
    if (fdaWatchTimer !== undefined) {
      clearInterval(fdaWatchTimer)
      fdaWatchTimer = undefined
    }
  }

  const notifyIfChanged = (
    nextWechat: WechatLiveSyncState | undefined,
    nextQq: QqLiveSyncState | undefined,
  ): void => {
    const changed = (nextWechat !== undefined && nextWechat !== lastWechatLiveSync)
      || (nextQq !== undefined && nextQq !== lastQqLiveSync)
    if (nextWechat !== undefined) lastWechatLiveSync = nextWechat
    if (nextQq !== undefined) lastQqLiveSync = nextQq
    if (changed && !isDisposed()) options?.onStateChange?.()
  }

  const latestAtFor = (account: string | undefined): string | undefined => {
    if (account === undefined || account === '') return undefined
    const first = snapshots.get(account)?.conversations[0]
    return typeof first?.['lastMessageAt'] === 'string' ? first['lastMessageAt'] : undefined
  }

  const ensureWechatLiveCapture = async (
    session: ReadOnlyNativeSidecar,
    account: string,
    dbRoot: string,
  ): Promise<WechatLiveSyncState> => {
    if (storeInfo === undefined) return 'reader-missing'
    const appSupportRoot = dirname(storeInfo.storeHome)
    const reader = await discoverVerifiedWechatReader(appSupportRoot, platform)
    if (reader === undefined) return 'reader-missing'
    const captureKey = `${account}\0${dbRoot}\0${reader.sha256}`
    if (appliedCaptureKey !== captureKey) {
      try {
        await session.send('capture_apply', {
          sources: [{
            enabled: true,
            source: {
              id: 'wechat-local',
              reader: reader.executable,
              reader_sha256: reader.sha256,
              interval_ms: 8000,
              watch_interval_ms: 1500,
              timeout_ms: 30_000,
              check_interval_ms: 500,
              scan: {
                root: dbRoot,
                account,
                conversations: [],
                media: { max_bytes: 33_554_432, max_pixels: 16_777_216 },
                max_text_bytes: 65_536,
                batch_rows: 200,
                batch_bytes: 131_072,
              },
            },
          }],
        }, 12_000)
        appliedCaptureKey = captureKey
      } catch (_err: unknown) {
        return 'keychain-needed'
      }
    }
    try {
      const statusRaw = asRecord(await session.send('query', { method: 'get_source_status', account }, 6000))
      const sources = Array.isArray(statusRaw?.['sources']) ? statusRaw['sources'] : []
      for (const item of sources) {
        const rec = asRecord(item)
        if (rec?.['id'] !== 'wechat-local') continue
        const status = asRecord(rec['status']) ?? rec
        const locked = status['locked_databases'] ?? status['lockedDatabases']
        const error = status['error']
        const errText = typeof error === 'string' ? error : ''
        const lastSuccess = status['last_success_ms'] ?? status['lastSuccessMs']
        const lastOk = typeof lastSuccess === 'string' && /^[1-9]\d*$/u.test(lastSuccess) ? lastSuccess : undefined
        if (lastOk !== undefined && lastOk !== lastWechatCaptureSuccessMs) {
          lastWechatCaptureSuccessMs = lastOk
          snapshots.delete(account)
        }
        if ((typeof locked === 'number' && locked > 0) || errText.includes('credential') || errText.includes('key_mismatch')) {
          return 'keychain-needed'
        }
        if (platform === 'win32' && rec['enabled'] === true && lastOk && !errText
          && (status['state'] === 'waiting' || status['state'] === 'scanning')) return 'active'
      }
    } catch (_err: unknown) {
      // Older binaries may omit get_source_status even after capture_apply succeeds.
    }
    return platform === 'win32' ? 'reader-missing' : 'active'
  }

  const startFdaWatcher = (account: string | undefined): void => {
    if (fdaWatchTimer !== undefined || isDisposed() || platform !== 'darwin') return
    fdaWatchTimer = setInterval(() => {
      if (isDisposed()) {
        stopFdaWatcher()
        return
      }
      void probeWechatDbStorageRoot(osHomes, account, platform, env).then(async (probe) => {
        if (isDisposed() || probe.status !== 'readable') return
        stopFdaWatcher()
        const session = await openSidecar()
        if (isDisposed() || session === undefined) return
        const state = await ensureWechatLiveCapture(session, probe.account, probe.root)
        snapshots.delete(probe.account)
        notifyIfChanged(state, undefined)
      }).catch((_err: unknown) => {
        // Keep watching until disk permission is granted or the bridge is disposed.
      })
    }, FDA_WATCH_INTERVAL_MS)
    fdaWatchTimer.unref()
  }

  const diagnoseWechatLive = async (requestedAccount?: string): Promise<WechatLiveSyncDiagnosis> => {
    const hostApp = await resolveHostApp()
    const account = requestedAccount?.trim() || verifiedWechat[0]
    const probe = await probeWechatDbStorageRoot(osHomes, account, platform, env)
    let liveSync: WechatLiveSyncState
    if (probe.status === 'readable') {
      stopFdaWatcher()
      const session = await openSidecar()
      liveSync = session === undefined
        ? 'reader-missing'
        : await ensureWechatLiveCapture(session, probe.account, probe.root)
    } else if (probe.status === 'fda-needed') {
      liveSync = 'fda-needed'
      startFdaWatcher(account)
    } else {
      liveSync = 'no-local-account'
    }
    notifyIfChanged(liveSync, undefined)
    const latestMessageAt = latestAtFor(account)
    return {
      liveSync,
      platform,
      hostAppName: hostApp.name,
      ...(hostApp.appPath === undefined ? {} : { hostAppPath: hostApp.appPath }),
      ...(latestMessageAt === undefined ? {} : { latestMessageAt }),
    }
  }

  const runWechatLiveAction = async (
    action: WechatLiveAction,
    requestedAccount?: string,
  ): Promise<WechatLiveSyncDiagnosis> => {
    const hostApp = await resolveHostApp()
    if (action === 'open-fda' && platform === 'darwin') {
      try {
        await runExec('/usr/bin/open', [MACOS_FDA_SETTINGS_URI])
      } catch (_err: unknown) {
        // Browser fallback handles System Settings navigation when host open is blocked.
      }
    } else if (action === 'reveal-host-app' && platform === 'darwin' && hostApp.appPath !== undefined) {
      try {
        await runExec('/usr/bin/open', ['-R', hostApp.appPath])
      } catch (_err: unknown) {
        // Finder reveal is best-effort guidance.
      }
    } else if (action === 'resync') {
      const target = requestedAccount?.trim() || verifiedWechat[0]
      if (target !== undefined) snapshots.delete(target)
      appliedCaptureKey = undefined
    }
    return diagnoseWechatLive(requestedAccount)
  }

  const diagnoseQqLive = async (requestedAccount?: string): Promise<QqLiveSyncDiagnosis> => {
    const account = requestedAccount?.trim() || verifiedQq[0]
    if (platform === 'win32') {
      const onebot = await probeActiveLocalOneBot({
        expectedUserId: account,
        osHome: osHomes[0],
        platform,
        env,
        signal: AbortSignal.timeout(1500),
        fetchImpl: options?.fetchImpl,
      }).catch(() => undefined)
      if (onebot !== undefined) {
        const activeAcct = onebot.userId !== undefined && NUMERIC_QQ_ACCOUNT.test(onebot.userId)
          ? onebot.userId
          : account
        if (activeAcct !== undefined && NUMERIC_QQ_ACCOUNT.test(activeAcct) && !verifiedQq.includes(activeAcct)) {
          verifiedQq = [...verifiedQq, activeAcct]
        }
        notifyIfChanged(undefined, 'active-onebot')
        const latestMessageAt = latestAtFor(activeAcct)
        return {
          liveSync: 'active-onebot',
          platform,
          stockQqRunning: false,
          ...(latestMessageAt === undefined ? {} : { latestMessageAt }),
        }
      }
    }
    const prepared = await findPreparedQqBridge({ osHomes, platform, env, runExec, verifiedCache: verifiedBridgeApps })
    const sockets = prepared === undefined ? bridgeSockets : [...new Set([prepared.ipcEndpoint, ...bridgeSockets])]
    const targetAcct = account || (prepared?.account && prepared.account !== '*' ? prepared.account : '*')
    for (const sock of sockets) {
      let statusRaw: unknown
      try {
        statusRaw = await queryQqBridgeIpc(sock, { method: 'status', account: targetAcct }, 500)
      } catch (_err: unknown) {
        continue
      }
      const status = asRecord(statusRaw)
      const activeAcct = typeof status?.['account'] === 'string' && NUMERIC_QQ_ACCOUNT.test(status['account'])
        ? status['account']
        : (NUMERIC_QQ_ACCOUNT.test(targetAcct) ? targetAcct : '')
      if (status?.['ready'] === true) {
        if (NUMERIC_QQ_ACCOUNT.test(targetAcct) && status['account'] !== targetAcct) continue
        if (activeAcct !== '' && !verifiedQq.includes(activeAcct)) verifiedQq = [...verifiedQq, activeAcct]
        notifyIfChanged(undefined, 'active-bridge')
        const latestMessageAt = latestAtFor(activeAcct || targetAcct)
        return {
          liveSync: 'active-bridge',
          platform,
          stockQqRunning: false,
          ...(prepared === undefined ? {} : { bridgeAppPath: prepared.appPath }),
          ...(latestMessageAt === undefined ? {} : { latestMessageAt }),
        }
      }
      if (status?.['loginReady'] === true) {
        notifyIfChanged(undefined, 'bridge-waiting-login')
        const latestMessageAt = latestAtFor(activeAcct || targetAcct)
        return {
          liveSync: 'bridge-waiting-login',
          platform,
          stockQqRunning: false,
          ...(prepared === undefined ? {} : { bridgeAppPath: prepared.appPath }),
          ...(latestMessageAt === undefined ? {} : { latestMessageAt }),
        }
      }
    }
    if (platform === 'win32') {
      const stockRunning = await isStockQqRunningOnPlatform('win32', runExec).catch(() => false)
      const hasHistory = (snapshots.get(targetAcct)?.conversations.length ?? 0) > 0
      const liveSync: QqLiveSyncState = hasHistory ? 'history-only' : 'onebot-needed'
      notifyIfChanged(undefined, liveSync)
      const latestMessageAt = latestAtFor(NUMERIC_QQ_ACCOUNT.test(targetAcct) ? targetAcct : undefined)
      return {
        liveSync,
        platform,
        stockQqRunning: stockRunning,
        ...(latestMessageAt === undefined ? {} : { latestMessageAt }),
      }
    }
    const stockRunning = await isStockQqRunningOnPlatform(platform, runExec)
    const stockInstall = prepared === undefined
      ? await discoverStockQqInstall({ platform, env, candidateRoots: options?.stockQqRoots })
      : undefined
    const canPrepare = stockInstall !== undefined
    const liveSync: QqLiveSyncState = stockRunning && (prepared !== undefined || canPrepare)
      ? 'stock-qq-conflict'
      : prepared !== undefined || canPrepare
        ? 'bridge-ready-to-start'
        : 'history-only'
    notifyIfChanged(undefined, liveSync)
    const latestMessageAt = latestAtFor(NUMERIC_QQ_ACCOUNT.test(targetAcct) ? targetAcct : undefined)
    return {
      liveSync,
      platform,
      stockQqRunning: stockRunning,
      ...(prepared === undefined ? {} : { bridgeAppPath: prepared.appPath }),
      ...(latestMessageAt === undefined ? {} : { latestMessageAt }),
    }
  }

  const runQqLiveActionInner = async (
    action: QqLiveAction,
    requestedAccount?: string,
  ): Promise<QqLiveSyncDiagnosis> => {
    const account = requestedAccount?.trim() || verifiedQq[0] || ''
    if (action === 'resync') {
      qqAutoStartFailed = false
      failedBridgeLaunches.clear()
      if (account !== '') snapshots.delete(account)
      return diagnoseQqLive(account)
    }
    if (platform === 'win32') {
      return diagnoseQqLive(account)
    }
    if (action === 'start-qq-bridge' && qqAutoStartFailed) {
      return diagnoseQqLive(account)
    }
    if (action === 'switch-qq-bridge') {
      qqAutoStartFailed = false
      failedBridgeLaunches.clear()
    }
    let prepared = await findPreparedQqBridge({ osHomes, platform, env, runExec, verifiedCache: verifiedBridgeApps })
    if (prepared === undefined && (action === 'switch-qq-bridge' || action === 'start-qq-bridge')) {
      const ownerHome = storeInfo?.ownerHome ?? osHomes[0]
      if (ownerHome !== undefined) {
        const stockInstall = await discoverStockQqInstall({ platform, env, candidateRoots: options?.stockQqRoots })
        prepared = await prepareCrossPlatformQqBridge({
          ownerHome,
          account: account || '*',
          platform,
          env,
          stockInstall,
          runExec,
        })
      }
    }
    if (prepared === undefined) {
      if (action === 'start-qq-bridge') qqAutoStartFailed = true
      return diagnoseQqLive(account)
    }
    const targetAcct = account || prepared.account
    if (action === 'focus-qq-login') {
      await focusPreparedQqBridgeLogin(prepared, targetAcct, runExec, spawnImpl)
      return diagnoseQqLive(targetAcct === '*' ? undefined : targetAcct)
    }
    const stockRunning = await isStockQqRunningOnPlatform(platform, runExec)
    if (action === 'start-qq-bridge' && stockRunning) {
      return diagnoseQqLive(targetAcct === '*' ? undefined : targetAcct)
    }
    if (action === 'switch-qq-bridge' && stockRunning) {
      await quitStockQqGracefully(platform, runExec)
      const quitDeadline = Date.now() + 6000
      while (Date.now() < quitDeadline && await isStockQqRunningOnPlatform(platform, runExec)) {
        await sleep(250)
      }
    }
    let launched = false
    try {
      launched = await launchPreparedQqBridge(prepared, action === 'start-qq-bridge', runExec, spawnImpl, failedBridgeLaunches)
    } catch (_err: unknown) {
      launched = false
    }
    if (!launched) {
      if (action === 'start-qq-bridge') qqAutoStartFailed = true
      return diagnoseQqLive(targetAcct === '*' ? undefined : targetAcct)
    }
    const sockDeadline = Date.now() + 7000
    let socketUp = false
    while (Date.now() < sockDeadline) {
      try {
        const status = asRecord(await queryQqBridgeIpc(prepared.ipcEndpoint, { method: 'status', account: targetAcct }, 600))
        if (status !== undefined) {
          socketUp = true
          if (status['ready'] === true) break
          if (status['loginReady'] === true) {
            if (NUMERIC_QQ_ACCOUNT.test(targetAcct)) {
              try {
                await queryQqBridgeIpc(prepared.ipcEndpoint, { method: 'login', account: targetAcct }, 1200)
              } catch (_loginErr: unknown) {
                // Quick login may require window confirmation.
              }
            }
            break
          }
        }
      } catch (_err: unknown) {
        // Bridge is still starting up.
      }
      await sleep(300)
    }
    if (!socketUp && action === 'start-qq-bridge') {
      qqAutoStartFailed = true
    }
    if (socketUp) {
      const loginDeadline = Date.now() + 2500
      let ready = false
      while (Date.now() < loginDeadline) {
        try {
          const status = asRecord(await queryQqBridgeIpc(prepared.ipcEndpoint, { method: 'status', account: targetAcct }, 500))
          if (status?.['ready'] === true) {
            ready = true
            break
          }
        } catch (_err: unknown) {
          break
        }
        await sleep(300)
      }
      if (!ready) {
        try {
          await queryQqBridgeIpc(prepared.ipcEndpoint, { method: 'openLogin', account: targetAcct }, 1200)
        } catch (_err: unknown) {
          // User can focus the bridge window manually.
        }
      }
    }
    if (NUMERIC_QQ_ACCOUNT.test(targetAcct)) snapshots.delete(targetAcct)
    return diagnoseQqLive(targetAcct === '*' ? undefined : targetAcct)
  }

  const runQqLiveAction = (
    action: QqLiveAction,
    requestedAccount?: string,
  ): Promise<QqLiveSyncDiagnosis> => {
    if (inflightQqAction !== undefined) return inflightQqAction
    const task = runQqLiveActionInner(action, requestedAccount).finally(() => {
      inflightQqAction = undefined
    })
    inflightQqAction = task
    return task
  }

  const openSidecar = async (): Promise<ReadOnlyNativeSidecar | undefined> => {
    if (isDisposed()) return undefined
    if (sidecar?.alive === true) return sidecar
    if (storeInfo === undefined) {
      storeInfo = await discoverAuthorizedNativeStore(osHomes, platform, env, spawnImpl)
    }
    if (isDisposed() || storeInfo === undefined) return undefined
    try {
      sidecar = await ReadOnlyNativeSidecar.open(
        storeInfo.executable,
        storeInfo.storeHome,
        storeInfo.ownerHome,
        storeInfo.candidateAccounts,
        platform,
        spawnImpl,
      )
      return sidecar
    } catch (_err: unknown) {
      sidecar = undefined
      return undefined
    }
  }

  const fetchAccountSnapshot = (session: ReadOnlyNativeSidecar, account: string): Promise<AccountSnapshot> => {
    const existingInflight = inflightSnapshots.get(account)
    if (existingInflight !== undefined) return existingInflight
    const task = (async (): Promise<AccountSnapshot> => {
      const raw = await session.send('query', { method: 'list_conversations', account, limit: 500 })
      const conversations = unwrapRuntimeRows(raw)
      const latestByConv = new Map<string, LocalWechatMessage>()
      const kindByConv = new Map<string, LocalWechatContactKind>()
      const memberCountByConv = new Map<string, number>()

      if (!NUMERIC_QQ_ACCOUNT.test(account) && !session.supportsWechatDirectory && conversations.length > 0) {
        let rawRecent: unknown
        try {
          rawRecent = await session.send('query', { method: 'get_messages', account, order: 'desc', limit: 500 })
        } catch (_err: unknown) {
          // Keep metadata-only previews when recent message sampling is unavailable.
        }
        const recentRows = unwrapRuntimeRows(rawRecent)
        const sendersByConv = new Map<string, Set<string>>()
        const ghConvs = new Set<string>()
        for (const row of recentRows) {
          const convId = typeof row['conversationId'] === 'string' ? row['conversationId'] : ''
          if (convId === '' || convId.startsWith('qq:')) continue
          if (!latestByConv.has(convId)) {
            const parsed = mapRawWechatMessage(row, account, convId)
            if (parsed !== undefined) latestByConv.set(convId, parsed)
          }
          const senderId = typeof row['senderId'] === 'string' ? row['senderId'] : ''
          if (senderId !== '' && senderId !== account) {
            let bucket = sendersByConv.get(convId)
            if (bucket === undefined) {
              bucket = new Set<string>()
              sendersByConv.set(convId, bucket)
            }
            bucket.add(senderId)
            if (senderId.startsWith('gh_')) ghConvs.add(convId)
          }
        }
        for (const row of conversations) {
          const convId = typeof row['conversationId'] === 'string' ? row['conversationId'] : ''
          if (convId === '' || convId.startsWith('qq:')) continue
          const otherSenders = sendersByConv.get(convId)?.size ?? 0
          if (convId.endsWith('@chatroom') || convId.includes('@im.chatroom') || otherSenders >= 2) {
            kindByConv.set(convId, 'group')
            if (otherSenders >= 2) memberCountByConv.set(convId, otherSenders + 1)
          } else if (convId.startsWith('gh_') || ghConvs.has(convId)) {
            kindByConv.set(convId, 'official')
          } else {
            kindByConv.set(convId, 'friend')
          }
        }
      }

      const snap: AccountSnapshot = {
        conversations,
        latestByConv,
        kindByConv,
        memberCountByConv,
        fetchedAt: Date.now(),
      }
      if (!isDisposed()) snapshots.set(account, snap)
      return snap
    })().finally(() => { inflightSnapshots.delete(account) })
    inflightSnapshots.set(account, task)
    return task
  }

  const getAccountSnapshot = (session: ReadOnlyNativeSidecar, account: string): Promise<AccountSnapshot> => {
    const cached = snapshots.get(account)
    if (cached !== undefined) {
      if (Date.now() - cached.fetchedAt > SNAPSHOT_FRESH_MS && !inflightSnapshots.has(account) && !isDisposed()) {
        void fetchAccountSnapshot(session, account).catch((_err: unknown) => {
          // Stale snapshot stays served until the next background refresh succeeds.
        })
      }
      return Promise.resolve(cached)
    }
    return fetchAccountSnapshot(session, account)
  }

  const warmup = (): Promise<void> => {
    if (isDisposed()) return Promise.resolve()
    if (inflightWarmup !== undefined) return inflightWarmup
    inflightWarmup = (async () => {
      const session = await openSidecar()
      if (isDisposed()) return
      const wx: string[] = []
      const qq: string[] = []
      if (session !== undefined && storeInfo !== undefined) {
        const ordered = [...storeInfo.candidateAccounts].sort((left, right) => {
          const leftQq = NUMERIC_QQ_ACCOUNT.test(left) ? 1 : 0
          const rightQq = NUMERIC_QQ_ACCOUNT.test(right) ? 1 : 0
          return leftQq - rightQq
        })
        for (const account of ordered) {
          if (isDisposed()) return
          try {
            const snap = await getAccountSnapshot(session, account)
            const rows = snap.conversations
            if (NUMERIC_QQ_ACCOUNT.test(account)) {
              if (rows.some(r => typeof r['conversationId'] === 'string' && r['conversationId'].startsWith('qq:'))) {
                qq.push(account)
                verifiedQq = [...qq]
              }
            } else if (rows.some(r => typeof r['conversationId'] === 'string' && !r['conversationId'].startsWith('qq:'))) {
              wx.push(account)
              verifiedWechat = [...wx]
            }
          } catch (_err: unknown) {
            // Account has no readable records in this store.
          }
        }
      }
      if (platform === 'win32') {
        const localWinUins = await discoverLocalWindowsQqUins(osHomes, env).catch(() => [])
        for (const uin of localWinUins) {
          if (!qq.includes(uin)) qq.push(uin)
        }
        const winWxSet = new Set<string>()
        for (const wxRoot of await candidateWechatStorageRoots(osHomes, platform, env).catch(() => [])) {
          await scanWechatAccountsDir(wxRoot, winWxSet)
        }
        for (const acct of winWxSet) {
          if (!wx.includes(acct)) wx.push(acct)
        }
      }
      verifiedWechat = wx
      verifiedQq = qq
      // Always probe live 3-OS silent QQ bridge / stock QQ even before a SQLCipher store exists.
      const qqDiag = await diagnoseQqLive(qq[0]).catch(() => undefined)
      if (qqDiag?.liveSync === 'active-bridge' && verifiedQq.length > 0) {
        notifyIfChanged(undefined, 'active-bridge')
      }
      if (wx.length > 0) void diagnoseWechatLive(wx[0]).catch(() => undefined)
    })().finally(() => { inflightWarmup = undefined })
    return inflightWarmup
  }

  const ensureSession = async (): Promise<ReadOnlyNativeSidecar> => {
    if (verifiedWechat.length === 0 && verifiedQq.length === 0) await warmup()
    const session = await openSidecar()
    if (session === undefined) throw localizedUnavailable('native-runtime-missing')
    return session
  }

  const canReadWechat = (account: string): boolean => platform !== 'win32'
    || (lastWechatLiveSync === 'active' && appliedCaptureKey?.startsWith(`${account}\0`) === true)
    || (snapshots.get(account)?.conversations.some(row => typeof row['conversationId'] === 'string'
      && !row['conversationId'].startsWith('qq:')) ?? false)

  const runtimeFace: LocalMessageRuntimeFace = {
    async wechatAccounts(): Promise<readonly LocalWechatAccount[]> {
      if (verifiedWechat.length === 0) await warmup()
      return verifiedWechat.filter(canReadWechat).map(accountId => ({
        accountId,
        sourceId: 'wechat-local',
        health: { id: 'wechat-local', enabled: true, state: 'ready', error: null },
      }))
    },
    async wechatContacts(account, request) {
      const session = await ensureSession()
      if (session.supportsWechatDirectory) {
        const res = asRecord(await session.send('query', { method: 'list_contacts', account, ...request }))
        const items = Array.isArray(res?.['items']) ? res['items'] as readonly LocalWechatContact[] : []
        const counts = asRecord(res?.['counts'])
        return {
          items,
          nextCursor: typeof res?.['nextCursor'] === 'string' ? res['nextCursor'] : null,
          counts: {
            friend: typeof counts?.['friend'] === 'number' ? counts['friend'] : 0,
            group: typeof counts?.['group'] === 'number' ? counts['group'] : 0,
            official: typeof counts?.['official'] === 'number' ? counts['official'] : 0,
            other: typeof counts?.['other'] === 'number' ? counts['other'] : 0,
          },
          version: typeof res?.['version'] === 'string' ? res['version'] : null,
        }
      }
      const snap = await getAccountSnapshot(session, account)
      const counts = { friend: 0, group: 0, official: 0, other: 0 }
      const all: LocalWechatContact[] = []
      const q = request.search?.trim().toLowerCase() ?? ''
      for (const row of snap.conversations) {
        const convId = typeof row['conversationId'] === 'string' ? row['conversationId'] : ''
        if (convId === '' || convId.startsWith('qq:')) continue
        const kind = snap.kindByConv.get(convId) ?? classifyWechatKind(convId)
        counts[kind] += 1
        const name = typeof row['conversationName'] === 'string' && row['conversationName'].trim() !== ''
          ? row['conversationName'].trim()
          : convId
        if (request.kind !== undefined && kind !== request.kind) continue
        if (q !== '' && !name.toLowerCase().includes(q) && !convId.toLowerCase().includes(q)) continue
        all.push({
          contactId: convId,
          conversationId: convId,
          kind,
          name,
          nickname: name !== convId ? name : null,
          remark: null,
          alias: null,
          memberCount: snap.memberCountByConv.get(convId) ?? null,
        })
      }
      return { items: all.slice(0, request.limit), nextCursor: null, counts, version: null }
    },
    async wechatConversations(account, request) {
      const session = await openSidecar()
      if (session !== undefined && session.supportsWechatDirectory) {
        try {
          const res = asRecord(await session.send('query', { method: 'recent_conversations', account, ...request }))
          const items = Array.isArray(res?.['items']) ? res['items'] as readonly LocalWechatConversation[] : []
          if (items.length > 0 || platform !== 'win32') {
            return { items, nextCursor: typeof res?.['nextCursor'] === 'string' ? res['nextCursor'] : null }
          }
        } catch (_err: unknown) {
          if (platform !== 'win32') throw _err
        }
      }
      const snap = session !== undefined ? await getAccountSnapshot(session, account).catch(() => undefined) : undefined
      const q = request.search?.trim().toLowerCase() ?? ''
      const items: LocalWechatConversation[] = []
      for (const row of snap?.conversations ?? []) {
        const convId = typeof row['conversationId'] === 'string' ? row['conversationId'] : ''
        if (convId === '' || convId.startsWith('qq:')) continue
        const kind = snap?.kindByConv.get(convId) ?? classifyWechatKind(convId)
        if (request.kind !== undefined && kind !== request.kind) continue
        const name = typeof row['conversationName'] === 'string' && row['conversationName'].trim() !== ''
          ? row['conversationName'].trim()
          : convId
        if (q !== '' && !name.toLowerCase().includes(q) && !convId.toLowerCase().includes(q)) continue
        const lastAt = chatTimestamp(row['lastMessageAt'])
        const msgCount = typeof row['messageCount'] === 'number' && Number.isFinite(row['messageCount']) ? row['messageCount'] : 0
        const lastMessage: LocalWechatMessage = snap?.latestByConv.get(convId) ?? {
          messageId: `${convId}:latest`,
          conversationId: convId,
          senderId: convId,
          senderName: name,
          fromSelf: false,
          text: msgCount > 0 ? `[${String(msgCount)} 条消息]` : '',
          occurredAt: lastAt,
          attachments: [],
        }
        items.push({
          conversationId: convId,
          name,
          kind,
          memberCount: snap?.memberCountByConv.get(convId) ?? null,
          lastMessage,
        })
        if (items.length >= request.limit) break
      }
      return { items, nextCursor: null }
    },
    async wechatGroup(account, conversationId, request) {
      const session = await ensureSession()
      if (session.supportsWechatDirectory) {
        const res = asRecord(await session.send('query', { method: 'get_group', account, conversationId, ...request }))
        return {
          group: (res?.['group'] as LocalWechatGroupPage['group'] | undefined) ?? null,
          members: Array.isArray(res?.['members']) ? res['members'] as readonly LocalWechatGroupMember[] : [],
          nextCursor: typeof res?.['nextCursor'] === 'string' ? res['nextCursor'] : null,
        }
      }
      const rows = unwrapRuntimeRows(await session.send('query', {
        method: 'get_messages',
        account,
        conversationId,
        order: 'desc',
        limit: Math.min(200, Math.max(request.limit, 50)),
      }))
      const seen = new Map<string, LocalWechatGroupMember>()
      let groupName = conversationId
      for (const row of rows) {
        if (typeof row['conversationName'] === 'string' && row['conversationName'].trim() !== '') {
          groupName = row['conversationName'].trim()
        }
        const sid = typeof row['senderId'] === 'string' ? row['senderId'] : ''
        if (sid === '' || seen.has(sid)) continue
        const sname = typeof row['senderName'] === 'string' && row['senderName'].trim() !== '' ? row['senderName'].trim() : sid
        seen.set(sid, {
          contactId: sid,
          name: sname,
          memberName: sname !== sid ? sname : null,
          nickname: sname !== sid ? sname : null,
          remark: null,
          friend: false,
          owner: false,
        })
      }
      const members = [...seen.values()].slice(0, request.limit)
      return {
        group: {
          contactId: conversationId,
          conversationId,
          kind: 'group',
          name: groupName,
          nickname: groupName,
          remark: null,
          alias: null,
          memberCount: members.length,
          ownerId: null,
          ownerName: null,
          announcement: null,
        },
        members,
        nextCursor: null,
      }
    },
    async wechatMessages(account, conversationId, request) {
      const session = await ensureSession()
      const res = asRecord(await session.send('query', {
        method: 'get_messages',
        account,
        conversationId,
        order: 'desc',
        limit: request.limit,
        ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
      }))
      const rows = unwrapRuntimeRows(res)
      const items = rows
        .map(row => mapRawWechatMessage(row, account, conversationId))
        .filter((item): item is LocalWechatMessage => item !== undefined)
      return {
        items,
        nextCursor: typeof res?.['nextCursor'] === 'string' ? res['nextCursor'] : null,
      }
    },
    async wechatChangeMarker(account) {
      const session = await ensureSession()
      if (session.supportsWechatDirectory) {
        const res = asRecord(await session.send('query', { method: 'get_change_marker', account }))
        return {
          messages: typeof res?.['messages'] === 'string' ? res['messages'] : '0',
          contacts: typeof res?.['contacts'] === 'string' ? res['contacts'] : null,
        }
      }
      const snap = await getAccountSnapshot(session, account)
      const rows = snap.conversations.slice(0, 5)
      const part = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' ? String(value) : '')
      const digest = rows
        .map(r => `${part(r['conversationId'])}:${part(r['lastMessageAt'])}:${part(r['messageCount'])}`)
        .join('|')
      return { messages: digest || '0', contacts: String(snap.conversations.length) }
    },
    async call(request) {
      if (verifiedWechat.length === 0 && verifiedQq.length === 0 && lastQqLiveSync === undefined) await warmup()
      const explicitAccount = typeof request.params['account'] === 'string' && request.params['account'] !== ''
        ? request.params['account']
        : undefined
      const prepared = await findPreparedQqBridge({ osHomes, platform, env, runExec, verifiedCache: verifiedBridgeApps })
      const liveEndpoints = prepared === undefined ? bridgeSockets : [...new Set([prepared.ipcEndpoint, ...bridgeSockets])]
      const session = await openSidecar()
      const targets = explicitAccount !== undefined
        ? [explicitAccount]
        : (verifiedQq.length > 0 ? verifiedQq : verifiedWechat.length > 0 ? verifiedWechat : ['*'])
      const accounts: Record<string, unknown>[] = []
      for (const account of targets) {
        try {
          if (request.method === 'list_conversations') {
            const reqLimit = typeof request.params['limit'] === 'number' && request.params['limit'] > 0
              ? Math.min(500, Math.floor(request.params['limit']))
              : 200
            const liveRows = (account === '*' || NUMERIC_QQ_ACCOUNT.test(account))
              ? await readLiveQqBridgeConversations(liveEndpoints, account)
              : []
            const snap = session !== undefined && account !== '*'
              ? await getAccountSnapshot(session, account).catch(() => undefined)
              : undefined
            if (liveRows.length > 0) {
              const convKey = (row: Readonly<Record<string, unknown>>): string => (
                typeof row['conversationId'] === 'string' ? row['conversationId'] : ''
              )
              const seen = new Set(liveRows.map(convKey))
              const merged = [...liveRows, ...(snap?.conversations ?? []).filter(row => !seen.has(convKey(row)))]
              accounts.push({ accountId: account, items: merged.slice(0, reqLimit) })
            } else if (snap !== undefined) {
              accounts.push({ accountId: account, items: snap.conversations.slice(0, reqLimit) })
            }
            continue
          }
          if (
            request.method === 'get_messages'
            && (account === '*' || NUMERIC_QQ_ACCOUNT.test(account))
            && typeof request.params['conversationId'] === 'string'
            && request.params['conversationId'].startsWith('qq:')
          ) {
            const reqLimit = typeof request.params['limit'] === 'number' && request.params['limit'] > 0
              ? Math.min(200, Math.floor(request.params['limit']))
              : 50
            const convId = request.params['conversationId']
            const liveMsgs = await readLiveQqBridgeMessages(liveEndpoints, account, convId, reqLimit)
            if (liveMsgs.length > 0) {
              accounts.push({ accountId: account, items: liveMsgs })
              continue
            }
          }
          if (session === undefined || account === '*') continue
          const raw = asRecord(await session.send('query', { ...request.params, method: request.method, account }))
          if (raw !== undefined) accounts.push({ accountId: account, ...raw })
        } catch (_err: unknown) {
          // Conversation may belong to another account in this store.
        }
      }
      if (request.method === 'list_conversations' && accounts.length === 0) {
        return { accounts: verifiedQq.map(accountId => ({ accountId, items: [] })) }
      }
      if (session === undefined && accounts.length === 0 && (lastQqLiveSync === 'history-only' || lastQqLiveSync === 'onebot-needed')) {
        throw localizedUnavailable('native-runtime-missing')
      }
      return { accounts }
    },
    async health() {
      if (verifiedWechat.length === 0 && verifiedQq.length === 0 && lastQqLiveSync === undefined) await warmup()
      const qqAvailable = (verifiedQq.length > 0 && (platform !== 'win32' || lastQqLiveSync === 'history-only'))
        || lastQqLiveSync === 'active-onebot'
        || lastQqLiveSync === 'active-bridge'
        || lastQqLiveSync === 'bridge-ready-to-start'
        || lastQqLiveSync === 'stock-qq-conflict'
        || lastQqLiveSync === 'bridge-waiting-login'
      const wechatAvailable = verifiedWechat.some(canReadWechat)
      const ready = wechatAvailable || qqAvailable
      return {
        runtime: ready ? 'ready' : 'unavailable',
        sources: [
          ...(wechatAvailable ? [{ id: 'wechat-local', enabled: true, state: 'ready', error: null }] : []),
          ...(qqAvailable ? [{ id: 'qq-local', enabled: true, state: 'ready', error: null }] : []),
        ],
      }
    },
  }

  const onboardingFace: LocalWechatOnboardingFace = {
    async discover(signal: AbortSignal): Promise<LocalWechatSetupState> {
      signal.throwIfAborted()
      if (verifiedWechat.length === 0) await warmup()
      if (verifiedWechat.length === 0) return { status: 'unavailable', reason: 'no-local-account' }
      return {
        status: 'ready',
        candidates: verifiedWechat.map(id => ({ id, label: id })),
        ...(verifiedWechat[0] && canReadWechat(verifiedWechat[0]) ? { connected: verifiedWechat[0] } : {}),
      }
    },
    async connect(candidate: string, signal: AbortSignal): Promise<LocalWechatSetupState> {
      signal.throwIfAborted()
      if (verifiedWechat.length === 0) await warmup()
      if (!verifiedWechat.includes(candidate)) return { status: 'unavailable', reason: 'no-local-account' }
      if (!canReadWechat(candidate)) return { status: 'unavailable', reason: 'needs-supported-authorization' }
      return {
        status: 'ready',
        candidates: verifiedWechat.map(id => ({ id, label: id })),
        connected: candidate,
      }
    },
  }

  return {
    ...(windowsPreviews === undefined ? {} : { windowsPreviews }),
    discovered: () => ({
      wechatAccounts: [...verifiedWechat],
      qqAccounts: [...verifiedQq],
      ...(lastWechatLiveSync === undefined ? {} : { wechatLiveSync: lastWechatLiveSync }),
      ...(hostAppCache === undefined ? {} : { wechatHostApp: hostAppCache.name }),
      ...(lastQqLiveSync === undefined ? {} : { qqLiveSync: lastQqLiveSync }),
    }),
    warmup,
    runtime: () => (disposed ? undefined : runtimeFace),
    onboarding: () => (disposed ? undefined : onboardingFace),
    diagnoseWechatLive,
    runWechatLiveAction,
    diagnoseQqLive,
    runQqLiveAction,
    dispose: () => {
      disposed = true
      stopFdaWatcher()
      windowsPreviews?.dispose()
      snapshots.clear()
      inflightSnapshots.clear()
      sidecar?.close()
      sidecar = undefined
    },
  }
}

function mergeRuntimeWithFallback(
  primary: LocalMessageRuntimeFace,
  fallback: LocalMessageRuntimeFace,
  onboarding: LocalWechatOnboardingFace | undefined,
): LocalMessageRuntimeFace {
  const isReady = async (): Promise<boolean> => {
    try {
      const health = await primary.health()
      return health.runtime === 'ready'
    } catch (_err: unknown) {
      return false
    }
  }
  const select = async (): Promise<LocalMessageRuntimeFace> => (await isReady() ? primary : fallback)
  return {
    wechatAccounts: async () => {
      if (await isReady()) {
        const list = await primary.wechatAccounts()
        if (list.length > 0 || onboarding !== undefined) return list
      }
      return fallback.wechatAccounts()
    },
    wechatContacts: async (account, req) => (await select()).wechatContacts(account, req),
    wechatConversations: async (account, req) => (await select()).wechatConversations(account, req),
    wechatGroup: async (account, convId, req) => (await select()).wechatGroup(account, convId, req),
    wechatMessages: async (account, convId, req) => (await select()).wechatMessages(account, convId, req),
    wechatChangeMarker: async account => (await select()).wechatChangeMarker(account),
    call: async (req) => {
      if (await isReady()) {
        try {
          const out = await primary.call(req)
          if (unwrapRuntimeRows(out).length > 0) return out
        } catch (_err: unknown) {
          // Fall through to authorized local store when primary message runtime is disabled or unconfigured.
        }
      }
      return fallback.call(req)
    },
    health: async () => (await isReady() ? primary.health() : fallback.health()),
  }
}

function mergeOnboardingWithFallback(
  primary: LocalWechatOnboardingFace,
  fallback: LocalWechatOnboardingFace,
): LocalWechatOnboardingFace {
  return {
    async discover(signal) {
      const state = await primary.discover(signal)
      if (state.status === 'ready') return state
      if (state.reason === 'native-runtime-missing' || state.reason === 'provider-disabled') {
        const alt = await fallback.discover(signal)
        if (alt.status === 'ready') return alt
      }
      return state
    },
    async connect(candidate, signal) {
      const state = await primary.connect(candidate, signal)
      if (state.status === 'ready') return state
      if (
        state.reason === 'native-runtime-missing'
        || state.reason === 'provider-disabled'
        || (process.platform === 'win32' && state.reason === 'needs-supported-authorization')
      ) {
        const alt = await fallback.connect(candidate, signal)
        if (alt.status === 'ready') return alt
      }
      return state
    },
  }
}

/**
 * Read optional local message runtime and WeChat onboarding providers from a Host Cordis context, falling back to an
 * effect-scoped {@link AutoLocalMessageBridge} when the messages plugin is disabled or unconfigured.
 * @param ctx - Host Cordis context.
 * @param autoBridge - optional read-only fallback bridge owned by the plugin effect.
 * @returns resolved local runtime, onboarding, and discovered account snapshot.
 */
export function resolveLocalMessageHost(ctx: Context, autoBridge?: AutoLocalMessageBridge): LocalMessageHost {
  const getter = ctx as Context & { get(key: string): unknown }
  const ctxRuntime = asRuntime(getter.get('messageRuntime'))
  const ctxOnboarding = asOnboarding(getter.get('wechatFeedOnboarding'))
  const fallbackRuntime = autoBridge?.runtime()
  const fallbackOnboarding = autoBridge?.onboarding()
  const runtime = ctxRuntime !== undefined && fallbackRuntime !== undefined
    ? mergeRuntimeWithFallback(ctxRuntime, fallbackRuntime, ctxOnboarding)
    : (ctxRuntime ?? fallbackRuntime)
  const onboarding = ctxOnboarding !== undefined && fallbackOnboarding !== undefined
    ? mergeOnboardingWithFallback(ctxOnboarding, fallbackOnboarding)
    : (ctxOnboarding ?? fallbackOnboarding)
  return {
    ...(runtime === undefined ? {} : { runtime }),
    ...(onboarding === undefined ? {} : { onboarding }),
    ...(autoBridge === undefined ? {} : {
      ...(autoBridge.windowsPreviews === undefined ? {} : { windowsPreviews: autoBridge.windowsPreviews }),
      discovered: () => autoBridge.discovered(),
      diagnoseWechatLive: account => autoBridge.diagnoseWechatLive(account),
      runWechatLiveAction: (action, account) => autoBridge.runWechatLiveAction(action, account),
      diagnoseQqLive: account => autoBridge.diagnoseQqLive(account),
      runQqLiveAction: (action, account) => autoBridge.runQqLiveAction(action, account),
    }),
  }
}

const UNAVAILABLE_REASON: Readonly<Record<string, LocalText>> = {
  'native-runtime-missing': {
    en: 'The bundled local WeChat WCDB4 silent reader is not yet installed in this Orsus runtime. Use the Orsus desktop build with native message binaries, or switch to the WeChat Hook bridge tab at http://127.0.0.1:30001.',
    zh: '当前 Orsus 运行环境中尚未安装内置本地微信 WCDB4 静默读取组件。请使用内置消息组件的 Orsus 桌面版，或切换到「WeChat Hook 本地桥接」（http://127.0.0.1:30001）。',
  },
  'permission-required': {
    en: 'Orsus needs permission to read the local WeChat storage folder. Grant access in system settings and retry.',
    zh: 'Orsus 需要权限才能读取本地微信数据目录，请在系统设置中授权后重试。',
  },
  'no-local-account': {
    en: 'No local WeChat account database was found on this computer. Sign in to desktop WeChat first, or use the WeChat Hook bridge tab.',
    zh: '本机未检测到本地微信数据库。请先登录电脑版微信，或改用「WeChat Hook 本地桥接」方式连接。',
  },
  'needs-supported-authorization': {
    en: 'The local WeChat database requires saved read authorization before live reading can start. Click Authorize in the WeChat dialog or switch to WeChat Hook.',
    zh: '本地微信数据库尚未完成读取授权。请在微信连接弹窗中完成授权，或改用 WeChat Hook 本地桥接。',
  },
  'provider-disabled': {
    en: 'Local WeChat onboarding is unavailable in this runtime. Retry discovery or switch to the WeChat Hook bridge tab.',
    zh: '本地微信读取当前尚未就绪。请重试检测，或切换到「WeChat Hook 本地桥接」方式。',
  },
  'profile-read-only': {
    en: 'Current profile settings are read-only, so a new local WeChat database source cannot be written automatically.',
    zh: '当前配置为只读，无法自动写入本地微信数据源配置。',
  },
  'configured-not-connected': {
    en: 'Local WeChat source was configured, but the reader has not finished unlocking the databases yet. Retry in the WeChat dialog.',
    zh: '已配置本地微信数据源，但读取器尚未完成数据库解锁，请在微信连接弹窗中重试。',
  },
}

function localizedUnavailable(reason: string): IntegrationError {
  const local = UNAVAILABLE_REASON[reason] ?? {
    en: `Local WeChat database is unavailable (${reason}). Enter the database key in the WeChat dialog or switch to the WeChat Hook bridge tab (http://127.0.0.1:30001).`,
    zh: `本地微信数据库当前不可用（${reason}）。请在微信连接弹窗中输入密钥解锁，或切换到「WeChat Hook 本地桥接」（http://127.0.0.1:30001）。`,
  }
  return new IntegrationError(local.en, 'INTEGRATION_FAILED', { problem: 'unreachable', local })
}

function chooseAccount(names: readonly string[]): IntegrationError {
  const local = {
    en: `Several WeChat accounts are on this computer: ${names.join(', ')}. Choose one in the connection settings.`,
    zh: `本机有多个微信账号：${names.join('、')}。请在连接设置中选择一个。`,
  }
  return new IntegrationError(local.en, 'INTEGRATION_INVALID_INPUT', { local })
}

/**
 * Resolve an active authorized local WeChat account, auto-connecting a discovered local candidate when onboarding is available.
 * @param host - Host local message bridge.
 * @param requestedAccount - WeChat account id or candidate label; without it the computer must have one account only.
 * @param signal - cancellation signal.
 * @returns the active local WeChat account and runtime face.
 */
export async function resolveLocalWechatAccount(
  host: LocalMessageHost,
  requestedAccount: string | undefined,
  signal: AbortSignal,
): Promise<{ readonly runtime: LocalMessageRuntimeFace; readonly account: LocalWechatAccount }> {
  const { runtime, onboarding } = host
  if (runtime === undefined) {
    throw localizedUnavailable('provider-disabled')
  }
  const wanted = requestedAccount?.trim() ?? ''
  const pickAccount = (accounts: readonly LocalWechatAccount[]): LocalWechatAccount | undefined => {
    if (wanted !== '') {
      return accounts.find(item => item.accountId === wanted || item.sourceId === wanted)
    }
    if (accounts.length > 1) throw chooseAccount(accounts.map(item => item.accountId))
    return accounts[0]
  }
  let accounts: readonly LocalWechatAccount[] = []
  try {
    accounts = await runtime.wechatAccounts()
  } catch (error: unknown) {
    if (onboarding === undefined) {
      throw new IntegrationError(
        'Local WeChat database reader is not active. Enable it in Messages or switch to the WeChat Hook bridge.',
        'INTEGRATION_FAILED',
        {
          problem: 'unreachable',
          cause: error,
          ...(UNAVAILABLE_REASON['provider-disabled'] === undefined ? {} : { local: UNAVAILABLE_REASON['provider-disabled'] }),
        },
      )
    }
  }
  const existing = pickAccount(accounts)
  if (existing !== undefined) {
    if (existing.health.state === 'blocked' && (existing.health.lockedDatabases ?? 0) > 0) {
      throw localizedUnavailable('needs-supported-authorization')
    }
    return { runtime, account: existing }
  }
  if (onboarding !== undefined) {
    const discovered = await onboarding.discover(signal)
    if (discovered.status !== 'ready') throw localizedUnavailable(discovered.reason)
    if (wanted === '' && discovered.candidates.length > 1) throw chooseAccount(discovered.candidates.map(item => item.label))
    const candidate = wanted !== ''
      ? discovered.candidates.find(item => item.id === wanted || item.label === wanted)
      : discovered.candidates[0]
    if (candidate === undefined) throw localizedUnavailable('no-local-account')
    const connected = await onboarding.connect(candidate.id, signal)
    if (connected.status !== 'ready') throw localizedUnavailable(connected.reason)
    const refreshed = await runtime.wechatAccounts()
    const matched = refreshed.find(item =>
      item.accountId === candidate.label || item.accountId === wanted || item.sourceId === wanted,
    ) ?? pickAccount(refreshed)
    if (matched !== undefined) return { runtime, account: matched }
  }
  throw localizedUnavailable(accounts.length === 0 ? 'no-local-account' : 'configured-not-connected')
}

/**
 * Recognize the media label in a desktop summary when no attachment metadata is available.
 * @param body - message or preview text.
 * @returns normalized message category.
 */
export function inferStructuredMessageType(body: string): string {
  if (body.startsWith('[音视频通话') || body.startsWith('[语音/视频通话') || body.startsWith('[语音通话') || body.startsWith('[视频通话')) return 'voip'
  if (body.startsWith('[文件') || body.startsWith('[File]')) return 'file'
  if (body.startsWith('[动画表情') || body.startsWith('[贴纸')) return 'sticker'
  if (body.startsWith('[聊天记录')) return 'forward'
  if (body.startsWith('[小程序')) return 'miniprogram'
  if (body.startsWith('[音乐')) return 'music'
  if (body.startsWith('[群公告')) return 'announcement'
  if (body.startsWith('[投票')) return 'poll'
  if (body.startsWith('[屏幕共享')) return 'screen-share'
  if (body.startsWith('[引用')) return 'reply'
  if (body.startsWith('[拍一拍')) return 'pat'
  if (body.startsWith('[戳一戳')) return 'poke'
  if (body.startsWith('[礼物')) return 'gift'
  if (body.startsWith('[图片') || body.startsWith('[Photo]') || body.startsWith('[Image]')) return 'image'
  if (body.startsWith('[语音')) return 'audio'
  if (body.startsWith('[视频号')) return 'channel'
  if (body.startsWith('[视频')) return 'video'
  if (body.startsWith('[表情') || body.startsWith('[商城表情')) return 'sticker'
  if (body.startsWith('[位置') || body.startsWith('[实时位置共享')) return 'location'
  if (body.startsWith('[合并转发')) return 'forward'
  if (body.startsWith('[转账')) return 'transfer'
  if (body.startsWith('[红包')) return 'redpacket'
  if (body.startsWith('[名片')) return 'contact'
  if (body.startsWith('[系统消息')) return 'system'
  if (body.startsWith('[链接')) return 'link'
  return body !== '' ? 'text' : 'unknown'
}

/**
 * Format a captured local WeChat message including non-text attachments so no media, voice, or file message is blank.
 * @param msg - captured local WeChat message.
 * @returns non-empty display text and detected message type.
 */
export function formatLocalWechatMessage(msg: LocalWechatMessage): { readonly text: string; readonly messageType: string } {
  const parts: string[] = []
  const body = msg.text.trim()
  if (body !== '') parts.push(body)
  let primaryType = inferStructuredMessageType(body)
  for (const att of msg.attachments) {
    if (primaryType === 'unknown' || primaryType === 'text') primaryType = att.kind || 'attachment'
    const label = att.kind === 'image' ? '图片'
      : att.kind === 'audio' ? '语音'
        : att.kind === 'video' ? '视频'
          : att.kind === 'file' ? '文件'
            : att.kind
    const namePart = att.name !== null && att.name.trim() !== '' ? `: ${att.name.trim()}` : ''
    const statePart = att.state !== 'available' ? ` (${att.state})` : ''
    parts.push(`[${label}${namePart}${statePart}]`)
  }
  if (parts.length === 0) return { text: '[消息]', messageType: primaryType }
  return { text: parts.join(' '), messageType: primaryType }
}

/** Normalized local QQ conversation entry returned from `messageRuntime`. */
export interface LocalQqConversation {
  readonly id: string
  readonly name: string
  readonly kind: 'group' | 'friend' | 'device'
  readonly lastText?: string
  readonly lastAt?: string
}

/** Normalized local QQ message entry returned from `messageRuntime`. */
export type LocalQqMessage = {
  readonly id: string
  readonly conversationId: string
  readonly author: string
  readonly text: string
  readonly at: string
  readonly messageType: string
  /** File references supplied by this source, with no local paths or fabricated media IDs. */
  readonly attachments?: readonly {
    readonly mediaId?: string
    readonly kind: string
    readonly name: string | null
    readonly state: string
  }[]
  /** Set when the signed-in account wrote it. */
  readonly own?: boolean
}

/**
 * Unwrap list rows returned by either a direct query result (`items` / `conversations` / `messages`) or the
 * multi-account `NativeMessageService.call` envelope (`{ accounts: [{ accountId, items }] }`).
 * @param raw - raw runtime query payload.
 * @param requestedAccount - optional account filter applied when rows carry `accountId`.
 * @returns normalized list of record rows.
 */
export function unwrapRuntimeRows(raw: unknown, requestedAccount?: string): readonly Record<string, unknown>[] {
  const wanted = requestedAccount?.trim() ?? ''
  const matchesAccount = (accountId: unknown): boolean => {
    if (wanted === '') return true
    return typeof accountId !== 'string' || accountId === '' || accountId === wanted
  }
  const collectArray = (arr: readonly unknown[], wrapperAccount?: string): Record<string, unknown>[] => {
    const out: Record<string, unknown>[] = []
    for (const item of arr) {
      const row = asRecord(item)
      if (row === undefined) continue
      const acct = typeof row['accountId'] === 'string' && row['accountId'] !== '' ? row['accountId'] : wrapperAccount
      if (!matchesAccount(acct)) continue
      out.push(acct === undefined || row['accountId'] !== undefined ? row : { ...row, accountId: acct })
    }
    return out
  }
  if (Array.isArray(raw)) return collectArray(raw)
  const rec = asRecord(raw)
  if (rec === undefined) return []
  if (Array.isArray(rec['accounts'])) {
    const merged: Record<string, unknown>[] = []
    for (const acctRaw of rec['accounts']) {
      const acctRec = asRecord(acctRaw)
      if (acctRec === undefined) continue
      const acctId = typeof acctRec['accountId'] === 'string' ? acctRec['accountId'] : undefined
      if (!matchesAccount(acctId)) continue
      const inner = Array.isArray(acctRec['items']) ? acctRec['items']
        : Array.isArray(acctRec['conversations']) ? acctRec['conversations']
          : Array.isArray(acctRec['messages']) ? acctRec['messages']
            : []
      merged.push(...collectArray(inner, acctId))
    }
    return merged
  }
  const direct = Array.isArray(rec['items']) ? rec['items']
    : Array.isArray(rec['conversations']) ? rec['conversations']
      : Array.isArray(rec['messages']) ? rec['messages']
        : []
  return collectArray(direct)
}

/**
 * Query local QQ conversations captured by the message runtime's local QQ reader or provider.
 * @param host - Host local message bridge.
 * @param requestedAccount - optional QQ number filter.
 * @param limit - maximum rows to request.
 * @returns list of captured QQ conversations split by group/friend kind.
 */
export async function listLocalQqConversations(
  host: LocalMessageHost,
  requestedAccount: string | undefined,
  limit: number,
): Promise<readonly LocalQqConversation[]> {
  const { runtime } = host
  if (runtime === undefined) {
    throw new IntegrationError(
      'Local QQ reading is not ready yet. Install and sign in to desktop QQ, or connect through OneBot.',
      'INTEGRATION_FAILED',
      {
        problem: 'unreachable',
        local: {
          en: 'Local QQ reading is not ready yet. Install and sign in to desktop QQ, or connect through OneBot.',
          zh: '本机 QQ 读取尚未就绪。请先安装并登录桌面版 QQ，或改用 OneBot 连接。',
        },
      },
    )
  }
  const params: Record<string, unknown> = { limit: Math.min(Math.max(1, limit), 500) }
  if (requestedAccount?.trim()) params['account'] = requestedAccount.trim()
  const raw = await runtime.call({ role: 'query', method: 'list_conversations', params })
  const list = unwrapRuntimeRows(raw, requestedAccount)
  const out: LocalQqConversation[] = []
  for (const row of list) {
    const convId = typeof row['conversationId'] === 'string' ? row['conversationId']
      : typeof row['conversation'] === 'string' ? row['conversation']
        : ''
    if (!convId.startsWith('qq:')) continue
    const kind: 'group' | 'friend' | 'device' = convId.startsWith('qq:group:') ? 'group'
      : convId.startsWith('qq:device:') ? 'device'
        : 'friend'
    const name = typeof row['conversationName'] === 'string' && row['conversationName'].trim() !== ''
      ? row['conversationName'].trim()
      : typeof row['name'] === 'string' && row['name'].trim() !== ''
        ? row['name'].trim()
        : convId.replace(/^qq:(?:group|private|device):/u, '')
    const lastMsg = asRecord(row['lastMessage'])
    const lastText = typeof lastMsg?.['text'] === 'string' ? lastMsg['text']
      : typeof lastMsg?.['content'] === 'string' ? lastMsg['content'] : undefined
    const lastAt = chatTimestamp(lastMsg?.['occurredAt'] ?? row['lastMessageAt']) || undefined
    out.push({
      id: convId,
      name,
      kind,
      ...(lastText === undefined ? {} : { lastText }),
      ...(lastAt === undefined ? {} : { lastAt }),
    })
  }
  return out
}

/**
 * Query captured local QQ messages for one conversation from `messageRuntime`.
 * @param host - Host local message bridge.
 * @param conversationId - `qq:group:<id>`, `qq:private:<id>`, `group:<id>`, or `private:<id>`.
 * @param requestedAccount - optional QQ account number.
 * @param limit - maximum messages to return.
 * @returns normalized messages newest-first.
 */
export async function listLocalQqMessages(
  host: LocalMessageHost,
  conversationId: string,
  requestedAccount: string | undefined,
  limit: number,
): Promise<readonly LocalQqMessage[]> {
  const { runtime } = host
  if (runtime === undefined) {
    throw new IntegrationError('Local QQ database bridge is not active.', 'INTEGRATION_FAILED', { problem: 'unreachable' })
  }
  const normalizedConv = conversationId.startsWith('qq:')
    ? conversationId
    : conversationId.startsWith('group:')
      ? `qq:${conversationId}`
      : conversationId.startsWith('private:')
        ? `qq:${conversationId}`
        : `qq:private:${conversationId}`
  const params: Record<string, unknown> = {
    conversationId: normalizedConv,
    order: 'desc',
    limit: Math.min(Math.max(1, limit), 200),
  }
  if (requestedAccount?.trim()) params['account'] = requestedAccount.trim()
  const raw = await runtime.call({ role: 'query', method: 'get_messages', params })
  const list = unwrapRuntimeRows(raw, requestedAccount)
  const out: LocalQqMessage[] = []
  for (const row of list) {
    const id = typeof row['messageId'] === 'string' ? row['messageId']
      : typeof row['id'] === 'string' ? row['id'] : ''
    if (id === '') continue
    const senderName = typeof row['senderName'] === 'string' && row['senderName'].trim() !== ''
      ? row['senderName'].trim()
      : typeof row['senderId'] === 'string' ? row['senderId'] : 'QQ'
    const rawText = typeof row['text'] === 'string' ? row['text']
      : typeof row['content'] === 'string' ? row['content'] : ''
    const attachments = Array.isArray(row['attachments']) ? row['attachments'] : []
    const references: NonNullable<LocalQqMessage['attachments']>[number][] = []
    const parts = rawText.trim() !== '' ? [rawText.trim()] : []
    let messageType = inferStructuredMessageType(rawText.trim())
    for (const attRaw of attachments) {
      const att = asRecord(attRaw)
      if (att === undefined) continue
      const kind = typeof att['kind'] === 'string' ? att['kind'] : 'file'
      if (messageType === 'unknown' || messageType === 'text') messageType = kind
      const name = typeof att['name'] === 'string' && att['name'].trim() ? att['name'].trim() : null
      const mediaId = typeof att['mediaId'] === 'string' ? att['mediaId'] : ''
      const state = typeof att['state'] === 'string' && att['state'] ? att['state'] : 'unknown'
      references.push({ kind, name, state, ...(mediaId ? { mediaId } : {}) })
      parts.push(name ? `[${kind}: ${name}]` : `[${kind}]`)
    }
    const at = chatTimestamp(row['occurredAt'])
    out.push({
      id,
      conversationId: normalizedConv,
      author: senderName,
      text: parts.join(' ') || '[消息]',
      at,
      messageType,
      ...(references.length ? { attachments: references } : {}),
      ...(row['fromSelf'] === true ? { own: true } : {}),
    })
  }
  return out.sort((left, right) => right.at.localeCompare(left.at))
}
