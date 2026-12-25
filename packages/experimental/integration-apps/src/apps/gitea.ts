/** Gitea: repositories, issues, and pull requests. */

import { defineApp } from '@moonweaveai/orsus-experimental-integrations/define'
import { giteaAuth, giteaCheck, giteaEvents, giteaOperations, giteaPresentation } from './gitea-family.ts'

/** The Gitea app. */
export const gitea = defineApp({
  id: 'gitea',
  name: 'Gitea',
  summary: { en: 'Repositories, issues, and pull requests on your own server', zh: '自有服务器上的仓库、议题与合并请求' },
  family: 'code',
  cost: 'free',
  mark: 'gitea',
  server: { kind: 'self-hosted', placeholder: 'https://git.example.com' },
  auth: giteaAuth,
  operations: giteaOperations,
  events: giteaEvents({ signatureHeader: 'x-gitea-signature', eventHeader: 'x-gitea-event' }),
  presentation: giteaPresentation('#609926'),
  examples: [
    { en: 'Review the newest open pull request in acme/web and point out what could break', zh: '审查 acme/web 最新打开的合并请求，指出可能出错的地方' },
    { en: 'Find open bug issues in acme/web and group them by area', zh: '查找 acme/web 中未关闭的缺陷议题并按模块归类' },
    { en: 'Summarize what changed across open pull requests in our Gitea repositories', zh: '总结我们 Gitea 仓库中未合并请求的改动内容' },
  ],
  tested: 'Gitea 28.5.0',
  check: giteaCheck,
})
