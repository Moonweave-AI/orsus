/**
 * Cross-platform (Windows, macOS, Linux) silent NTQQ bridge discovery, user-private preparation, IPC transport
 * (Unix domain socket on macOS/Linux, Windows Named Pipe on Windows), and lifecycle helpers.
 * @module @moonweaveai/orsus-experimental-integration-apps/qq-silent-bridge
 */

import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, copyFile, link, lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Minimal async subprocess executor signature shared with `local-message-bridge`. */
export type BridgeExecRunner = (file: string, args: readonly string[]) => Promise<{ readonly stdout: string }>

/** Discovered stock desktop NTQQ installation on Windows, macOS, or Linux. */
export interface StockQqInstall {
  readonly platform: NodeJS.Platform
  /** Root directory of the installed NTQQ app (`.app` bundle on macOS, `QQNT` on Windows, `/opt/QQ` on Linux). */
  readonly rootDir: string
  /** Absolute path to the desktop QQ executable (`QQ`, `QQ.exe`, or `qq`). */
  readonly executablePath: string
  /** Absolute path to the directory containing `package.json` and `application.asar` / `wrapper.node`. */
  readonly appDir: string
  /** Original `main` entry declared in stock `package.json` (e.g. `./application.asar/app_launcher/index.js`). */
  readonly originalMain: string
  /** Relative path from `rootDir` to `appDir` (for reproducing versioned layouts such as Windows `versions/<ver>/resources/app`). */
  readonly appDirRelative: string
}

/** Verified user-private Orsus silent QQ bridge copy ready to launch and query over IPC. */
export interface PreparedQqBridge {
  readonly platform: NodeJS.Platform
  /** Root path of the prepared user-private bridge app (`.app` on macOS, `Orsus-QQ` directory on Windows/Linux). */
  readonly appPath: string
  /** Executable launched to run the silent bridge (`Contents/MacOS/QQ`, `QQ.exe`, or `qq`). */
  readonly executablePath: string
  /** Configured numeric QQ account id or `*` to adopt whichever account signs in to the bridge. */
  readonly account: string
  /** User-private Electron `userData` state directory owned exclusively by Orsus. */
  readonly stateDirectory: string
  /** IPC endpoint (`bridge.sock` on macOS/Linux, `\\.\pipe\orsus-qq-bridge-...` on Windows). */
  readonly ipcEndpoint: string
}

const MAX_QQ_BRIDGE_RESPONSE_BYTES = 4 * 1024 * 1024
const NUMERIC_QQ_ACCOUNT = /^[1-9][0-9]{4,15}$/u
const BRIDGE_ENTRY_NAME = 'orsus-probe.cjs'
const BRIDGE_CONFIG_NAME = 'orsus-bridge.json'
const LEGACY_CONFIG_NAME = 'cantilune-bridge.json'
const MACOS_BRIDGE_BUNDLE_ID = 'ai.moonweave.orsus.qqbridge'
const TENCENT_MACOS_CODESIGN_REQ = '=anchor apple generic and identifier "com.tencent.qq" and certificate leaf[subject.OU] = "FN2V63AD2J"'

const defaultExecRunner: BridgeExecRunner = async (file, args) => {
  const res = await execFileAsync(file, [...args], { encoding: 'utf8', timeout: 25_000, windowsHide: true })
  return { stdout: res.stdout }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/**
 * Determine whether an IPC endpoint string refers to a Windows Named Pipe.
 * @param endpoint - Unix socket path or Windows Named Pipe path.
 * @returns `true` when `endpoint` starts with `\\.\pipe\`.
 */
export function isWindowsNamedPipe(endpoint: string): boolean {
  return endpoint.startsWith('\\\\.\\pipe\\')
}

/**
 * Compute a deterministic, user-private Windows Named Pipe name bound to a bridge state directory.
 * @param stateDirectory - absolute state directory path for the QQ bridge.
 * @returns Windows Named Pipe path (`\\.\pipe\orsus-qq-bridge-<24-hex>`).
 */
export function windowsQqBridgePipe(stateDirectory: string): string {
  const digest = createHash('sha256').update(stateDirectory.toLowerCase()).digest('hex').slice(0, 24)
  return `\\\\.\\pipe\\orsus-qq-bridge-${digest}`
}

/**
 * Resolve the platform-native IPC endpoint for a bridge state directory.
 * @param stateDirectory - absolute bridge state directory.
 * @param platform - target operating system platform.
 * @returns Windows Named Pipe path on `win32`, or `<stateDirectory>/bridge.sock` on POSIX.
 */
export function qqBridgeIpcEndpoint(stateDirectory: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? windowsQqBridgePipe(stateDirectory) : join(stateDirectory, 'bridge.sock')
}

/**
 * Resolve all candidate user-private Orsus/Cantilune application data roots for a home directory across Windows,
 * macOS, and Linux.
 * @param osHome - user home directory path.
 * @param platform - target operating system platform.
 * @param env - environment map for `LOCALAPPDATA`, `APPDATA`, `XDG_DATA_HOME`, `XDG_CONFIG_HOME`.
 * @returns ordered, deduplicated list of candidate data root directories.
 */
export function candidateOrsusDataRoots(
  osHome: string,
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
): readonly string[] {
  const roots: string[] = []
  const push = (dir: string | undefined): void => {
    if (dir !== undefined && dir !== '' && !roots.includes(dir)) roots.push(dir)
  }
  push(env['ORSUS_DATA_DIR']?.trim())
  push(env['ORSUS_HOME']?.trim())
  if (platform === 'darwin') {
    push(join(osHome, 'Library', 'Application Support', 'Orsus'))
    push(join(osHome, 'Library', 'Application Support', 'Cantilune'))
  } else if (platform === 'win32') {
    const localAppData = env['LOCALAPPDATA']?.trim() || join(osHome, 'AppData', 'Local')
    const roamingAppData = env['APPDATA']?.trim() || join(osHome, 'AppData', 'Roaming')
    push(join(localAppData, 'Orsus'))
    push(join(localAppData, 'Cantilune'))
    push(join(roamingAppData, 'Orsus'))
    push(join(roamingAppData, 'Cantilune'))
  } else {
    const xdgData = env['XDG_DATA_HOME']?.trim() || join(osHome, '.local', 'share')
    const xdgConfig = env['XDG_CONFIG_HOME']?.trim() || join(osHome, '.config')
    push(join(xdgData, 'Orsus'))
    push(join(xdgData, 'Cantilune'))
    push(join(xdgConfig, 'Orsus'))
    push(join(xdgConfig, 'Cantilune'))
  }
  return roots
}

/**
 * Enumerate all candidate local silent QQ bridge IPC endpoints (Unix sockets on macOS/Linux, Named Pipes on Windows).
 * @param osHomes - candidate user home directories.
 * @param platform - target operating system platform.
 * @param env - environment map for OS data directories.
 * @returns ordered, deduplicated list of IPC endpoints to probe.
 */
export function discoverLiveQqBridgeEndpoints(
  osHomes: readonly string[],
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
): readonly string[] {
  const out = new Set<string>()
  for (const home of osHomes) {
    for (const root of candidateOrsusDataRoots(home, platform, env)) {
      const stateDir = join(root, 'qq-bridge-probe')
      out.add(qqBridgeIpcEndpoint(stateDir, platform))
    }
  }
  return [...out]
}

/**
 * Send one JSON-line request to a verified private local NTQQ bridge IPC endpoint (Unix domain socket on macOS/Linux
 * or Windows Named Pipe on Windows).
 * @param endpoint - Unix socket path inside a user-private (`0700`) directory, or Windows Named Pipe path.
 * @param payload - JSON request body (`method`, `account`, and optional parameters).
 * @param timeoutMs - IPC deadline in milliseconds.
 * @returns parsed `result` field from the bridge response envelope.
 */
export async function queryQqBridgeIpc(
  endpoint: string,
  payload: Readonly<Record<string, unknown>>,
  timeoutMs = 1200,
): Promise<unknown> {
  if (!isWindowsNamedPipe(endpoint)) {
    const dirStat = await lstat(dirname(endpoint))
    const uidMatches = process.getuid === undefined || dirStat.uid === process.getuid()
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || (dirStat.mode & 0o077) !== 0 || !uidMatches) {
      throw new Error('qq_bridge_private_directory_required')
    }
    const sockStat = await lstat(endpoint)
    if (!sockStat.isSocket()) throw new Error('qq_bridge_socket_missing')
  }
  return new Promise((resolve, reject) => {
    const socket = connect(endpoint)
    const chunks: Buffer[] = []
    let bytes = 0
    socket.setTimeout(timeoutMs, () => { socket.destroy(new Error('qq_bridge_timeout')) })
    socket.on('error', reject)
    socket.on('connect', () => { socket.write(`${JSON.stringify(payload)}\n`) })
    socket.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > MAX_QQ_BRIDGE_RESPONSE_BYTES) {
        socket.destroy(new Error('qq_bridge_response_limit'))
        return
      }
      chunks.push(chunk)
    })
    socket.on('end', () => {
      try {
        const reply = asRecord(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        if (reply === undefined) throw new Error('qq_bridge_invalid_reply')
        if ('error' in reply) throw new Error('qq_bridge_request_failed')
        resolve(reply['result'])
      } catch (err: unknown) {
        reject(err instanceof Error ? err : new Error('qq_bridge_invalid_reply'))
      } finally {
        socket.destroy()
      }
    })
  })
}

