/** Network membership and file sync inventory. Credentials never leave the selected management origin. */

import { createHash } from 'node:crypto'
import { basicAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppDefinition, AppHttp } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { collectionApp } from './collection.ts'

const devices = { kind: 'items', title: 'name', details: ['address', 'os'], at: 'lastSeen' } as const
const selfHosted = (placeholder: string) => ({ kind: 'self-hosted', placeholder } as const)
const path = z.string().refine(value => !value.startsWith('/') && !value.includes('\\')
  && !value.split('/').some(segment => segment === '..' || segment === '.'), 'Use a path relative to the remote root')

const netbird = collectionApp({
  id: 'netbird', name: 'NetBird', family: 'monitoring', accent: '#3972e4', cost: 'own-account', mark: 'netbird',
  server: { kind: 'fixed', url: 'https://api.netbird.io', editable: true },
  auth: [tokenAuth({ prefix: 'Token ', help: {
    en: 'Create a personal access token with permission to list peers on this NetBird server.',
    zh: '在此 NetBird 服务器创建有权查看对等端的个人访问令牌。',
  } })],
  summary: { en: 'See NetBird peers, VPN addresses and connection status.', zh: '查看 NetBird 设备、虚拟网络地址和连接状态。' },
  example: { en: 'Which of my NetBird peers are offline?', zh: '我的哪些 NetBird 设备已离线？' },
  tested: 'NetBird management API /api/peers',
  events: {
    triggers: [{
      id: 'peer.status-changed',
      title: { en: 'Peer online status changed', zh: '对等端在线状态变更' },
      fields: {
        name: { en: 'Peer name', zh: '设备名称' },
        address: { en: 'VPN address', zh: '虚拟网络地址' },
        status: { en: 'Status', zh: '状态' },
      },
    }],
    async poll({ http }, cursor) {
      const peers = await http.json(z.array(z.object({
        id: z.string(), name: z.string(), ip: z.string(), os: z.string(), connected: z.boolean(),
      })), { path: 'api/peers' })
      const current = peers.map(peer => ({
        key: `${peer.id}:${peer.connected ? 'online' : 'offline'}`,
        id: peer.id,
        name: peer.name,
        address: peer.ip,
        status: peer.connected ? 'online' : 'offline',
      }))
      const previous = cursor === undefined ? [] : z.array(z.string()).parse(JSON.parse(cursor))
      const seen = new Set(previous)
      const now = Date.now()
      const events = cursor === undefined
        ? []
        : current
          .filter(peer => !seen.has(peer.key))
          .map(peer => ({
            id: `${peer.key}@${now}`,
            trigger: 'peer.status-changed',
            title: `${peer.name} · ${peer.status}`,
            subject: peer.name,
            at: now,
            data: { name: peer.name, address: peer.address, status: peer.status },
          }))
      return { events, cursor: JSON.stringify(current.map(peer => peer.key).slice(0, 300)) }
    },
  },
  list: {
    id: 'peers.list', title: { en: 'Peers', zh: '对等端' },
    description: 'List NetBird peers with their VPN address, operating system, last contact and connection state.',
    view: { ...devices, state: { field: 'status', values: {
      online: { label: { en: 'Online', zh: '在线' }, tone: 'good' },
      offline: { label: { en: 'Offline', zh: '离线' }, tone: 'neutral' },
    } } },
    async read({ http }) {
      const peers = await http.json(z.array(z.object({
        id: z.string(), name: z.string(), ip: z.string(), os: z.string(), connected: z.boolean(), last_seen: z.string().nullish(),
      })), { path: 'api/peers' })
      return peers.map(peer => ({
        id: peer.id, name: peer.name, address: peer.ip, os: peer.os,
        lastSeen: peer.last_seen ?? null, status: peer.connected ? 'online' : 'offline',
      }))
    },
  },
})

