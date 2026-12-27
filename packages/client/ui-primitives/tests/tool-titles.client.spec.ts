/** The shared tool-title table: what a person reads instead of a tool's wire name. */
import { describe, expect, it } from 'vitest'
import { pluginDisplayName, TOOL_TITLE_KEYS, toolDisplayName, toolTitlesEn, toolTitlesZh } from '../src/tool-titles.ts'

describe('toolDisplayName', () => {
  it('reads a shipped tool from the table in both languages', () => {
    expect(toolDisplayName('browser_snapshot', 'en')).toBe(toolTitlesEn['tool.title.browserRead'])
    expect(toolDisplayName('browser_snapshot', 'zh-CN')).toBe(toolTitlesZh['tool.title.browserRead'])
  })

  it('names the words of a tool the table does not know', () => {
    expect(toolDisplayName('sync_allThings-now', 'en')).toBe('Sync all things now')
    expect(toolDisplayName('sync_allThings-now', 'zh')).toBe('工具 sync all things now')
    expect(toolDisplayName('constructor', 'en')).toBe('Constructor')
    expect(toolDisplayName('', 'en')).toBe('Tool')
  })

  it('names the server and the words of an MCP tool', () => {
    expect(toolDisplayName('mcp__linear__create_issue', 'en')).toBe('Linear: create issue')
    expect(toolDisplayName('mcp__linear__create_issue', 'zh')).toBe('Linear：create issue')
  })

  it('has an English and a Chinese title for every listed tool', () => {
    for (const [name, key] of Object.entries(TOOL_TITLE_KEYS)) {
      expect(toolTitlesEn[key], name).toBeTruthy()
      expect(toolTitlesZh[key], name).toBeTruthy()
    }
    expect(Object.keys(toolTitlesEn)).toEqual(Object.keys(toolTitlesZh))
  })

  it('names a plugin without its scope and product prefix', () => {
    expect(pluginDisplayName('@moonweaveai/orsus-tool-terminal')).toBe('Terminal')
    expect(pluginDisplayName('connector:google-mail')).toBe('Google mail')
  })
})