/**
 * Generate the self-contained CommonJS Electron entry (`orsus-probe.cjs`) that intercepts NTQQ's `wrapper.node`
 * session factory on Windows, macOS, and Linux, buffers live `onRecvMsg`/`onAddSendMsg` events, and serves
 * `status`, `login`, `openLogin`, `contacts`, `history`, `events`, and `ack` over Unix socket or Windows Named Pipe.
 * @param originalMain - original `main` entry from stock NTQQ's `package.json`.
 * @returns CommonJS source code to write into `orsus-probe.cjs`.
 */
export function buildCrossPlatformQqProbeScript(originalMain: string): string {
  const safeMain = JSON.stringify(originalMain)
  return `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { app } = require('electron');

const bootstrap = process.env.ORSUS_QQ_PROBE && process.env.ORSUS_QQ_ACCOUNT ? undefined
  : JSON.parse(fs.readFileSync(path.join(__dirname, '${BRIDGE_CONFIG_NAME}'), 'utf8'));
const state = process.env.ORSUS_QQ_PROBE || bootstrap?.stateDirectory;
const configuredAccount = process.env.ORSUS_QQ_ACCOUNT || bootstrap?.account || '*';
const isWin = process.platform === 'win32';
const validAccount = configuredAccount === '*' || /^[0-9]+$/.test(configuredAccount);
if (typeof state !== 'string' || !path.isAbsolute(state) || typeof configuredAccount !== 'string' || !validAccount) {
  throw new Error('Invalid Orsus QQ bridge configuration');
}
fs.mkdirSync(state, { recursive: true, ...(isWin ? {} : { mode: 0o700 }) });
if (!isWin) {
  const stateInfo = fs.lstatSync(state);
  if (!stateInfo.isDirectory() || stateInfo.isSymbolicLink() || (stateInfo.mode & 0o077) !== 0
    || (typeof process.getuid === 'function' && stateInfo.uid !== process.getuid())) {
    throw new Error('Orsus QQ bridge requires a private state directory');
  }
}
app.setPath('userData', state);
const mark = event => {
  try {
    fs.appendFileSync(path.join(state, 'startup.log'), event + '\\n', isWin ? undefined : { mode: 0o600 });
  } catch (_err) {}
};

function facade(value, read) {
  const target = typeof value === 'function' ? (() => {}).bind(null) : {};
  return new Proxy(target, {
    get: (_, key) => read(key),
    has: (_, key) => Reflect.has(value, key),
    ownKeys: () => Reflect.ownKeys(value),
    getOwnPropertyDescriptor: (_, key) => {
      const d = Reflect.getOwnPropertyDescriptor(value, key);
      return d && { ...d, configurable: true };
    },
    getPrototypeOf: () => Reflect.getPrototypeOf(value),
  });
}

const seen = new WeakMap();
let activeSession;
let loginService;
let loginAttempt;
let sessionAccount;
let epoch = crypto.randomUUID();
let faults = 0;
let bufferedBytes = 0;
let nextEvent = 0;
const events = [];

function snapshotMedia(element) {
  const value = element.elementType === 2 ? element.picElement : element.elementType === 3 ? element.fileElement
    : element.elementType === 4 ? element.pttElement : element.elementType === 5 ? element.videoElement : undefined;
  if (!value) return undefined;
  return {
    kind: element.elementType === 2 ? 'image' : element.elementType === 3 ? 'file' : element.elementType === 4 ? 'audio' : 'video',
    path: element.elementType === 2 ? value.sourcePath || value.filePath : value.filePath || value.sourcePath,
    name: value.fileName, size: value.fileSize,
    md5: value.md5HexStr || value.fileMd5 || value.videoMd5,
    width: value.picWidth || value.fileWidth, height: value.picHeight || value.fileHeight,
    duration: value.duration || value.fileTime,
    summary: value.summary,
    transcript: value.text,
  };
}

function snapshotMessage(message) {
  return {
    chatType: message.chatType, sendStatus: message.sendStatus,
    sendNickName: message.sendNickName, sendRemarkName: message.sendRemarkName, sendMemberName: message.sendMemberName,
    peerName: message.peerName,
    peerUid: message.peerUid, senderUin: message.senderUin, senderUid: message.senderUid,
    msgSeq: message.msgSeq, msgId: message.msgId, msgTime: message.msgTime,
    elements: (Array.isArray(message.elements) ? message.elements : []).map(element => ({
      elementType: element.elementType, elementId: element.elementId, media: snapshotMedia(element),
      textElement: element.textElement && {
        content: element.textElement.content, atType: element.textElement.atType,
        atUid: element.textElement.atUid, atNtUid: element.textElement.atNtUid, atNtName: element.textElement.atNtName,
      },
      faceElement: element.faceElement && {
        faceIndex: element.faceElement.faceIndex, faceText: element.faceElement.faceText, faceType: element.faceElement.faceType,
      },
      replyElement: element.replyElement && {
        replayMsgSeq: element.replyElement.replayMsgSeq, replayMsgId: element.replyElement.replayMsgId,
        senderUid: element.replyElement.senderUid, senderUidStr: element.replyElement.senderUidStr,
        sourceMsgText: element.replyElement.sourceMsgText,
        sourceMsgTextElems: Array.isArray(element.replyElement.sourceMsgTextElems)
          ? element.replyElement.sourceMsgTextElems.map(e => e && e.textElemContent).filter(Boolean)
          : undefined,
      },
      grayTipElement: element.grayTipElement && {
        subElementType: element.grayTipElement.subElementType,
        revokeElement: element.grayTipElement.revokeElement,
        pokeElement: element.grayTipElement.pokeElement,
        jsonGrayTipElement: element.grayTipElement.jsonGrayTipElement && {
          recentAbstract: element.grayTipElement.jsonGrayTipElement.recentAbstract,
          xmlToJsonParam: element.grayTipElement.jsonGrayTipElement.xmlToJsonParam,
        },
        xmlElement: element.grayTipElement.xmlElement && { content: element.grayTipElement.xmlElement.content },
      },
      arkElement: element.arkElement && { bytesData: element.arkElement.bytesData },
      marketFaceElement: element.marketFaceElement && {
        faceName: element.marketFaceElement.faceName, emojiId: element.marketFaceElement.emojiId,
      },
      multiForwardMsgElement: element.multiForwardMsgElement && {
        resId: element.multiForwardMsgElement.resId, fileName: element.multiForwardMsgElement.fileName,
        xmlContent: element.multiForwardMsgElement.xmlContent,
      },
      avRecordElement: element.avRecordElement && {
        text: element.avRecordElement.text, time: element.avRecordElement.time, type: element.avRecordElement.type,
      },
    })),
  };
}

function accountAllowed(requested) {
  if (requested === '*' || configuredAccount === '*') return true;
  if (sessionAccount && requested === sessionAccount) return true;
  return requested === configuredAccount;
}

const ipcEndpoint = typeof bootstrap?.ipcEndpoint === 'string' && bootstrap.ipcEndpoint !== ''
  ? bootstrap.ipcEndpoint
  : (isWin
    ? '\\\\\\\\.\\\\pipe\\\\orsus-qq-bridge-' + crypto.createHash('sha256').update(state.toLowerCase()).digest('hex').slice(0, 24)
    : path.join(state, 'bridge.sock'));

if (!isWin && !ipcEndpoint.startsWith('\\\\\\\\.\\\\pipe\\\\')) {
  try { fs.unlinkSync(ipcEndpoint); } catch (_err) {}
}

const server = net.createServer(socket => {
  let pending = '';
  socket.setTimeout(15000, () => socket.destroy());
  socket.on('error', () => {});
  socket.on('data', chunk => {
    pending += chunk.toString('utf8');
    if (pending.length > 65536) { socket.destroy(); return; }
    const newline = pending.indexOf('\\n');
    if (newline < 0) return;
    socket.pause();
    Promise.resolve().then(async () => {
      const request = JSON.parse(pending.slice(0, newline));
      if (request.method === 'login') {
        const target = request.account && request.account !== '*' ? request.account : configuredAccount;
        if (!loginService || target === '*' || !accountAllowed(target)) throw new Error('login_not_authorized');
        if (!loginAttempt) {
          loginAttempt = Promise.resolve().then(() => loginService.quickLoginWithUin(target));
          void loginAttempt.catch(() => { mark('quick-login-failed'); });
        }
        return { requested: true };
      }
      if (request.method === 'openLogin') {
        if (!accountAllowed(request.account)) throw new Error('account_mismatch');
        for (const win of require('electron').BrowserWindow.getAllWindows()) { win.show(); win.focus(); }
        return { opened: true };
      }
      if (request.method === 'status') {
        if (!accountAllowed(request.account)) throw new Error('account_mismatch');
        return { ready: Boolean(activeSession && sessionAccount), loginReady: Boolean(loginService), events: events.length, account: sessionAccount, epoch, faults };
      }
      if (!activeSession || !sessionAccount) throw new Error('session_unavailable');
      if (request.account !== '*' && request.account !== sessionAccount) throw new Error('account_mismatch');
      if ((request.method === 'ack' || request.method === 'events') && request.epoch !== undefined && request.epoch !== epoch) throw new Error('stale_event_epoch');
      if (request.method === 'ack') {
        if (!Number.isSafeInteger(request.cursor) || request.cursor < 0 || request.cursor > nextEvent) throw new Error('invalid_cursor');
        while (events.length && events[0].id <= request.cursor) bufferedBytes -= events.shift().bytes;
        return { acknowledged: true };
      }
      if (request.method === 'events') {
        if (!Number.isSafeInteger(request.after) || request.after < 0) throw new Error('invalid_cursor');
        return events.filter(e => e.id > request.after).slice(0, 100);
      }
      if (request.method === 'contacts') {
        const session = activeSession;
        const requestEpoch = epoch;
        const response = await session.getRecentContactService().getRecentContactListSnapShot(100);
        if (session !== activeSession || requestEpoch !== epoch) throw new Error('stale_session');
        return response;
      }
      if (request.method === 'history') {
        const peer = request.peer;
        if (!peer || ![1, 2, 8].includes(peer.chatType) || typeof peer.peerUid !== 'string' || typeof request.before !== 'string') {
          throw new Error('invalid_request');
        }
        const session = activeSession;
        const requestEpoch = epoch;
        const msgService = session.getMsgService();
        const targetPeer = { ...peer, privilegeFlag: 0 };
        let response;
        if (request.before === '0' && typeof msgService.getAioFirstViewLatestMsgs === 'function') {
          try {
            response = await msgService.getAioFirstViewLatestMsgs(targetPeer, 20);
          } catch (_err) {}
        }
        if ((!response || !Array.isArray(response.msgList) || response.msgList.length === 0)
          && typeof msgService.getMsgsIncludeSelf === 'function') {
          try {
            response = await msgService.getMsgsIncludeSelf(targetPeer, request.before, 20, true);
          } catch (_err) {}
        }
        if (!response || !Array.isArray(response.msgList)) {
          response = await msgService.getMsgs(targetPeer, request.before, 20, true);
        }
        if (session !== activeSession || requestEpoch !== epoch) throw new Error('stale_session');
        return { result: response.result, msgList: (response.msgList || []).map(snapshotMessage) };
      }
      throw new Error('unsupported_method');
    }).then(
      result => socket.end(JSON.stringify({ result }) + '\\n'),
      () => socket.end(JSON.stringify({ error: 'request_failed' }) + '\\n'),
    );
  });
});
server.on('error', () => mark('bridge-socket-failed'));
server.listen(ipcEndpoint, () => {
  if (!isWin && !ipcEndpoint.startsWith('\\\\\\\\.\\\\pipe\\\\')) {
    try { fs.chmodSync(ipcEndpoint, 0o600); } catch (_err) {}
  }
  mark('bridge-socket-ready');
});
app.on('will-quit', () => server.close());

function capture(session) {
  if (!session) return session;
  if (seen.has(session)) return seen.get(session);
  if (activeSession) epoch = crypto.randomUUID();
  activeSession = session;
  mark('session-acquired');
  const timer = setInterval(() => {
    let service;
    try { service = session.getMsgService(); } catch (_err) { return; }
    if (!service) return;
    const listener = new Proxy({}, {
      get: (_, key) => (...args) => {
        if (session !== activeSession) return;
        if (key === 'onRecvMsg' || key === 'onAddSendMsg' || key === 'onMsgInfoListUpdate') {
          const messages = Array.isArray(args[0]) ? args[0] : [args[0]];
          for (const message of messages) {
            if (!message) continue;
            if (events.length >= 10000) { faults++; mark('event-buffer-full'); break; }
            try {
              const snapshot = snapshotMessage(message);
              const bytes = Buffer.byteLength(JSON.stringify(snapshot));
              if (bytes > 131072 || bufferedBytes + bytes > 16777216) throw new Error('event-buffer-limit');
              events.push({ id: ++nextEvent, message: snapshot, bytes });
              bufferedBytes += bytes;
            } catch (_err) { faults++; mark('message-snapshot-failed'); }
          }
        }
      },
    });
    try {
      service.addKernelMsgListener(listener);
      clearInterval(timer);
      mark('message-listener-registered');
    } catch (_err) {
      mark('message-listener-failed');
    }
  }, 500);
  const methods = new Map();
  const wrapped = facade(session, key => {
    const method = Reflect.get(session, key, session);
    if (typeof method !== 'function') return method;
    if (!methods.has(key)) methods.set(key, (...args) => {
      if (key === 'init' && session === activeSession) {
        if (!args[0] || typeof args[0].selfUin !== 'string') throw new Error('missing_session_identity');
        if (sessionAccount !== undefined && sessionAccount !== args[0].selfUin) {
          events.length = 0; nextEvent = 0; faults = 0; bufferedBytes = 0;
          epoch = crypto.randomUUID();
        }
        sessionAccount = args[0].selfUin;
      }
      return Reflect.apply(method, session, args);
    });
    return methods.get(key);
  });
  seen.set(session, wrapped);
  return wrapped;
}

mark('entry');
const loadNative = process.dlopen;
process.dlopen = function(module, filename, ...flags) {
  const result = Reflect.apply(loadNative, this, [module, filename, ...flags]);
  if (typeof filename !== 'string' || path.basename(filename).toLowerCase() !== 'wrapper.node') return result;
  process.dlopen = loadNative;
  const original = module.exports;
  if (original?.NodeIKernelLoginService?.get) loginService = original.NodeIKernelLoginService.get();
  const factory = original?.NodeIQQNTWrapperSession;
  if (!factory) return result;
  const methods = new Map();
  const wrappedFactory = facade(factory, key => {
    const value = Reflect.get(factory, key, factory);
    if (typeof value !== 'function') return value;
    if (!methods.has(key)) methods.set(key, (...args) => {
      const session = Reflect.apply(value, factory, args);
      return key === 'create' || key === 'getNTWrapperSession' ? capture(session) : session;
    });
    return methods.get(key);
  });
  module.exports = facade(original, key => key === 'NodeIQQNTWrapperSession' ? wrappedFactory : Reflect.get(original, key, original));
  mark('session-interceptor-installed');
  return result;
};

require(${safeMain});
`
}

