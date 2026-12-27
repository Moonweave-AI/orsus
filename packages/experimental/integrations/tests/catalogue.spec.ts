import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { APP_FAMILIES, type CatalogueEntry } from '../src/types.ts'

const entries = JSON.parse(readFileSync(new URL('../catalogue.json', import.meta.url), 'utf8')) as CatalogueEntry[]

// Product names of the excluded and pending sheet of the reviewed list.
const EXCLUDED = [
  'Composio', 'Nango', 'Truto', 'Unified.to', 'Pipedream Connect', 'Merge', 'Arcade.dev', 'StackOne',
  'Paragon ActionKit', 'Auth0 Token Vault', 'Apideck', 'Rutter', 'Codat', 'Kombo', 'Finch', 'n8n', 'Windmill',
  'Browserbase', 'Kernel', 'Airtop', 'Browser Use Cloud', 'Airbyte', 'Nomad 1.x/2.x',
  'Open WebUI (current version)', 'Outline', 'Cal.com', 'Redis', 'Sentry self-hosted', 'MinIO', 'OpenObserve',
  'Official Remote MCP', 'Smithery / hosted MCP marketplace',
]

describe('product catalogue', () => {
  it('lists only connectable products with unique identifiers, names, and marks', () => {
    expect(entries.length).toBeGreaterThanOrEqual(240)
    expect(entries.every(entry => typeof entry.app === 'string' && entry.app.trim() !== '')).toBe(true)
    expect(entries.every(entry => typeof entry.mark === 'string' && entry.mark.trim() !== '')).toBe(true)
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

  it('leaves out excluded products and distinguishes each account in a product family', () => {
    const names = entries.map(entry => entry.name)
    for (const name of EXCLUDED) expect(names).not.toContain(name)
    for (const app of ['wechat', 'qq', 'contacts', 'google-docs', 'google-slides', 'google-sheets', 'onedrive', 'sharepoint', 'crossref', 'pinterest', 'vscode', 'arxiv']) {
      expect(entries.filter(entry => entry.app === app)).toHaveLength(1)
    }
  })
})
