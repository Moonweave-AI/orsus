/**
 * Penpot RPC API app definition: teams, projects, design files, search, and comment threads.
 * @module
 */

import type { AppPresentation, StateField } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import type { OperationDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const uuid = z.uuid()

const Profile = z.object({
  id: z.string().min(1),
  fullname: z.string().nullish(),
  email: z.string().nullish(),
  defaultTeamId: z.string().nullish(),
  defaultProjectId: z.string().nullish(),
})

const Team = z.object({
  id: z.string(),
  name: z.string(),
  isDefault: z.boolean().nullish(),
  createdAt: z.string().nullish(),
  modifiedAt: z.string().nullish(),
})

const Project = z.object({
  id: z.string(),
  teamId: z.string().nullish(),
  name: z.string(),
  isDefault: z.boolean().nullish(),
  isPinned: z.boolean().nullish(),
  count: z.number().int().nullish(),
  modifiedAt: z.string().nullish(),
})

const FileSummary = z.object({
  id: z.string(),
  projectId: z.string().nullish(),
  projectName: z.string().nullish(),
  name: z.string(),
  revn: z.number().int().nullish(),
  isShared: z.boolean().nullish(),
  createdAt: z.string().nullish(),
  modifiedAt: z.string().nullish(),
})

const PageIndexEntry = z.object({
  id: z.string().nullish(),
  name: z.string().nullish(),
  objects: z.record(z.string(), z.unknown()).nullish(),
})

const FileDetail = FileSummary.extend({
  data: z.object({
    pages: z.array(z.string()).nullish(),
    pagesIndex: z.record(z.string(), PageIndexEntry).nullish(),
  }).nullish(),
})

const CommentThread = z.object({
  id: z.string(),
  fileId: z.string().nullish(),
  pageId: z.string().nullish(),
  pageName: z.string().nullish(),
  seqn: z.number().int().nullish(),
  content: z.string().nullish(),
  isResolved: z.boolean().nullish(),
  countComments: z.number().int().nullish(),
  ownerId: z.string().nullish(),
  createdAt: z.string().nullish(),
  modifiedAt: z.string().nullish(),
})

const CreatedComment = z.object({
  id: z.string(),
  threadId: z.string().nullish(),
  content: z.string().nullish(),
  ownerId: z.string().nullish(),
  createdAt: z.string().nullish(),
})

function fileRow(file: z.infer<typeof FileSummary>) {
  return {
    id: file.id,
    name: file.name,
    projectId: file.projectId ?? '',
    ...file.projectName == null ? {} : { projectName: file.projectName },
    ...file.revn == null ? {} : { revision: file.revn },
    ...file.isShared == null ? {} : { shared: file.isShared },
    ...file.modifiedAt == null ? {} : { modified: file.modifiedAt },
  }
}

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'teams.list',
    title: { en: 'List teams', zh: '列出团队' },
    description: 'List Penpot teams accessible to the signed-in account with their ids, names, and default flag.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const teams = await http.json(z.array(Team), {
        method: 'POST',
        path: 'api/rpc/command/get-teams',
        json: {},
      })
      return {
        more: teams.length > maxItems,
        data: teams.slice(0, maxItems).map(team => ({
          id: team.id,
          name: team.name,
          isDefault: team.isDefault ?? false,
          ...team.modifiedAt == null ? {} : { modified: team.modifiedAt },
        })),
      }
    },
  }),
  operation({
    id: 'projects.list',
    title: { en: 'List projects', zh: '列出项目' },
    description: 'List projects in one Penpot team or across accessible teams with their ids, names, file counts, and update times.',
    effect: 'read',
    input: z.strictObject({
      teamId: uuid.optional().describe('Team UUID from teams.list; lists projects across accessible teams when omitted'),
    }),
    async run({ http, maxItems }, { teamId }) {
      const teamIds = teamId !== undefined
        ? [teamId]
        : (await http.json(z.array(Team), { method: 'POST', path: 'api/rpc/command/get-teams', json: {} })).map(team => team.id)
      const collected: Array<{
        readonly id: string
        readonly name: string
        readonly teamId: string
        readonly isDefault: boolean
        readonly files?: number
        readonly modified?: string
      }> = []
      let more = false
      for (const currentTeamId of teamIds) {
        if (collected.length > maxItems) {
          more = true
          break
        }
        const projects = await http.json(z.array(Project), {
          method: 'POST',
          path: 'api/rpc/command/get-projects',
          json: { teamId: currentTeamId },
        })
        for (const project of projects) {
          collected.push({
            id: project.id,
            name: project.name,
            teamId: project.teamId ?? currentTeamId,
            isDefault: project.isDefault ?? false,
            ...project.count == null ? {} : { files: project.count },
            ...project.modifiedAt == null ? {} : { modified: project.modifiedAt },
          })
        }
      }
      return {
        more: more || collected.length > maxItems,
        data: collected.slice(0, maxItems),
      }
    },
  }),
  operation({
    id: 'files.list',
    title: { en: 'List project files', zh: '列出项目文件' },
    description: 'List design files inside one Penpot project with their ids, names, revision numbers, and update times.',
    effect: 'read',
    input: z.strictObject({
      projectId: uuid.describe('Project UUID from projects.list'),
    }),
    async run({ http, maxItems }, { projectId }) {
      const files = await http.json(z.array(FileSummary), {
        method: 'POST',
        path: 'api/rpc/command/get-project-files',
        json: { projectId },
      })
      return {
        more: files.length > maxItems,
        data: files.slice(0, maxItems).map(fileRow),
      }
    },
  }),
  operation({
    id: 'files.search',
    title: { en: 'Search files', zh: '搜索文件' },
    description: 'Search Penpot design files in a team by name.',
    effect: 'read',
    input: z.strictObject({
      teamId: uuid.describe('Team UUID to search within'),
      searchTerm: z.string().min(1).describe('Text to match against file names'),
    }),
    async run({ http, maxItems }, input) {
      const files = await http.json(z.array(FileSummary), {
        method: 'POST',
        path: 'api/rpc/command/search-files',
        json: { teamId: input.teamId, searchTerm: input.searchTerm },
      })
      return {
        more: files.length > maxItems,
        data: files.slice(0, maxItems).map(fileRow),
      }
    },
  }),
  operation({
    id: 'files.read',
    title: { en: 'Read a file summary', zh: '查看文件结构' },
    description: 'Read one Penpot design file by id, returning its metadata and page list with object counts.',
    effect: 'read',
    input: z.strictObject({
      fileId: uuid.describe('File UUID'),
    }),
    async run({ http }, { fileId }) {
      const file = await http.json(FileDetail, {
        method: 'POST',
        path: 'api/rpc/command/get-file',
        json: { id: fileId },
      })
      const index = file.data?.pagesIndex ?? {}
      const pageIds = file.data?.pages ?? Object.keys(index)
      const pages = pageIds.map((pageId) => {
        const entry = index[pageId]
        return {
          id: entry?.id ?? pageId,
          name: entry?.name ?? '',
          objects: entry?.objects == null ? 0 : Object.keys(entry.objects).length,
        }
      })
      return {
        data: {
          ...fileRow(file),
          pages,
        },
      }
    },
  }),
  operation({
    id: 'comments.list',
    title: { en: 'List comment threads', zh: '列出评论主题' },
    description: 'List comment threads on a Penpot design file with their thread ids, pages, content, resolved state, and reply counts.',
    effect: 'read',
    input: z.strictObject({
      fileId: uuid.describe('File UUID'),
    }),
    async run({ http, maxItems }, { fileId }) {
      const threads = await http.json(z.array(CommentThread), {
        method: 'POST',
        path: 'api/rpc/command/get-comment-threads',
        json: { fileId },
      })
      return {
        more: threads.length > maxItems,
        data: threads.slice(0, maxItems).map(thread => ({
          id: thread.id,
          ...thread.seqn == null ? {} : { number: thread.seqn },
          ...thread.pageId == null ? {} : { pageId: thread.pageId },
          ...thread.pageName == null ? {} : { pageName: thread.pageName },
          content: clip(thread.content, 2_000),
          resolved: thread.isResolved ?? false,
          replies: thread.countComments ?? 0,
          ...thread.modifiedAt == null ? {} : { modified: thread.modifiedAt },
        })),
      }
    },
  }),
  operation({
    id: 'files.create',
    title: { en: 'Create a file', zh: '新建设计文件' },
    description: 'Create a new Penpot design file inside a project. Returns the created file id and metadata.',
    effect: 'write',
    input: z.strictObject({
      projectId: uuid.describe('Project UUID'),
      name: z.string().min(1).max(250).describe('New design file name'),
    }),
    preview: input => `Create Penpot file "${input.name}" in project ${input.projectId}`,
    async run({ http }, input) {
      const file = await http.json(FileSummary, {
        method: 'POST',
        path: 'api/rpc/command/create-file',
        json: { projectId: input.projectId, name: input.name },
      })
      return { data: fileRow(file) }
    },
  }),
  operation({
    id: 'files.rename',
    title: { en: 'Rename a file', zh: '重命名设计文件' },
    description: 'Rename an existing Penpot design file.',
    effect: 'write',
    input: z.strictObject({
      fileId: uuid.describe('File UUID'),
      name: z.string().min(1).max(250).describe('New file name'),
    }),
    preview: input => `Rename Penpot file ${input.fileId} to "${input.name}"`,
    async run({ http }, input) {
      await http.send({
        method: 'POST',
        path: 'api/rpc/command/rename-file',
        json: { id: input.fileId, name: input.name },
      })
      return { data: { id: input.fileId, name: input.name, renamed: true } }
    },
  }),
  operation({
    id: 'files.delete',
    title: { en: 'Delete a file', zh: '删除设计文件' },
    description: 'Delete a Penpot design file by id.',
    effect: 'delete',
    input: z.strictObject({
      fileId: uuid.describe('File UUID'),
    }),
    preview: input => `Delete Penpot file ${input.fileId}`,
    async run({ http }, { fileId }) {
      await http.send({
        method: 'POST',
        path: 'api/rpc/command/delete-file',
        json: { id: fileId },
      })
      return { data: { id: fileId, deleted: true } }
    },
  }),
  operation({
    id: 'comments.reply',
    title: { en: 'Reply to a comment thread', zh: '回复评论主题' },
    description: 'Post a reply comment to an existing Penpot comment thread.',
    effect: 'send',
    input: z.strictObject({
      threadId: uuid.describe('Comment thread UUID from comments.list'),
      content: z.string().min(1).max(4_000).describe('Comment reply text'),
    }),
    preview: input => `Reply to Penpot comment thread ${input.threadId}\n\n${input.content}`,
    async run({ http }, input) {
      const comment = await http.json(CreatedComment, {
        method: 'POST',
        path: 'api/rpc/command/create-comment',
        json: { threadId: input.threadId, content: input.content },
      })
      return {
        data: {
          id: comment.id,
          threadId: comment.threadId ?? input.threadId,
          content: clip(comment.content ?? input.content, 2_000),
          ...comment.createdAt == null ? {} : { created: comment.createdAt },
        },
      }
    },
  }),
]