async function readAppMainEntry(appDir: string): Promise<string | undefined> {
  try {
    const raw = await readFile(join(appDir, 'package.json'), 'utf8')
    const pkg = asRecord(JSON.parse(raw))
    const main = typeof pkg?.['main'] === 'string' ? pkg['main'].trim() : ''
    if (main === '' || main.includes(BRIDGE_ENTRY_NAME)) return undefined
    return main
  } catch (_err: unknown) {
    return undefined
  }
}

async function resolveNtqqAppDir(rootDir: string, platform: NodeJS.Platform): Promise<{
  readonly appDir: string
  readonly appDirRelative: string
  readonly originalMain: string
} | undefined> {
  if (platform === 'darwin') {
    const rel = join('Contents', 'Resources', 'app')
    const appDir = join(rootDir, rel)
    const main = await readAppMainEntry(appDir)
    return main === undefined ? undefined : { appDir, appDirRelative: rel, originalMain: main }
  }
  const directRel = join('resources', 'app')
  const directMain = await readAppMainEntry(join(rootDir, directRel))
  if (directMain !== undefined) {
    return { appDir: join(rootDir, directRel), appDirRelative: directRel, originalMain: directMain }
  }
  // Windows NTQQ 9.9.x stores app payloads under versions/<version>/resources/app.
  try {
    const versionsDir = join(rootDir, 'versions')
    const versions = (await readdir(versionsDir, { withFileTypes: true }))
      .filter(d => d.isDirectory())
      .map(d => d.name)
      .sort()
      .reverse()
    for (const ver of versions) {
      const rel = join('versions', ver, 'resources', 'app')
      const appDir = join(rootDir, rel)
      const main = await readAppMainEntry(appDir)
      if (main !== undefined) return { appDir, appDirRelative: rel, originalMain: main }
    }
  } catch (_err: unknown) {
    // No versioned subdirectory present.
  }
  return undefined
}