const tailscale = collectionApp({
  id: 'tailscale', name: 'Tailscale', family: 'monitoring', accent: '#666666', cost: 'own-account', mark: 'tailscale',
  server: { kind: 'fixed', url: 'https://api.tailscale.com', editable: true },
  auth: [tokenAuth({ help: {
    en: 'Use an API access token with device read permission for the default tailnet. Device auth keys cannot read the API.',
    zh: '使用可读取默认网络设备的 API 访问令牌。设备注册密钥不能用于读取 API。',
  } })],
  summary: { en: 'Find Tailscale devices and their network addresses.', zh: '查找 Tailscale 设备与网络地址。' },
  example: { en: 'When were my Tailscale computers last seen?', zh: '我的 Tailscale 电脑上次在线是什么时候？' },
  tested: 'Tailscale API v2',
  events: {
    triggers: [{
      id: 'device.joined',
      title: { en: 'Device added to tailnet', zh: '新设备加入 Tailscale 网络' },
      fields: {
        name: { en: 'Device name', zh: '设备名称' },
        address: { en: 'Addresses', zh: '网络地址' },
        os: { en: 'Operating system', zh: '操作系统' },
      },
    }],
    async poll({ http }, cursor) {
      const response = await http.json(z.object({ devices: z.array(z.object({
        id: z.string(), name: z.string(), addresses: z.array(z.string()), os: z.string(),
      })) }), { path: 'api/v2/tailnet/-/devices' })
      const previous = cursor === undefined ? [] : z.array(z.string()).parse(JSON.parse(cursor))
      const seen = new Set(previous)
      const now = Date.now()
      const events = cursor === undefined
        ? []
        : response.devices
          .filter(device => !seen.has(device.id))
          .map(device => ({
            id: `device:${device.id}`,
            trigger: 'device.joined',
            title: device.name,
            subject: device.name,
            at: now,
            data: { name: device.name, address: device.addresses.join(', '), os: device.os },
          }))
      return {
        events,
        cursor: JSON.stringify([...new Set([...response.devices.map(d => d.id), ...previous])].slice(0, 300)),
      }
    },
  },
  list: {
    id: 'devices.list', title: { en: 'Devices', zh: '设备' }, view: devices,
    description: 'List devices on the connected tailnet, including addresses and last contact time.',
    async read({ http }) {
      const response = await http.json(z.object({ devices: z.array(z.object({
        id: z.string(), name: z.string(), addresses: z.array(z.string()), os: z.string(), lastSeen: z.string().nullish(),
      })) }), { path: 'api/v2/tailnet/-/devices' })
      return response.devices.map(device => ({
        id: device.id, name: device.name, address: device.addresses.join(', '), os: device.os, lastSeen: device.lastSeen ?? null,
      }))
    },
  },
})

const headscale = collectionApp({
  id: 'headscale', name: 'Headscale', family: 'monitoring', accent: '#4d7597', cost: 'free',
  server: selfHosted('https://headscale.example.com'),
  auth: [tokenAuth({ help: {
    en: 'Enter an API key issued by this Headscale server.', zh: '填写此 Headscale 服务器签发的 API 密钥。',
  } })],
  summary: { en: 'List registered Headscale nodes and their addresses.', zh: '列出 Headscale 节点和地址。' },
  example: { en: 'Group Headscale nodes by online status', zh: '按在线状态整理 Headscale 节点' },
  tested: 'Headscale REST API v1',
  list: {
    id: 'nodes.list', title: { en: 'Nodes', zh: '节点' }, view: { ...devices, details: ['address'] },
    description: 'List registered Headscale nodes with addresses and reported availability.',
    async read({ http }) {
      const result = await http.json(z.object({ nodes: z.array(z.object({
        id: z.union([z.string(), z.number()]), name: z.string(), givenName: z.string().optional(), ipAddresses: z.array(z.string()),
        lastSeen: z.string().nullish(), online: z.boolean().optional(),
      })) }), { path: 'api/v1/node' })
      return result.nodes.map(node => ({
        id: node.id, name: node.givenName || node.name, address: node.ipAddresses.join(', '),
        online: node.online ?? null, lastSeen: node.lastSeen ?? null,
      }))
    },
  },
})

