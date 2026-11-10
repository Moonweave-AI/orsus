import { expect, it } from 'vitest'
import { slashBlock, unitForMedia } from '../src/client/store-helpers.ts'

it('addresses each media family with the unit its viewer selects by', () => {
  expect([
    'application/pdf', 'image/png', 'audio/mpeg', 'video/mp4', 'text/csv',
    'application/vnd.ms-excel.sheet', 'text/javascript', 'application/typescript', 'text/x-python',
    'application/json', 'text/x-rust', 'text/markdown', 'application/octet-stream',
  ].map(unitForMedia)).toEqual([
    'page', 'rect', 'time', 'time', 'cell', 'cell', 'line', 'line', 'line', 'line', 'line', 'char', 'none',
  ])
})

it('builds the block for every English and Chinese slash command and rejects unknown ones', () => {
  const type = (command: string) => slashBlock(command, 'page-1')
  const commands = {
    todo: 'todo', 待办: 'todo', toggle: 'toggle', 折叠: 'toggle', callout: 'callout', 标注: 'callout',
    columns: 'columns', 分栏: 'columns', table: 'table', 表格: 'table', divider: 'divider', 分割线: 'divider',
    formula: 'equation', 公式: 'equation', image: 'image', 图片: 'image', video: 'video', 视频: 'video',
    file: 'file', 文件: 'file', page: 'reference', 页面: 'reference', database: 'reference', 数据库: 'reference',
    chart: 'reference', 图表: 'reference',
  }
  for (const [command, expected] of Object.entries(commands)) expect(type(command)?.type).toBe(expected)
  expect(type('bookmark https://example.test/a b')).toMatchObject({ type: 'bookmark', uri: 'https://example.test/a b' })
  expect(type('书签 https://example.test')).toMatchObject({ type: 'bookmark', title: 'https://example.test' })
  expect(type('button Run')).toMatchObject({ type: 'button', label: 'Run', action: null })
  expect(type('按钮 运行')).toMatchObject({ type: 'button', label: '运行' })
  expect(type('synced source-page')).toMatchObject({ type: 'synced', sourcePageId: 'source-page' })
  expect(type('同步 ')).toMatchObject({ type: 'synced', sourcePageId: '' })
  expect(type('embed agent-1')).toMatchObject({ type: 'agentEmbed', agentId: 'agent-1' })
  expect(type('嵌入 ')).toBeNull()
  expect(type('embed')).toBeNull()
  expect(type('unknown')).toBeNull()
  expect(type('todo')).toMatchObject({ type: 'todo', checked: false })
  expect(type('page')).toMatchObject({ pageId: 'page-1' })
})