/**
 * Discover local Windows QQ UINs from `%USERPROFILE%\Documents\Tencent Files\<uin>\nt_qq\nt_db`.
 * @param osHomes - candidate user home directories.
 * @param env - environment map for `USERPROFILE`.
 * @returns deduplicated numeric QQ UINs discovered on disk.
 */
export async function discoverLocalWindowsQqUins(
  osHomes: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<readonly string[]> {
  const found = new Set<string>()
  const bases = new Set<string>()
  const userProfile = env['USERPROFILE']?.trim()
  if (userProfile) bases.add(join(userProfile, 'Documents', 'Tencent Files'))
  for (const home of osHomes) bases.add(join(home, 'Documents', 'Tencent Files'))
  for (const base of bases) {
    let entries
    try {
      entries = await readdir(base, { withFileTypes: true })
    } catch (_err: unknown) {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !NUMERIC_QQ_ACCOUNT.test(entry.name)) continue
      try {
        const ntDb = await lstat(join(base, entry.name, 'nt_qq', 'nt_db'))
        if (ntDb.isDirectory()) found.add(entry.name)
      } catch (_err: unknown) {
        // Not an NTQQ database folder.
      }
    }
  }
  return [...found]
}

async function discoverWindowsQqRootsFromSystem(runExec: BridgeExecRunner): Promise<readonly string[]> {
  const roots: string[] = []
  const pushDir = (raw: string | undefined): void => {
    if (!raw) return
    const cleaned = raw.trim().replace(/^"+|"+$/gu, '').replace(/,0$/u, '')
    if (cleaned === '') return
    const dir = /\.exe$/iu.test(cleaned) ? dirname(cleaned) : cleaned
    if (dir !== '' && !roots.includes(dir)) roots.push(dir)
  }
  try {
    const procOut = await runExec('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      "Get-Process QQ -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -notlike '*Orsus-QQ*' } | Select-Object -First 1 -ExpandProperty Path",
    ])
    pushDir(procOut.stdout)
  } catch (_err: unknown) {
    // QQ.exe not running.
  }
  try {
    const regOut = await runExec('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      "$keys = @('HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\QQ','HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\QQ','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\QQ'); foreach ($k in $keys) { if (Test-Path $k) { $p = Get-ItemProperty $k; if ($p.InstallLocation) { Write-Output $p.InstallLocation }; if ($p.DisplayIcon) { Write-Output $p.DisplayIcon }; if ($p.UninstallString) { Write-Output $p.UninstallString } } }",
    ])
    for (const line of regOut.stdout.split(/\r?\n/u)) pushDir(line)
  } catch (_err: unknown) {
    // Registry lookup unavailable.
  }
  return roots
}

