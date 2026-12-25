/** Forgejo: repositories, issues, and pull requests. */

import { defineApp } from '@moonweaveai/orsus-experimental-integrations/define'
import { giteaAuth, giteaCheck, giteaEvents, giteaOperations, giteaPresentation } from './gitea-family.ts'

/** The Forgejo app. */
export const forgejo = defineApp({
  id: 'forgejo',
  name: 'Forgejo',
  summary: { en: 'Repositories, issues, and pull requests on your own server', zh: '自有服务器上的仓库、议题与合并请求' },
  family: 'code',
  cost: 'free',
  mark: 'forgejo',
  server: { kind: 'self-hosted', placeholder: 'https://git.example.com' },
  auth: giteaAuth,
  operations: giteaOperations,
  events: giteaEvents({ signatureHeader: 'x-forgejo-signature', eventHeader: 'x-forgejo-event' }),
  presentation: giteaPresentation('#fb923c'),
  examples: [
    { en: 'Review the newest open pull request in acme/web and tell me what could break', zh: '审查 acme/web 最新打开的合并请求，告诉我哪里可能出错' },
    { en: 'List open issues without an owner in acme/web and suggest one for each', zh: '列出 acme/web 中未指派负责人的议题，并分别建议负责人' },
    { en: 'Compare the open pull requests across our Forgejo repositories', zh: '对比我们各个 Forgejo 仓库中打开的合并请求' },
  ],
  tested: '15, 17',
  check: giteaCheck,
})
