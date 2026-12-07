/** Localized dictionaries for the polymorphic entity surface plugin (`entity-surface`). */

import type {} from '@moonweaveai/cantilune-client-ui-slots'

/** Dictionary namespace owned by this plugin. */
export const NS = 'entity-surface'

/** Simplified Chinese dictionary (source of truth for keys). */
export const zh = {
  deleted: '已删除',
  missing: '未找到',
  clickToPeek: '点击侧边预览 · ⌘点击打开',
  open: '打开',
  peek: '预览',
  triggerEntities: '空间实体',
  triggerWikilink: '引用实体',
} satisfies Record<string, string>

/** Key union for the `entity-surface` locale namespace. */
export type EntitySurfaceKey = keyof typeof zh

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Polymorphic entity surface copy. */
    'entity-surface': EntitySurfaceKey
  }
}

/** English dictionary, checked complete against the zh key set. */
export const en = {
  deleted: 'Deleted',
  missing: 'Not found',
  clickToPeek: 'Click to preview · ⌘Click to open',
  open: 'Open',
  peek: 'Preview',
  triggerEntities: 'Entities',
  triggerWikilink: 'Link entity',
} satisfies Record<EntitySurfaceKey, string>