/**
 * Locate the stock desktop NTQQ installation on Windows, macOS, or Linux.
 * @param options - platform, environment map, and optional candidate root overrides for tests.
 * @returns discovered {@link StockQqInstall}, or `undefined` when stock NTQQ is not installed.
 */
export async function discoverStockQqInstall(options?: {
  readonly platform?: NodeJS.Platform | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly candidateRoots?: readonly string[] | undefined
  readonly runExec?: BridgeExecRunner | undefined
}): Promise<StockQqInstall | undefined> {
  const platform = options?.platform ?? process.platform
  const env = options?.env ?? process.env
  const runExec = options?.runExec ?? defaultExecRunner
  const roots: string[] = []
  const pushRoot = (dir: string | undefined): void => {
    if (dir !== undefined && dir !== '' && !roots.includes(dir)) roots.push(dir)
  }
  if (options?.candidateRoots !== undefined) {
    for (const dir of options.candidateRoots) pushRoot(dir)
  } else if (platform === 'darwin') {
    pushRoot('/Applications/QQ.app')
  } else if (platform === 'win32') {
    for (const dir of await discoverWindowsQqRootsFromSystem(runExec)) pushRoot(dir)
    const pf = env['ProgramFiles']?.trim()
    const pf86 = env['ProgramFiles(x86)']?.trim()
    const localAppData = env['LOCALAPPDATA']?.trim()
    pushRoot('C:\\WorkApp\\QQ')
    if (pf) pushRoot(join(pf, 'Tencent', 'QQNT'))
    if (pf86) pushRoot(join(pf86, 'Tencent', 'QQNT'))
    if (localAppData) {
      pushRoot(join(localAppData, 'Programs', 'QQ'))
      pushRoot(join(localAppData, 'Programs', 'QQNT'))
      pushRoot(join(localAppData, 'Tencent', 'QQNT'))
      pushRoot(join(localAppData, 'QQNT'))
    }
  } else {
    for (const dir of ['/opt/QQ', '/usr/lib/linuxqq', '/usr/share/linuxqq', '/opt/qq']) pushRoot(dir)
  }

  for (const rootDir of roots) {
    const executablePath = platform === 'darwin'
      ? join(rootDir, 'Contents', 'MacOS', 'QQ')
      : platform === 'win32'
        ? join(rootDir, 'QQ.exe')
        : join(rootDir, 'qq')
    try {
      const st = await lstat(executablePath)
      if (!st.isFile()) continue
    } catch (_err: unknown) {
      continue
    }
    const resolved = await resolveNtqqAppDir(rootDir, platform)
    if (resolved !== undefined) {
      return {
        platform,
        rootDir,
        executablePath,
        appDir: resolved.appDir,
        appDirRelative: resolved.appDirRelative,
        originalMain: resolved.originalMain,
      }
    }
  }
  return undefined
}

