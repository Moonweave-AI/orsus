/** A connected repository account as the `integrations` directory answers it. */
import type { DirectorySlice } from '../src/client/automations/apps.ts'

const pair = (en: string) => ({ en, zh: en })

export const directory: DirectorySlice = {
  apps: [{
    id: 'gitea', name: 'Gitea', family: 'gitea',
    triggers: [{ id: 'issue.opened', title: pair('Issue opened'), fields: { title: pair('Title') } }],
    operations: [
      { id: 'issue.list', title: pair('List issues'), effect: 'read', input: { type: 'object', properties: {} } },
      {
        id: 'comment.add', title: pair('Comment'), effect: 'write',
        input: { type: 'object', required: ['body'], properties: { body: { type: 'string', title: 'body' }, private: { type: 'boolean' } } },
      },
    ],
  }],
  connections: [{ id: 'c1', app: 'gitea', label: 'Work repo' }],
}
