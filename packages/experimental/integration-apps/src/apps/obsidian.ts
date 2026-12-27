/** Markdown notes shared by the Local REST API plugin in the selected Obsidian vault. */

import { clip, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import { z } from 'zod'
import { noteGraph } from './note-links.ts'
import { collectionApp } from './collection.ts'

const relative = z.string().regex(/^[^/\\\0]+(?:\/[^/\\\0]+)*$/u)
  .refine(value => value.split('/').every(part => !part.startsWith('.')), 'Choose a visible path in the vault')
const note = relative.refine(value => /\.md$/iu.test(value), 'Choose a Markdown note')
const listing = z.object({ files: z.array(z.string()) })
const files = (entries: string[]) => entries.map(name => ({ name, folder: name.endsWith('/') }))
const fileView = { kind: 'files', name: 'name', folder: 'folder' } as const

/** Obsidian Local REST API. No command execution, file deletion or full-note replacement. */
export const obsidian = collectionApp({
  id: 'obsidian', name: 'Obsidian', accent: '#7852db', family: 'pages', cost: 'own-account',
  server: { kind: 'self-hosted', placeholder: 'https://127.0.0.1:27124' },
  auth: [tokenAuth({ help: {
    en: 'Enable the Local REST API plugin in this vault. Trust its certificate on this computer and copy its API key.',
    zh: '在此仓库启用 Local REST API 插件，在本机信任它的证书并复制 API 密钥。',
  } })],
  summary: { en: 'Browse a vault, follow note links and append Markdown.', zh: '浏览仓库、查看双链并追加 Markdown 笔记。' },
  example: { en: 'Read a project note and list the pages it links to', zh: '读取项目笔记并列出其中链接的页面' },
  tested: 'Obsidian Local REST API /vault/',
  events: {
    triggers: [{
      id: 'note.added',
      title: { en: 'New note or folder in vault', zh: '仓库新增笔记或文件夹' },
      fields: {
        name: { en: 'Path', zh: '路径' },
        folder: { en: 'Is folder', zh: '是否为文件夹' },
      },
    }],
    async poll({ http }, cursor) {
      const entries = (await http.json(listing, { path: 'vault/' })).files
      const previous = cursor === undefined ? [] : z.array(z.string()).parse(JSON.parse(cursor))
      const seen = new Set(previous)
      const now = Date.now()
      const events = cursor === undefined
        ? []
        : entries
          .filter(name => !seen.has(name))
          .map(name => ({
            id: `vault:${name}`,
            trigger: 'note.added',
            title: name,
            subject: name,
            at: now,
            data: { name, folder: name.endsWith('/') },
          }))
      return {
        events,
        cursor: JSON.stringify([...new Set([...entries, ...previous])].slice(0, 300)),
      }
    },
  },
  list: {
    id: 'vault.list', title: { en: 'Vault', zh: '仓库' }, view: fileView,
    description: 'List top-level notes, attachments and folders in this Obsidian vault.',
    async read({ http }) { return files((await http.json(listing, { path: 'vault/' })).files) },
  },
  extra: [
    operation({
      id: 'folders.list', title: { en: 'Open folder', zh: '打开文件夹' }, effect: 'read',
      description: 'List entries in a visible Obsidian folder relative to the vault root without a trailing slash.',
      input: z.strictObject({ folder: relative }),
      async run({ http, maxItems }, { folder }) {
        const page = await http.json(listing, { path: 'vault/{+folder}/', params: { folder } })
        return { data: files(page.files.slice(0, maxItems)), more: page.files.length > maxItems }
      },
    }),
    operation({
      id: 'notes.read', title: { en: 'Read note', zh: '读取笔记' }, effect: 'read',
      description: 'Read an Obsidian Markdown note by vault-relative path and return its wiki links. Pass an array of paths, focus first, for cited links and backlinks within those notes.',
      input: z.strictObject({ path: z.union([note, z.array(note).min(1)]) }),
      async run({ http, maxItems }, { path }) {
        async function read(name: string) {
          const response = await http.send({ path: 'vault/{+path}', params: { path: name }, headers: { accept: 'text/markdown' } })
          if (!/^text\/(?:markdown|plain)\b/iu.test(response.headers['content-type'] ?? '')) {
            throw new IntegrationError('Expected a Markdown note', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
          }
          return response.text()
        }
        if (Array.isArray(path)) return noteGraph('obsidian', path, maxItems, read)
        const source = await read(path)
        const text = clip(source)
        const links = new Set<string>()
        for (const match of source.matchAll(/\[\[([^\]\n|#]+)(?:[|#][^\]\n]*)?\]\]/gu)) {
          const target = match[1]?.trim()
          if (target) links.add(target)
          if (links.size > maxItems) break
        }
        return { data: { path, text, links: [...links].slice(0, maxItems) }, more: text !== source || links.size > maxItems }
      },
    }),
    operation({
      id: 'notes.append', title: { en: 'Append to note', zh: '追加笔记' }, effect: 'write',
      description: 'Append Markdown to a vault-relative .md note or create it if missing. Never replaces an existing note.',
      input: z.strictObject({ path: note, markdown: z.string().min(1) }),
      preview: input => `Obsidian · ${input.path}\n\n${input.markdown}`,
      async run({ http }, { path, markdown }) {
        await http.send({ path: 'vault/{+path}', params: { path }, method: 'POST', body: { type: 'text/markdown', data: markdown } })
        return { data: { path } }
      },
    }),
  ],
  results: {
    'folders.list': fileView,
    'notes.read': { kind: 'document', format: 'markdown', title: 'path', text: 'text' },
  },
})