const syncthing = collectionApp({
  id: 'syncthing', name: 'Syncthing', family: 'files', accent: '#0891d1', cost: 'free',
  server: selfHosted('http://127.0.0.1:8384'),
  auth: [tokenAuth({ header: 'x-api-key', help: {
    en: 'Use the API key from Syncthing Settings → GUI.', zh: '填写 Syncthing 设置中图形界面页的 API 密钥。',
  } })],
  summary: { en: 'Inspect sync folders and device connectivity.', zh: '查看同步文件夹和设备连接状态。' },
  example: { en: 'Which Syncthing devices are connected?', zh: '哪些 Syncthing 设备已连接？' },
  tested: 'Syncthing REST API v1',
  list: {
    id: 'folders.list', title: { en: 'Sync folders', zh: '同步文件夹' },
    description: 'List configured Syncthing folders, sharing modes and paused state without exposing local disk paths.',
    view: { kind: 'items', title: 'name', details: ['type'] },
    async read({ http }) {
      const folders = await http.json(z.array(z.object({
        id: z.string(), label: z.string(), type: z.string(), paused: z.boolean(),
      })), { path: 'rest/config/folders' })
      return folders.map(folder => ({ id: folder.id, name: folder.label || folder.id, type: folder.type, paused: folder.paused }))
    },
  },
  extra: [operation({
    id: 'devices.connections', title: { en: 'Connections', zh: '连接状态' }, effect: 'read',
    description: 'Read Syncthing connection state and client version for each paired device.',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const result = await http.json(z.object({ connections: z.record(z.string(), z.object({
        connected: z.boolean(), clientVersion: z.string().optional(),
      })) }), { path: 'rest/system/connections' })
      const rows = Object.entries(result.connections).map(([id, device]) => ({
        id, connected: device.connected, ...device.clientVersion ? { clientVersion: device.clientVersion } : {},
      }))
      return { data: rows.slice(0, maxItems), more: rows.length > maxItems }
    },
  })],
  results: { 'devices.connections': { kind: 'table' } },
})

// A single document must stay small even when the connection permits larger HTTP bodies.
const textLimit = 16 * 1024
const namedRemote = z.string().regex(/^[\p{L}\p{N}_][\p{L}\p{N} _.-]*$/u)
  .refine(name => name.trim() === name && !/^[A-Za-z]$/u.test(name), 'Use a configured name without a drive letter or colon')
const fileInput = z.strictObject({
  remote: namedRemote,
  path: z.string().refine(value => value.split('/').every(part =>
    /^[\p{L}\p{N}\p{M} _().-]+$/u.test(part) && part.trim() === part && !part.endsWith('.') && !part.startsWith('-')),
  'Use one file path relative to the remote'),
  sha256: z.string().regex(/^[\da-f]{64}$/iu).optional(),
})

async function remoteNames(http: AppHttp) {
  const result = await http.json(z.object({ remotes: z.array(z.string()).nullable() }), { path: 'config/listremotes', method: 'POST', json: {} })
  return result.remotes ?? []
}