async function findBridgeConfigInsideApp(appPath: string, platform: NodeJS.Platform): Promise<{
  readonly configPath: string
  readonly executablePath: string
  readonly account: string
  readonly stateDirectory: string
  readonly ipcEndpoint: string
} | undefined> {
  const executablePath = platform === 'darwin'
    ? join(appPath, 'Contents', 'MacOS', 'QQ')
    : platform === 'win32'
      ? join(appPath, 'QQ.exe')
      : join(appPath, 'qq')

  const configDirs: string[] = platform === 'darwin'
    ? [join(appPath, 'Contents', 'Resources', 'app')]
    : [join(appPath, 'resources', 'app')]
  if (platform === 'win32') {
    try {
      const verDir = join(appPath, 'versions')
      const versions = (await readdir(verDir, { withFileTypes: true }))
        .filter(d => d.isDirectory())
        .map(d => d.name)
        .sort()
        .reverse()
      for (const ver of versions) configDirs.push(join(verDir, ver, 'resources', 'app'))
    } catch (_err: unknown) {
      // No versions directory in prepared app.
    }
  }

  for (const dir of configDirs) {
    for (const cfgName of [BRIDGE_CONFIG_NAME, LEGACY_CONFIG_NAME]) {
      const configPath = join(dir, cfgName)
      let rawCfg: string
      try {
        rawCfg = await readFile(configPath, 'utf8')
      } catch (_err: unknown) {
        continue
      }
      const cfg = asRecord(JSON.parse(rawCfg))
      const rawAccount = typeof cfg?.['account'] === 'string' ? cfg['account'].trim() : ''
      const account = rawAccount === '*' || NUMERIC_QQ_ACCOUNT.test(rawAccount) ? rawAccount : ''
      const stateDirectory = typeof cfg?.['stateDirectory'] === 'string' && cfg['stateDirectory'].trim() !== ''
        ? cfg['stateDirectory'].trim()
        : ''
      if (account === '' || stateDirectory === '') continue
      const ipcEndpoint = typeof cfg?.['ipcEndpoint'] === 'string' && cfg['ipcEndpoint'].trim() !== ''
        ? cfg['ipcEndpoint'].trim()
        : qqBridgeIpcEndpoint(stateDirectory, platform)
      return { configPath, executablePath, account, stateDirectory, ipcEndpoint }
    }
  }
  return undefined
}

/**
 * Locate an already-prepared user-private `Orsus-QQ` (or legacy `Cantilune-QQ`) silent bridge copy on Windows, macOS,
 * or Linux.
 * @param options - candidate homes, platform, environment, command runner, and mtime verification cache.
 * @returns verified {@link PreparedQqBridge}, or `undefined` if none is prepared yet.
 */
export async function findPreparedQqBridge(options: {
  readonly osHomes: readonly string[]
  readonly platform?: NodeJS.Platform | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly runExec?: BridgeExecRunner | undefined
  readonly verifiedCache?: Map<string, number> | undefined
}): Promise<PreparedQqBridge | undefined> {
  const platform = options.platform ?? process.platform
  if (platform === 'win32') return undefined
  const env = options.env ?? process.env
  const runExec = options.runExec ?? defaultExecRunner
  const verifiedCache = options.verifiedCache
  const uid = process.getuid?.()

  const candidatePaths: string[] = []
  for (const home of options.osHomes) {
    if (platform === 'darwin') {
      candidatePaths.push(join(home, 'Applications', 'Orsus-QQ.app'))
      candidatePaths.push(join(home, 'Applications', 'Cantilune-QQ.app'))
    } else {
      for (const root of candidateOrsusDataRoots(home, platform, env)) {
        candidatePaths.push(join(root, 'Orsus-QQ'))
      }
    }
  }

  for (const appPath of new Set(candidatePaths)) {
    let appStat
    try {
      appStat = await lstat(appPath)
    } catch (_err: unknown) {
      continue
    }
    if (!appStat.isDirectory() || appStat.isSymbolicLink()) continue
    if (uid !== undefined && appStat.uid !== uid) continue
    const found = await findBridgeConfigInsideApp(appPath, platform)
    if (found === undefined) continue
    if (platform === 'darwin') {
      if (verifiedCache?.get(appPath) !== appStat.mtimeMs) {
        try {
          await runExec('/usr/bin/codesign', ['--verify', '--strict', appPath])
          verifiedCache?.set(appPath, appStat.mtimeMs)
        } catch (_err: unknown) {
          continue
        }
      }
    } else {
      try {
        const exeStat = await lstat(found.executablePath)
        if (!exeStat.isFile() && !exeStat.isSymbolicLink()) continue
      } catch (_err: unknown) {
        continue
      }
    }
    return {
      platform,
      appPath,
      executablePath: found.executablePath,
      account: found.account,
      stateDirectory: found.stateDirectory,
      ipcEndpoint: found.ipcEndpoint,
    }
  }
  return undefined
}

async function linkOrCopyEntry(sourcePath: string, destPath: string, isDir: boolean, platform: NodeJS.Platform): Promise<void> {
  if (platform === 'win32') {
    if (isDir) {
      await symlink(sourcePath, destPath, 'junction')
      return
    }
    try {
      await link(sourcePath, destPath)
    } catch (_err: unknown) {
      await copyFile(sourcePath, destPath)
    }
    return
  }
  await symlink(sourcePath, destPath)
}

async function prepareShadowedAppDir(
  sourceAppDir: string,
  destAppDir: string,
  originalMain: string,
  account: string,
  stateDirectory: string,
  ipcEndpoint: string,
  platform: NodeJS.Platform,
): Promise<void> {
  await mkdir(destAppDir, { recursive: true, ...(platform === 'win32' ? {} : { mode: 0o700 }) })
  const entries = await readdir(sourceAppDir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name === 'package.json' || entry.name === BRIDGE_ENTRY_NAME || entry.name === BRIDGE_CONFIG_NAME) continue
    await linkOrCopyEntry(join(sourceAppDir, entry.name), join(destAppDir, entry.name), entry.isDirectory(), platform)
  }
  const pkgRaw = await readFile(join(sourceAppDir, 'package.json'), 'utf8')
  const pkg = asRecord(JSON.parse(pkgRaw)) ?? {}
  const patchedPkg = { ...pkg, main: `./${BRIDGE_ENTRY_NAME}` }
  await writeFile(join(destAppDir, 'package.json'), `${JSON.stringify(patchedPkg, null, 2)}\n`, 'utf8')
  await writeFile(join(destAppDir, BRIDGE_ENTRY_NAME), buildCrossPlatformQqProbeScript(originalMain), 'utf8')
  const bootstrapJson = `${JSON.stringify({ account, stateDirectory, ipcEndpoint })}\n`
  await writeFile(join(destAppDir, BRIDGE_CONFIG_NAME), bootstrapJson, {
    encoding: 'utf8',
    ...(platform === 'win32' ? {} : { mode: 0o600 }),
  })
}

