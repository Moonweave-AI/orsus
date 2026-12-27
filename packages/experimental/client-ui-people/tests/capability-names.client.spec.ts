/** The names an agent's permissions carry in the chips, the allowances, and the change log. */
import { describe, expect, it } from 'vitest'
import type { ActivityEntry } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { activityText } from '../src/client/Activity.tsx'
import { capabilityName, grantedCapabilities } from '../src/client/capability-names.ts'
import { t } from './support.client.tsx'

const plugins = [{ id: '@acme/notes', name: 'Notes', titleLocalized: { en: 'Notes app', zh: '笔记' } }]

describe('capability names', () => {
  it('names built-in tools, connectors, and plugins without an id', () => {
    expect(capabilityName(t, '@moonweaveai/orsus-experimental-tool-agent-bus')).toBe('Agent teamwork')
    expect(capabilityName(t, 'mcp:github')).toBe('GitHub')
    expect(capabilityName(t, 'mcp:linear')).toBe('MCP: linear')
    expect(capabilityName(t, '@acme/notes', plugins, 'zh-CN')).toBe('笔记')
    expect(capabilityName(t, '@acme/notes', plugins, 'en')).toBe('Notes app')
  })

  it('shows one entry for tools of the same capability, with every level granted and none that is off', () => {
    expect(grantedCapabilities(t, {
      '@moonweaveai/orsus-tool-fs': 'write', '@moonweaveai/orsus-tool-fs-search': 'read', 'files': 'write', '@moonweaveai/orsus-tool-web': 'off',
    })).toEqual([{ name: 'Files', levels: ['read', 'write'] }])
  })

  it('words the permission, the level, and the mode in the change log', () => {
    const entry = (key: string, params: Record<string, string>): ActivityEntry => ({
      id: 'a', at: 0, actor: { kind: 'human', id: 'yuki' }, op: 'setAccess', kind: 'routine', result: 'applied',
      target: { kind: 'person', id: 'x', label: 'x' }, text: { key, params }, undoable: true,
    } as ActivityEntry)
    expect(activityText(t, entry('people.access-set', { name: 'Scout', plugin: '@moonweaveai/orsus-tool-bash', level: 'ask' })))
      .toBe('Set Scout’s access to Shell to Ask')
    expect(activityText(t, entry('people.autonomy-set', { name: 'Scout', autonomy: 'full' })))
      .toBe('Set Scout’s permission mode to Full access')
  })
})
