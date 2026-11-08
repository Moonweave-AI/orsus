const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app } = require('electron');
const bootstrap = process.env.CANTILUNE_QQ_PROBE && process.env.CANTILUNE_QQ_ACCOUNT ? undefined
  : JSON.parse(fs.readFileSync(path.join(__dirname, 'cantilune-bridge.json'), 'utf8'));
const state = process.env.CANTILUNE_QQ_PROBE || bootstrap?.stateDirectory;
const expectedAccount = process.env.CANTILUNE_QQ_ACCOUNT || bootstrap?.account;
if (typeof state !== 'string' || !path.isAbsolute(state) || typeof expectedAccount !== 'string' || !/^[0-9]+$/.test(expectedAccount)) {
  throw new Error('Invalid Cantilune bridge installation configuration');
}
const stateInfo = fs.lstatSync(state);
if (!stateInfo.isDirectory() || stateInfo.isSymbolicLink() || (stateInfo.mode & 0o077) !== 0
  || stateInfo.uid !== process.getuid()) throw new Error('Cantilune bridge requires its private state directory');
app.setPath('userData', state);
const mark = event => fs.appendFileSync(path.join(state, 'startup.log'), event + '\n', {mode: 0o600});
function facade(value, read) {
  const target = typeof value === 'function' ? (() => {}).bind(null) : {};
  return new Proxy(target, {
    get: (_, key) => read(key),
    has: (_, key) => Reflect.has(value, key),
    ownKeys: () => Reflect.ownKeys(value),
    getOwnPropertyDescriptor: (_, key) => {
      const d = Reflect.getOwnPropertyDescriptor(value, key);
      return d && {...d, configurable: true};
    },
    getPrototypeOf: () => Reflect.getPrototypeOf(value)
  });
}
const seen = new WeakMap();
let activeSession;
let loginService;
let loginAttempt;
let sessionAccount;
let epoch = require('node:crypto').randomUUID();
let faults = 0;
let bufferedBytes = 0;
let nextEvent = 0;
const events = [];
const downloads = new Map();
const completedDownloads = new Map();
const downloadTotals = { submitted: 0, rejected: 0, expired: 0, callbackWithPath: 0, callbackWithoutPath: 0 };
function fileHasSize(candidate, size) {
  if (typeof candidate !== 'string' || !path.isAbsolute(candidate)) return false;
  try {
    const stat = fs.statSync(candidate);
    return stat.isFile() && stat.size === size;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }
}
async function fetchNativeVideo(session, peer, request, media, size, current, message, element) {
  if (media.kind !== 'video' || size === 0 || !/^[a-f0-9]{32}$/i.test(media.md5 ?? '')
    || typeof media.path !== 'string' || !path.isAbsolute(media.path) || path.extname(media.path) !== '.mp4') return undefined;
  const rich = session.getRichMediaService?.();
  if (typeof rich?.getVideoPlayUrlV2 !== 'function') { mark('media-video-api-unavailable'); return undefined; }
  const root = await fs.promises.realpath(path.join(require('node:os').homedir(), 'Library/Application Support/QQ'));
  const directory = await fs.promises.realpath(path.dirname(media.path));
  if (!/^nt_qq_[a-f0-9]+\/nt_data\/Video\/\d{4}-\d{2}\/Ori$/i.test(path.relative(root, directory))) return undefined;
  const destination = path.join(directory, path.basename(media.path));
  const budget = Math.min(request.timeoutMs, 8000);
  const deadline = Date.now() + budget;
  const signal = AbortSignal.timeout(budget);
  let reply = await Promise.race([
    rich.getVideoPlayUrlV2({...peer, privilegeFlag: 0}, request.msgId, request.elementId, 0, {downSourceType: 1, triggerType: 0}),
    delay(budget, undefined, {ref: false}),
  ]);
  if (!current()) return undefined;
  if (Number.isSafeInteger(reply?.result) && reply.result !== 0) mark('media-video-url-code-' + reply.result);
  if ((!Array.isArray(reply?.urlResult?.domainUrl) || reply.urlResult.domainUrl.length === 0)
    && typeof rich.getVideoPlayUrlInVisit === 'function' && current() && Date.now() < deadline) {
    reply = await Promise.race([
      rich.getVideoPlayUrlInVisit({
        downloadType: 1, thumbSize: 0, msgId: message.msgId, msgRandom: message.msgRandom,
        msgSeq: message.msgSeq, msgTime: message.msgTime, chatType: message.chatType,
        senderUid: message.senderUid, peerUid: message.peerUid, guildId: message.guildId || '',
        elem: element, useHttps: true, triggerType: 0,
      }),
      delay(Math.max(1, deadline - Date.now()), undefined, {ref: false}),
    ]);
    if (!current()) return undefined;
    if (Number.isSafeInteger(reply?.result) && reply.result !== 0) mark('media-video-visit-code-' + reply.result);
  }
  const candidates = reply?.urlResult?.domainUrl;
  if (!Array.isArray(candidates)) { mark('media-video-url-missing'); return undefined; }
  for (const item of candidates.slice(0, 4)) {
    let url;
    try { url = new URL(item.url); } catch (_error) { continue; }
    if (url.protocol === 'http:' && (url.hostname === 'qq.com' || url.hostname.endsWith('.qq.com'))) url.protocol = 'https:';
    if (url.protocol !== 'https:' || url.username || url.password || url.port
      || !(url.hostname === 'qq.com' || url.hostname.endsWith('.qq.com'))) { mark('media-video-url-disallowed'); continue; }
    const response = await fetch(url, {redirect: 'error', signal});
    if (!response.ok || !response.body) {
      mark('media-video-http-failed');
      await response.body?.cancel();
      continue;
    }
    const parts = [];
    let length = 0;
    for await (const part of response.body) {
      length += part.length;
      if (length > size || !current()) return undefined;
      parts.push(part);
    }
    const bytes = Buffer.concat(parts, length);
    const crypto = require('node:crypto');
    if (length !== size || crypto.createHash('md5').update(bytes).digest('hex') !== media.md5.toLowerCase() || !current()) continue;
    const temporary = path.join(directory, '.cantilune-' + crypto.randomUUID());
    try {
      await fs.promises.writeFile(temporary, bytes, {flag: 'wx', mode: 0o600});
      if (!current()) return undefined;
      await fs.promises.link(temporary, destination);
      return destination;
    } finally {
      await fs.promises.rm(temporary, {force: true});
    }
  }
  return undefined;
}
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
  };
}
function snapshotMessage(message) {
  return {
    chatType: message.chatType, sendStatus: message.sendStatus,
    sendNickName: message.sendNickName, sendRemarkName: message.sendRemarkName, sendMemberName: message.sendMemberName,
    peerName: message.peerName,
    peerUid: message.peerUid, senderUin: message.senderUin, senderUid: message.senderUid,
    msgSeq: message.msgSeq, msgId: message.msgId, msgTime: message.msgTime,
    elements: message.elements.map(element => ({
      elementType: element.elementType, elementId: element.elementId, media: snapshotMedia(element),
      textElement: element.textElement && {
        content: element.textElement.content, atType: element.textElement.atType,
        atUid: element.textElement.atUid, atNtUid: element.textElement.atNtUid,
      },
    })),
  };
}
const socketPath = path.join(state, 'bridge.sock');
const net = require('node:net');
const server = net.createServer(socket => {
  let pending = '';
  socket.setTimeout(15000, () => socket.destroy());
  socket.on('error', () => {});
  socket.on('data', chunk => {
    pending += chunk.toString('utf8');
    if (pending.length > 65536) { socket.destroy(); return; }
    const newline = pending.indexOf('\n');
    if (newline < 0) return;
    socket.pause();
    Promise.resolve().then(async () => {
      const request = JSON.parse(pending.slice(0, newline));
      if (request.method === 'login') {
        if (!loginService || request.account !== expectedAccount) throw new Error('login_not_authorized');
        if (!loginAttempt) {
          loginAttempt = Promise.resolve().then(() => loginService.quickLoginWithUin(request.account));
          void loginAttempt.catch(() => { mark('quick-login-failed'); });
        }
        return {requested: true};
      }
      if (request.method === 'openLogin') {
        if (request.account !== expectedAccount) throw new Error('account_mismatch');
        for (const window of require('electron').BrowserWindow.getAllWindows()) { window.show(); window.focus(); }
        return {opened: true};
      }
      if (request.method === 'status') {
        if (request.account !== expectedAccount) throw new Error('account_mismatch');
        return {ready: Boolean(activeSession && sessionAccount), loginReady: Boolean(loginService), events: events.length, account: sessionAccount, epoch, faults, mediaDownloads: {...downloadTotals, pending: [...downloads.values()].filter(item => !item.failed).length}};
      }
      if (!activeSession) throw new Error('session_unavailable');
      if (!sessionAccount || request.account !== sessionAccount) throw new Error('account_mismatch');
      if ((request.method === 'ack' || request.method === 'events') && request.epoch !== undefined && request.epoch !== epoch) throw new Error('stale_event_epoch');
      if (request.method === 'ack') {
        if (!Number.isSafeInteger(request.cursor) || request.cursor < 0 || request.cursor > nextEvent) throw new Error('invalid_cursor');
        while (events.length && events[0].id <= request.cursor) bufferedBytes -= events.shift().bytes;
        return {acknowledged: true};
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
      if (request.method === 'downloadMedia') {
        const peer = request.peer;
        if (!peer || ![1, 2, 8].includes(peer.chatType) || typeof peer.peerUid !== 'string'
          || typeof request.msgId !== 'string' || typeof request.elementId !== 'string'
          || !Number.isSafeInteger(request.maxBytes) || request.maxBytes <= 0 || request.maxBytes > 268435456
          || !Number.isSafeInteger(request.timeoutMs) || request.timeoutMs <= 0 || request.timeoutMs > 600000) throw new Error('invalid_request');
        const session = activeSession;
        const requestEpoch = epoch;
        const service = session.getMsgService();
        if (typeof service.getMsgsByMsgId !== 'function' || typeof service.downloadRichMedia !== 'function') return {state: 'unsupported'};
        const account = sessionAccount;
        let response;
        try {
          response = await service.getMsgsByMsgId({...peer, privilegeFlag: 0}, [request.msgId]);
        } catch (error) {
          mark('media-download-lookup-unavailable');
          return {state: 'unavailable'};
        }
        if (session !== activeSession || requestEpoch !== epoch) return {state: 'unavailable'};
        const message = response.msgList.find(m => m.msgId === request.msgId && m.chatType === peer.chatType && m.peerUid === peer.peerUid);
        const element = message?.elements.find(e => e.elementId === request.elementId);
        const media = element && snapshotMedia(element);
        if (!media) return {state: 'unsupported'};
        const size = Number(media.size);
        if (!Number.isSafeInteger(size) || size < 0 || size > request.maxBytes) return {state: 'size_limit'};
        const key = JSON.stringify([account, peer.chatType, peer.peerUid, request.msgId, request.elementId]);
        const completion = completedDownloads.get(key);
        for (const candidate of [completion?.path, media.path]) {
          if (!fileHasSize(candidate, size)) continue;
          if (completion?.path === candidate) completion.visible = true;
          return {state: 'available', path: candidate};
        }
        if (completion && !completion.visible && completion.until >= Date.now()) return {state: 'pending'};
        completedDownloads.delete(key);
        for (const [id, pending] of downloads) {
          if (pending.until >= Date.now()) continue;
          downloads.delete(id);
          downloadTotals.expired++;
        }
        if (downloads.has(key)) return {state: downloads.get(key).failed ? 'unavailable' : 'pending'};
        if (downloads.size >= 100) return {state: 'busy'};
        const download = {account, epoch: requestEpoch, peer, size, msgId: request.msgId, elementId: request.elementId, until: Date.now() + request.timeoutMs};
        downloads.set(key, download);
        downloadTotals.submitted++;
        try {
          const video = await fetchNativeVideo(session, peer, request, media, size, () => session === activeSession && requestEpoch === epoch, message, element)
            .catch(() => { mark('media-video-route-unavailable'); return undefined; });
          if (video !== undefined) {
            if (downloads.get(key) === download) downloads.delete(key);
            return {state: 'available', path: video};
          }
          if (session !== activeSession || requestEpoch !== epoch) return {state: 'unavailable'};
          const reply = await service.downloadRichMedia({fileModelId: '0', downSourceType: 0, downloadSourceType: 0, triggerType: 0,
            msgId: request.msgId, chatType: peer.chatType, peerUid: peer.peerUid, elementId: request.elementId,
            thumbSize: 0, downloadType: 1, filePath: ''});
          if (session !== activeSession || requestEpoch !== epoch || (typeof reply?.result === 'number' && reply.result !== 0)) {
            if (downloads.get(key) === download) downloads.delete(key);
            downloadTotals.rejected++;
            return {state: 'unavailable'};
          }
        } catch (error) {
          if (downloads.get(key) === download) downloads.delete(key);
          downloadTotals.rejected++;
          mark('media-download-unavailable');
          return {state: 'unavailable'};
        }
        return {state: 'pending'};
      }
      if (request.method === 'history') {
        const peer = request.peer;
        if (!peer || ![1, 2, 8].includes(peer.chatType) || typeof peer.peerUid !== 'string'
          || typeof request.before !== 'string') throw new Error('invalid_request');
        const session = activeSession;
        const requestEpoch = epoch;
        const response = await session.getMsgService().getMsgs({...peer, privilegeFlag: 0}, request.before, 20, true);
        if (session !== activeSession || requestEpoch !== epoch) throw new Error('stale_session');
        return {result: response.result, msgList: response.msgList.map(snapshotMessage)};
      }
      throw new Error('unsupported_method');
    }).then(result => socket.end(JSON.stringify({result}) + '\n'),
      () => socket.end(JSON.stringify({error: 'request_failed'}) + '\n'));
  });
});
server.on('error', () => mark('bridge-socket-failed'));
server.listen(socketPath, () => { fs.chmodSync(socketPath, 0o600); mark('bridge-socket-ready'); });
app.on('will-quit', () => server.close());

function capture(session) {
  if (!session) return session;
  if (seen.has(session)) return seen.get(session);
  downloads.clear();
  completedDownloads.clear();
  if (activeSession) epoch = require('node:crypto').randomUUID();
  activeSession = session;
  mark('session-acquired');
  const timer = setInterval(() => {
  let service;
  try { service = session.getMsgService(); } catch (error) { return; }
  if (!service) return;
  mark('history-api-' + String(typeof service.getMsgs === 'function'));
  const listener = new Proxy({}, {
    get: (_, key) => (...args) => {
      if (session !== activeSession) return;
      if (key === 'onRichMediaDownloadComplete') {
        const result = args[0];
        for (const [id, pending] of downloads) {
          if (pending.msgId !== result?.msgId || pending.elementId !== result?.msgElementId || pending.account !== sessionAccount) continue;
          if (typeof result.filePath === 'string' && path.isAbsolute(result.filePath)) {
            downloads.delete(id);
            downloadTotals.callbackWithPath++;
            if (completedDownloads.size >= 100) completedDownloads.delete(completedDownloads.keys().next().value);
            completedDownloads.set(id, {path: result.filePath, until: pending.until, visible: false});
          } else { pending.failed = true; downloadTotals.callbackWithoutPath++; }
          const completion = completedDownloads.get(id);
          void Promise.resolve().then(async () => {
            const current = () => pending.epoch === epoch && session === activeSession;
            if (completion) {
              while (current() && completedDownloads.get(id) === completion && !fileHasSize(completion.path, pending.size)) {
                const remaining = completion.until - Date.now();
                if (remaining <= 0) { mark('media-file-not-visible'); return; }
                await delay(Math.min(250, remaining), undefined, {ref: false});
              }
              if (completedDownloads.get(id) !== completion) return;
              completion.visible = true;
            }
            if (!current()) return;
            const response = await service.getMsgsByMsgId({...pending.peer, privilegeFlag: 0}, [pending.msgId]);
            if (pending.epoch !== epoch || session !== activeSession) return;
            for (const message of response.msgList) {
              if (message.msgId !== pending.msgId || message.chatType !== pending.peer.chatType || message.peerUid !== pending.peer.peerUid) continue;
              const snapshot = snapshotMessage(message);
              const element = snapshot.elements.find(e => e.elementId === pending.elementId);
              if (element?.media && completion) element.media.path = completion.path;
              const bytes = Buffer.byteLength(JSON.stringify(snapshot));
              if (events.length >= 10000 || bytes > 131072 || bufferedBytes + bytes > 16777216) {
                faults++;
                mark('media-event-buffer-limit');
                return;
              }
              events.push({id: ++nextEvent, message: snapshot, bytes}); bufferedBytes += bytes;
            }
          }).catch(() => { mark('media-refresh-failed'); });
        }
      }
      if (key === 'onRecvMsg' || key === 'onAddSendMsg' || key === 'onMsgInfoListUpdate') {
        const messages = Array.isArray(args[0]) ? args[0] : [args[0]];
        for (const message of messages) {
          if (events.length >= 10000) { faults++; mark('event-buffer-full'); break; }
          try {
            const snapshot = snapshotMessage(message);
            const bytes = Buffer.byteLength(JSON.stringify(snapshot));
            if (bytes > 131072 || bufferedBytes + bytes > 16777216) throw new Error('event-buffer-limit');
            events.push({id: ++nextEvent, message: snapshot, bytes});
            bufferedBytes += bytes;
          } catch (error) { faults++; mark('message-snapshot-failed'); }
        }
        mark('message-callback-' + messages.length);
      }
    }
  });
  try {
    service.addKernelMsgListener(listener);
    clearInterval(timer);
    mark('message-listener-registered');
  } catch (error) {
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
          events.length = 0; nextEvent = 0; faults = 0; bufferedBytes = 0; downloads.clear(); completedDownloads.clear();
          epoch = require('node:crypto').randomUUID();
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
app.on('browser-window-created', () => mark('window-created'));
app.on('ready', () => mark('ready'));
const loadNative = process.dlopen;
process.dlopen = function(module, filename, ...flags) {
  const result = Reflect.apply(loadNative, this, [module, filename, ...flags]);
  if (filename !== path.join(__dirname, 'wrapper.node')) return result;
  process.dlopen = loadNative;
  const original = module.exports;
  loginService = original.NodeIKernelLoginService.get();
  const factory = original.NodeIQQNTWrapperSession;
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