async function preparePosixOrWindowsShadowTree(
  sourceDir: string,
  destDir: string,
  targetSegments: readonly string[],
  platform: NodeJS.Platform,
): Promise<void> {
  await mkdir(destDir, { recursive: true, ...(platform === 'win32' ? {} : { mode: 0o700 }) })
  const [head, ...rest] = targetSegments
  const entries = await readdir(sourceDir, { withFileTypes: true })
  for (const entry of entries) {
    const src = join(sourceDir, entry.name)
    const dst = join(destDir, entry.name)
    if (entry.name === head && entry.isDirectory()) {
      if (rest.length > 0) {
        await preparePosixOrWindowsShadowTree(src, dst, rest, platform)
      }
      continue
    }
    await linkOrCopyEntry(src, dst, entry.isDirectory(), platform)
  }
}

/**
 * Prepare a user-private silent `Orsus-QQ` bridge copy from stock NTQQ without modifying the stock installation or
 * requiring Administrator/root privileges on Windows, macOS, or Linux.
 * @param options - home directory, account id (or `*`), platform, environment, stock install override, and exec runner.
 * @returns prepared {@link PreparedQqBridge}, or `undefined` when stock NTQQ is absent or preparation fails.
 */
export async function prepareCrossPlatformQqBridge(options: {
  readonly ownerHome: string
  readonly account?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly stockInstall?: StockQqInstall | undefined
  readonly runExec?: BridgeExecRunner | undefined
}): Promise<PreparedQqBridge | undefined> {
  const platform = options.platform ?? process.platform
  if (platform === 'win32') return undefined
  const env = options.env ?? process.env
  const runExec = options.runExec ?? defaultExecRunner
  const rawAccount = options.account?.trim() ?? ''
  const account = NUMERIC_QQ_ACCOUNT.test(rawAccount) ? rawAccount : '*'
  const stock = options.stockInstall ?? await discoverStockQqInstall({ platform, env })
  if (stock === undefined) return undefined

  const dataRoot = candidateOrsusDataRoots(options.ownerHome, platform, env)[0]
  if (dataRoot === undefined) return undefined
  const stateDirectory = join(dataRoot, 'qq-bridge-probe')
  const ipcEndpoint = qqBridgeIpcEndpoint(stateDirectory, platform)
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 })

  if (platform === 'darwin') {
    const appsDir = join(options.ownerHome, 'Applications')
    const outputApp = join(appsDir, 'Orsus-QQ.app')
    await mkdir(appsDir, { recursive: true, mode: 0o755 })

    // Prefer the repo's pinned macOS preparer on arm64 when a numeric account is known and source matches.
    if (process.arch === 'arm64' && NUMERIC_QQ_ACCOUNT.test(account)) {
      const scriptPath = fileURLToPath(new URL('../../../messages/native/qq/prepare_macos.py', import.meta.url))
      try {
        if ((await lstat(scriptPath)).isFile()) {
          await runExec('/Library/Developer/CommandLineTools/usr/bin/python3', [
            '-I', scriptPath,
            '--source', stock.rootDir,
            '--output', outputApp,
            '--state-directory', stateDirectory,
            '--account', account,
            '--stop-timeout-ms', '5000',
          ])
          return {
            platform,
            appPath: outputApp,
            executablePath: join(outputApp, 'Contents', 'MacOS', 'QQ'),
            account,
            stateDirectory,
            ipcEndpoint,
          }
        }
      } catch (_err: unknown) {
        // Fall through to universal macOS preparer (supports Intel + newer NTQQ builds).
      }
    }

    try {
      await runExec('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', TENCENT_MACOS_CODESIGN_REQ, stock.rootDir])
      const stagingApp = join(appsDir, `.orsus-qq-staging-${Date.now()}.app`)
      try {
        await runExec('/usr/bin/ditto', [stock.rootDir, stagingApp])
        await chmod(stagingApp, 0o700)
        await runExec('/usr/libexec/PlistBuddy', ['-c', `Set :CFBundleIdentifier ${MACOS_BRIDGE_BUNDLE_ID}`, join(stagingApp, 'Contents', 'Info.plist')])
        const appDir = join(stagingApp, 'Contents', 'Resources', 'app')
        const pkgRaw = await readFile(join(appDir, 'package.json'), 'utf8')
        const pkg = asRecord(JSON.parse(pkgRaw)) ?? {}
        await writeFile(join(appDir, 'package.json'), `${JSON.stringify({ ...pkg, main: `./${BRIDGE_ENTRY_NAME}` })}\n`, 'utf8')
        await writeFile(join(appDir, BRIDGE_ENTRY_NAME), buildCrossPlatformQqProbeScript(stock.originalMain), 'utf8')
        await writeFile(
          join(appDir, BRIDGE_CONFIG_NAME),
          `${JSON.stringify({ account, stateDirectory, ipcEndpoint })}\n`,
          { encoding: 'utf8', mode: 0o600 },
        )
        await runExec('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', stagingApp])
        await runExec('/usr/bin/codesign', ['--verify', '--strict', stagingApp])
        await rm(outputApp, { recursive: true, force: true })
        await runExec('/bin/mv', [stagingApp, outputApp])
        return {
          platform,
          appPath: outputApp,
          executablePath: join(outputApp, 'Contents', 'MacOS', 'QQ'),
          account,
          stateDirectory,
          ipcEndpoint,
        }
      } catch (err: unknown) {
        await rm(stagingApp, { recursive: true, force: true }).catch(() => undefined)
        throw err
      }
    } catch (_err: unknown) {
      return undefined
    }
  }

  // Windows & Linux: user-private shadow tree (junctions/hardlinks on Windows, symlinks on Linux; zero admin needed).
  const outputDir = join(dataRoot, 'Orsus-QQ')
  const stagingDir = join(dataRoot, `.orsus-qq-staging-${Date.now()}`)
  const segments = stock.appDirRelative.split(/[/\\]+/u).filter(Boolean)
  try {
    await preparePosixOrWindowsShadowTree(stock.rootDir, stagingDir, segments, platform)
    const destAppDir = join(stagingDir, ...segments)
    await prepareShadowedAppDir(stock.appDir, destAppDir, stock.originalMain, account, stateDirectory, ipcEndpoint, platform)
    await rm(outputDir, { recursive: true, force: true })
    const { rename } = await import('node:fs/promises')
    await rename(stagingDir, outputDir)
    const executablePath = join(outputDir, 'qq')
    return {
      platform,
      appPath: outputDir,
      executablePath,
      account,
      stateDirectory,
      ipcEndpoint,
    }
  } catch (_err: unknown) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    return undefined
  }
}

