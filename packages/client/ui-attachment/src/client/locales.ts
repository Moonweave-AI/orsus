/** `attachment-gallery` namespace dictionaries for media tool cards and image controls. */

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
  'tool.imageGenerate.call': '生成图片',
  'tool.imageGenerate.result': '图片已生成',
  'tool.imageEdit.call': '编辑图片',
  'tool.imageEdit.result': '图片已编辑',
  'tool.speechSynthesize.call': '合成语音',
  'tool.speechSynthesize.result': '语音已合成',
  'tool.stopped': '{title} · 已停止',
  'tool.failed': '{title}失败',
  'tool.inspect': '查看调用',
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
  'tool.imageGenerate.call': 'Generate images',
  'tool.imageGenerate.result': 'Generated images',
  'tool.imageEdit.call': 'Edit image',
  'tool.imageEdit.result': 'Edited image',
  'tool.speechSynthesize.call': 'Synthesize speech',
  'tool.speechSynthesize.result': 'Synthesized speech',
  'tool.stopped': '{title} · Stopped',
  'tool.failed': '{title} failed',
  'tool.inspect': 'Inspect call',
}

/** Union of this namespace's dictionary keys. */
export type AttachmentGalleryKey = keyof typeof zh