const COMMENT_STATE: StateField = {
  field: 'resolved',
  values: {
    false: { label: { en: 'Open', zh: '未解决' }, tone: 'active' },
    true: { label: { en: 'Resolved', zh: '已解决' }, tone: 'good' },
  },
}

const presentation: AppPresentation = {
  accent: '#000000',
  views: [
    {
      id: 'projects',
      title: { en: 'Projects', zh: '项目' },
      operation: 'projects.list',
      input: {},
      empty: { en: 'No projects', zh: '暂无项目' },
    },
    {
      id: 'teams',
      title: { en: 'Teams', zh: '团队' },
      operation: 'teams.list',
      input: {},
      empty: { en: 'No teams', zh: '暂无团队' },
    },
  ],
  results: {
    'teams.list': { kind: 'items', title: 'name', details: ['id'] },
    'projects.list': { kind: 'items', title: 'name', details: ['teamId'] },
    'files.list': { kind: 'files', name: 'name', folder: 'projectId' },
    'files.search': { kind: 'files', name: 'name', folder: 'projectId' },
    'files.read': { kind: 'items', rows: 'pages', title: 'name', details: ['objects'] },
    'comments.list': { kind: 'items', title: 'content', details: ['replies'], state: COMMENT_STATE },
  },
  drafts: {
    'files.create': { kind: 'entry', place: 'projectId', title: 'name' },
    'comments.reply': { kind: 'message', to: ['threadId'], text: 'content' },
  },
  scope: {
    title: { en: 'Projects', zh: '项目' },
    operation: 'projects.list',
    input: {},
    value: 'id',
    label: 'name',
    parameter: 'projectId',
  },
}