/**
 * Check whether the stock desktop QQ application (not Orsus's bridge copy) is currently running on Windows, macOS, or Linux.
 * @param platform - target operating system platform.
 * @param runExec - command runner override.
 * @returns `true` if stock desktop QQ is currently running.
 */
export async function isStockQqRunningOnPlatform(
  platform: NodeJS.Platform = process.platform,
  runExec: BridgeExecRunner = defaultExecRunner,
): Promise<boolean> {
  try {
    if (platform === 'darwin') {
      const out = await runExec('/bin/ps', ['-ax', '-o', 'comm='])
      return out.stdout.split('\n').some(line => line.trim() === '/Applications/QQ.app/Contents/MacOS/QQ')
    }
    if (platform === 'win32') {
      const out = await runExec('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        "Get-Process QQ -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -notlike '*Orsus-QQ*' } | Select-Object -First 1 -ExpandProperty Id",
      ])
      return /^\d+$/u.test(out.stdout.trim())
    }
    const out = await runExec('/bin/ps', ['-ax', '-o', 'args='])
    return out.stdout.split('\n').some((line) => {
      const trimmed = line.trim()
      if (trimmed.includes('Orsus-QQ') || trimmed.includes('qq-bridge-probe')) return false
      return /^\/(?:opt\/QQ|usr\/lib\/linuxqq|usr\/share\/linuxqq|opt\/qq)\/qq(?:\s|$)/u.test(trimmed)
    })
  } catch (_err: unknown) {
    return false
  }
}

/**
 * Gracefully request stock desktop QQ (never Orsus's bridge copy) to quit on macOS or Linux.
 * Always returns `false` on Windows without touching stock `QQ.exe`.
 * @param platform - target operating system platform.
 * @param runExec - command runner override.
 * @returns `true` if a quit signal was dispatched; `false` on Windows or on failure.
 */
export async function quitStockQqGracefully(
  platform: NodeJS.Platform = process.platform,
  runExec: BridgeExecRunner = defaultExecRunner,
): Promise<boolean> {
  if (platform === 'win32') return false
  try {
    if (platform === 'darwin') {
      await runExec('/usr/bin/osascript', ['-e', 'tell application id "com.tencent.qq" to quit'])
      return true
    }
    await runExec('/usr/bin/pkill', ['-TERM', '-f', '^/(opt/QQ|usr/lib/linuxqq|usr/share/linuxqq|opt/qq)/qq'])
    return true
  } catch (_err: unknown) {
    // Caller polls isStockQqRunningOnPlatform to confirm whether exit succeeded.
    return false
  }
}

/**
 * Check whether a prepared `Orsus-QQ` bridge process is already running on macOS or Linux.
 * Always returns `false` on Windows.
 * @param bridge - verified prepared bridge descriptor.
 * @param runExec - command runner override.
 * @returns `true` when an existing bridge process PID is detected.
 */
export async function isPreparedQqBridgeRunning(
  bridge: PreparedQqBridge,
  runExec: BridgeExecRunner = defaultExecRunner,
): Promise<boolean> {
  if (bridge.platform === 'win32') return false
  try {
    if (bridge.platform === 'darwin') {
      const out = await runExec('/bin/ps', ['-ax', '-o', 'comm='])
      return out.stdout.split('\n').some(line => line.trim() === bridge.executablePath)
    }
    const out = await runExec('/bin/ps', ['-ax', '-o', 'args='])
    return out.stdout.split('\n').some((line) => {
      const trimmed = line.trim()
      return trimmed.includes(bridge.appPath) || trimmed.includes(bridge.stateDirectory)
    })
  } catch (_err: unknown) {
    return false
  }
}

/**
 * Launch a prepared `Orsus-QQ` silent bridge copy on macOS or Linux.
 * Always returns `false` on Windows without spawning `Orsus-QQ\\QQ.exe`.
 * On non-Windows platforms, detects an already-running bridge PID and honors single-attempt failure circuit breaking.
 * @param bridge - verified prepared bridge descriptor.
 * @param background - when `true`, launches without stealing foreground window focus.
 * @param runExec - command runner override (used on macOS `/usr/bin/open`).
 * @param spawnImpl - subprocess spawner override (used on Linux).
 * @param failedCache - optional set tracking failed bridge paths for single-attempt circuit breaking.
 * @returns `true` if the bridge is already running or was launched; `false` on Windows or on failure.
 */
export async function launchPreparedQqBridge(
  bridge: PreparedQqBridge,
  background: boolean,
  runExec: BridgeExecRunner = defaultExecRunner,
  spawnImpl: typeof spawn = spawn,
  failedCache?: Set<string>,
): Promise<boolean> {
  if (bridge.platform === 'win32') return false
  if (failedCache?.has(bridge.appPath) === true) return false
  if (await isPreparedQqBridgeRunning(bridge, runExec)) return true
  try {
    if (bridge.platform === 'darwin') {
      const openArgs = background ? ['-g', '-a', bridge.appPath] : ['-a', bridge.appPath]
      await runExec('/usr/bin/open', openArgs)
      return true
    }
    const child = spawnImpl(
      bridge.executablePath,
      [`--user-data-dir=${bridge.stateDirectory}`],
      {
        cwd: dirname(bridge.executablePath),
        detached: true,
        stdio: 'ignore',
      },
    )
    child.unref()
    return true
  } catch (_err: unknown) {
    failedCache?.add(bridge.appPath)
    return false
  }
}

/**
 * Focus the login window of a running `Orsus-QQ` silent bridge copy across Windows, macOS, and Linux.
 * @param bridge - verified prepared bridge descriptor.
 * @param account - target QQ account id or `*`.
 * @param runExec - command runner override.
 * @param spawnImpl - subprocess spawner override.
 */
export async function focusPreparedQqBridgeLogin(
  bridge: PreparedQqBridge,
  account: string,
  runExec: BridgeExecRunner = defaultExecRunner,
  spawnImpl: typeof spawn = spawn,
): Promise<void> {
  try {
    await queryQqBridgeIpc(bridge.ipcEndpoint, { method: 'openLogin', account: account || bridge.account }, 1500)
    return
  } catch (_err: unknown) {
    // Fall back to raising/launching the bridge window if IPC is not up yet.
  }
  try {
    await launchPreparedQqBridge(bridge, false, runExec, spawnImpl)
  } catch (_err: unknown) {
    // Best-effort foreground reveal.
  }
}
