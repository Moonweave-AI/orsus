/** `attachment-gallery` namespace dictionaries: the generated-image grid and its image controls. */

/** Dictionary namespace owned by the generated-image gallery. */
export const NS = 'attachment-gallery'

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'gallery.title': '生成了 {count} 张图片',
  'image.label': '图片',
  'image.openOriginal': '查看原图',
  'image.openOriginalLabel': '查看原图：{label}',
  'image.loading': '加载中…',
  'image.loadFailed': '加载失败，点击重试',
  'image.preview': '图片预览',
  'image.closePreview': '关闭预览',
}

/** English dictionary. */
export const en: Record<AttachmentGalleryKey, string> = {
  'gallery.title': '{count} generated images',
  'image.label': 'Image',
  'image.openOriginal': 'View original',
  'image.openOriginalLabel': 'View original: {label}',
  'image.loading': 'Loading…',
  'image.loadFailed': 'Failed to load. Click to retry',
  'image.preview': 'Image preview',
  'image.closePreview': 'Close preview',
}

/** Union of this namespace's dictionary keys. */
export type AttachmentGalleryKey = keyof typeof zh