/** The Penpot app. */
export const penpot = defineApp({
  id: 'penpot',
  name: 'Penpot',
  summary: { en: 'Collaborative design files, projects, and comments on Penpot', zh: 'Penpot 上的协作设计文件、项目与评论' },
  family: 'design',
  cost: 'free',
  mark: 'penpot',
  server: { kind: 'self-hosted', placeholder: 'https://design.example.com', defaultUrl: 'https://design.penpot.app' },
  auth: [
    tokenAuth({
      prefix: 'Token ',
      help: {
        en: 'In Penpot open Your account › Access tokens, create a personal access token, and paste it here.',
        zh: '在 Penpot 中打开「我的账户 › 访问令牌」，创建个人访问令牌并粘贴到这里。',
      },
    }),
  ],
  operations,
  presentation,
  examples: [
    { en: 'List the projects and recent design files in my team', zh: '列出我团队中的项目和最近的设计文件' },
    { en: 'Read the open comment threads on the checkout prototype file', zh: '查看结账原型文件上未解决的评论主题' },
    { en: 'Create a new Penpot file named Mobile Onboarding in the App project', zh: '在 App 项目中新建名为 Mobile Onboarding 的 Penpot 文件' },
  ],
  tested: 'RPC API v2.20 (documentation of December 2026)',
  async check({ http }) {
    const profile = await http.json(Profile, {
      method: 'POST',
      path: 'api/rpc/command/get-profile',
      json: {},
    })
    const account = profile.fullname?.trim() || profile.email?.trim() || profile.id
    return { account }
  },
})
