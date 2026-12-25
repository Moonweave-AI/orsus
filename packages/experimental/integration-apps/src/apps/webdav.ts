/**
 * Generic WebDAV (RFC 4918) app definition for files and folders on any WebDAV server.
 * @module
 */

import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { basicAuth, defineApp, noAuth, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { webdavCheck, webdavDrafts, webdavOperations, webdavResults, webdavScope, type WebdavResolver } from '../protocols/webdav.ts'

const resolveRoot: WebdavResolver = (_context, relativePath) => (
  relativePath === '' ? { path: '' } : { path: '{+path}', params: { path: relativePath } }
)

const webdavPresentation: AppPresentation = {
  accent: '#005a9c',
  views: [
    {
      id: 'files',
      title: { en: 'Files', zh: '文件' },
      operation: 'files.list',
      input: {},
      empty: { en: 'This folder is empty', zh: '此文件夹为空' },
    },
    {
      id: 'folders',
      title: { en: 'Folders', zh: '文件夹' },
      operation: 'folders.list',
      input: {},
      empty: { en: 'No folders yet', zh: '暂无文件夹' },
    },
  ],
  results: webdavResults,
  drafts: webdavDrafts,
  scope: webdavScope,
}

/** The generic WebDAV app. */
export const webdav = defineApp({
  id: 'webdav',
  name: 'WebDAV',
  mark: 'generic:files',
  summary: { en: 'Files and folders on any WebDAV server', zh: '任意 WebDAV 服务器上的文件与文件夹' },
  family: 'files',
  cost: 'free',
  server: { kind: 'self-hosted', placeholder: 'https://dav.example.com/files' },
  auth: [
    basicAuth({
      password: { key: 'password', label: { en: 'Password', zh: '密码' }, kind: 'secret' },
      help: {
        en: 'Enter the user name and password or app password for your WebDAV server.',
        zh: '填写 WebDAV 服务器的用户名和密码或应用密码。',
      },
    }),
    tokenAuth({
      help: {
        en: 'Paste a bearer access token accepted by your WebDAV server.',
        zh: '粘贴 WebDAV 服务器接受的访问令牌。',
      },
    }),
    noAuth(),
  ],
  operations: webdavOperations(resolveRoot),
  presentation: webdavPresentation,
  examples: [
    { en: 'List the newest files in reports and summarize the latest weekly note', zh: '列出 reports 文件夹中的最新文件并总结最近一期周报' },
    { en: 'Read notes/meeting.md from the WebDAV share and extract action items', zh: '读取 WebDAV 共享中的 notes/meeting.md 并提取待办事项' },
    { en: 'Write a clean handoff note to archive/2026-12-24-handoff.md', zh: '将交接记录整理并写入 archive/2026-12-24-handoff.md' },
  ],
  tested: 'RFC 4918 (documentation of December 2026)',
  check: context => webdavCheck(context, resolveRoot),
})
