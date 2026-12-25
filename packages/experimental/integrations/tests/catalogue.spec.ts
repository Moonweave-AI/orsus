import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { APP_FAMILIES, type CatalogueEntry } from '../src/types.ts'

const entries = JSON.parse(readFileSync(new URL('../catalogue.json', import.meta.url), 'utf8')) as CatalogueEntry[]

const APP_IDS = [
  'forgejo', 'gitea', 'gitlab', 'github', 'mattermost', 'zulip', 'matrix', 'ntfy', 'vikunja', 'plane', 'openproject',
  'bookstack', 'joplin', 'nextcloud', 'webdav', 's3', 'mail', 'calendar', 'paperless', 'freshrss', 'miniflux', 'zotero',
  'grobid', 'kroki', 'penpot', 'grafana', 'prometheus', 'uptime-kuma', 'metabase', 'searxng', 'postgresql', 'ollama',
  'openai-compatible', 'mlflow',
]

// Product names of the excluded and pending sheet of the reviewed list.
const EXCLUDED = [
  'Composio', 'Nango', 'Truto', 'Unified.to', 'Pipedream Connect', 'Merge', 'Arcade.dev', 'StackOne',
  'Paragon ActionKit', 'Auth0 Token Vault', 'Apideck', 'Rutter', 'Codat', 'Kombo', 'Finch', 'n8n', 'Windmill',
  'Browserbase', 'Kernel', 'Airtop', 'Browser Use Cloud', 'Airbyte', 'Nomad 1.x/2.x',
  'Open WebUI (current version)', 'Outline', 'Cal.com', 'Redis', 'Sentry self-hosted', 'MinIO', 'OpenObserve',
  'Official Remote MCP', 'Smithery / hosted MCP marketplace',
]

describe('product catalogue', () => {
  it('lists every reviewed product once, by admission', () => {
    expect(entries).toHaveLength(208)
    expect(entries.filter(entry => entry.admission === 'open')).toHaveLength(135)
    expect(entries.filter(entry => entry.admission === 'account')).toHaveLength(73)
    expect(new Set(entries.map(entry => entry.id)).size).toBe(entries.length)
    expect(new Set(entries.map(entry => entry.name)).size).toBe(entries.length)
  })

  it('describes each product in both languages with a known family and an https address', () => {
    for (const entry of entries) {
      expect(entry.summary.en, entry.id).toMatch(/^[A-Z0-9].{10,100}\.$/)
      expect(entry.summary.zh, entry.id).toMatch(/\p{Script=Han}.*。$/u)
      expect(APP_FAMILIES, entry.id).toContain(entry.family)
      expect(entry.upstream, entry.id).toMatch(/^https:\/\//)
      expect(entry.license, entry.id).not.toBe('')
    }
    expect(new Set(entries.map(entry => entry.summary.en)).size).toBe(entries.length)
    expect(new Set(entries.map(entry => entry.summary.zh)).size).toBe(entries.length)
  })

  it('charges nothing for open entries and never calls a vendor service free', () => {
    for (const entry of entries) {
      expect(entry.cost === 'free', entry.id).toBe(entry.admission === 'open')
    }
  })

  it('leaves out excluded products and names only known app definitions', () => {
    const names = entries.map(entry => entry.name)
    for (const name of EXCLUDED) expect(names).not.toContain(name)
    for (const entry of entries) {
      if (entry.app !== undefined) expect(APP_IDS, entry.id).toContain(entry.app)
    }
    expect(APP_IDS.filter(app => !entries.some(entry => entry.app === app))).toEqual([])
  })
})