function unreadable() {
  const local = {
    en: 'Check that the server serves remote files and select a matching UTF-8 text file up to 16 KiB.',
    zh: '请确认服务器已提供远端文件读取，并选择内容匹配且不超过 16 KiB 的 UTF-8 文本文件。',
  }
  return new IntegrationError(local.en, 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', local })
}

const readText = operation({
  id: 'files.read', title: { en: 'Read text file', zh: '读取文本文件' }, effect: 'read',
  description: 'Read one UTF-8 text file up to 16 KiB by configured remote name and relative path. Requires --rc-serve. Optional sha256 must match.',
  input: fileInput,
  async run({ http }, input) {
    const { remote, path: file, sha256 } = fileInput.parse(input)
    if (!(await remoteNames(http)).includes(remote)) {
      const local = { en: 'Choose a configured rclone remote.', zh: '请选择已配置的 rclone 远端。' }
      throw new IntegrationError(local.en, 'INTEGRATION_NOT_ALLOWED', { problem: 'forbidden', local })
    }
    const { item } = await http.json(z.object({ item: z.object({
      Path: z.string(), IsDir: z.boolean(), Size: z.number().int(),
    }).nullable() }), {
      path: 'operations/stat', method: 'POST', json: { fs: remote + ':', remote: file, opt: { filesOnly: true } },
    })
    if (!item || item.Path !== file || item.IsDir || item.Size < 0 || item.Size > textLimit) throw unreadable()
    const response = await http.send({ path: '[{remote}:]/{+file}', params: { remote, file } })
    const mime = response.headers['content-type'] ?? ''
    const textType = /^(?:text\/(?:plain|markdown|csv|tab-separated-values)|application\/json)(?:\s*;\s*charset=(?:utf-8|"utf-8"))?$/iu
    if (response.status !== 200 || response.bytes.length !== item.Size || !textType.test(mime)) throw unreadable()
    const digest = createHash('sha256').update(response.bytes).digest('hex')
    if (sha256 !== undefined && digest !== sha256.toLowerCase()) throw unreadable()
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(response.bytes)
    } catch (error) {
      if (error instanceof TypeError) throw unreadable()
      throw error
    }
    if (/\p{Cc}/u.test(text.replaceAll(/[\t\n\r]/gu, ''))) throw unreadable()
    return { data: { remote, path: file, size: item.Size, sha256: digest, text } }
  },
})

const rclone = collectionApp({
  id: 'rclone', name: 'rclone', family: 'files', accent: '#3878a6', cost: 'free',
  server: selfHosted('http://127.0.0.1:5572'),
  auth: [basicAuth({ help: {
    en: 'Enter the user and password for an authenticated rclone remote control server.',
    zh: '填写启用了身份验证的 rclone 远程控制服务用户名和密码。',
  } })],
  summary: { en: 'Browse configured rclone remotes and read small UTF-8 files.', zh: '浏览 rclone 已配置的远端并读取小型 UTF-8 文件。' },
  example: { en: 'List top-level folders in my backup remote', zh: '列出备份远端的顶层文件夹' },
  tested: 'rclone RC v1',
  scope: { title: { en: 'Remotes', zh: '远端' }, operation: 'remotes.list', input: {}, value: 'name', parameter: 'remote' },
  list: {
    id: 'remotes.list', title: { en: 'Remotes', zh: '远端' }, view: { kind: 'items', title: 'name' },
    description: 'List named remotes on the authenticated rclone server.',
    async read({ http }) {
      return (await remoteNames(http)).map(name => ({ name }))
    },
  },
  extra: [operation({
    id: 'files.list', title: { en: 'Browse files', zh: '浏览文件' }, effect: 'read',
    description: 'List one directory on a configured rclone remote. Supply a remote name without the colon.',
    input: z.strictObject({ remote: z.string().regex(/^[\p{L}\p{N} _.-]+$/u), path: path.default('') }),
    async run({ http, maxItems }, input) {
      const result = await http.json(z.object({ list: z.array(z.object({
        Path: z.string(), Name: z.string(), IsDir: z.boolean(), Size: z.number(),
      })).nullable() }), { path: 'operations/list', method: 'POST', json: { fs: `${input.remote}:`, remote: input.path } })
      const rows = result.list ?? []
      return {
        data: rows.slice(0, maxItems).map(item => ({ name: item.Name, path: item.Path, folder: item.IsDir, size: item.Size })),
        more: rows.length > maxItems,
      }
    },
  }), readText],
  results: {
    'files.list': { kind: 'files', name: 'name', folder: 'folder', size: 'size' },
    'files.read': { kind: 'document', title: 'path', text: 'text', format: 'plain' },
  },
})

/** Device and sync services for the connected-app registry. */
export const networkApps: readonly AppDefinition[] = [netbird, tailscale, headscale, syncthing, rclone]
