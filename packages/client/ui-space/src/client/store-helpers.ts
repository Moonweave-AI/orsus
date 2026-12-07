/**
 * Pure helpers for the Space screen store.
 * @module @moonweaveai/cantilune-client-ui-space/client/store-helpers
 */

import { randomUUID } from '@moonweaveai/cantilune-util-crypto'
import type { SpaceBlock } from './store-types.ts'

/**
 * Choose the selection unit a reference to this media type addresses.
 * @param mediaType - MIME type of the referenced page body.
 * @returns the range unit name, or `none` when the type has no addressable positions.
 */
export function unitForMedia(mediaType: string): string {
  if (mediaType.includes('pdf')) return 'page'
  if (mediaType.startsWith('image/')) return 'rect'
  if (mediaType.startsWith('audio/') || mediaType.startsWith('video/')) return 'time'
  if (mediaType.includes('csv') || mediaType.includes('sheet')) return 'cell'
  if (
    mediaType.includes('javascript') ||
    mediaType.includes('typescript') ||
    mediaType.includes('python') ||
    mediaType.includes('json') ||
    mediaType.startsWith('text/x-')
  )
    return 'line'
  return mediaType.startsWith('text/') ? 'char' : 'none'
}

/**
 * Build the block a slash command inserts.
 * @param command - command text after the slash, in English or Chinese.
 * @param pageId - open page, used by reference and synced blocks.
 * @returns the new block, or null when the command inserts nothing.
 */
export function slashBlock(command: string, pageId: string): SpaceBlock | null {
  const id = randomUUID()
  if (command === '待办' || command === 'todo') return { id, type: 'todo', checked: false, text: '' }
  if (command === '折叠' || command === 'toggle') return { id, type: 'toggle', text: '' }
  if (command === '标注' || command === 'callout') return { id, type: 'callout', tone: 'info', text: '' }
  if (command.startsWith('书签 ') || command.startsWith('bookmark ')) {
    const uri = command.split(' ').slice(1).join(' ')
    return { id, type: 'bookmark', uri, title: uri }
  }
  if (command.startsWith('按钮 ') || command.startsWith('button '))
    return { id, type: 'button', label: command.split(' ').slice(1).join(' '), action: null }
  if (command === '分栏' || command === 'columns') return { id, type: 'columns', left: '', right: '' }
  if (command === '表格' || command === 'table') return { id, type: 'table', rows: [['']] }
  if (command.startsWith('同步 ') || command.startsWith('synced ')) {
    const [, sourcePageId = pageId] = command.split(' ')
    return { id, type: 'synced', sourcePageId, blockId: id }
  }
  if (command.startsWith('嵌入 ') || command.startsWith('embed ')) {
    const agentId = command.split(' ')[1]
    if (agentId === undefined || agentId === '') return null
    return { id, type: 'agentEmbed', agentId }
  }
  if (command === '分割线' || command === 'divider') return { id, type: 'divider' }
  if (command === '公式' || command === 'formula') return { id, type: 'equation', text: '' }
  if (command === '图片' || command === 'image') return { id, type: 'image', uri: '', title: command }
  if (command === '视频' || command === 'video') return { id, type: 'video', uri: '' }
  if (command === '文件' || command === 'file') return { id, type: 'file', uri: '', title: command }
  if (
    command === '页面' ||
    command === 'page' ||
    command === '数据库' ||
    command === 'database' ||
    command === '图表' ||
    command === 'chart'
  ) {
    return { id, type: 'reference', pageId }
  }
  return null
}
