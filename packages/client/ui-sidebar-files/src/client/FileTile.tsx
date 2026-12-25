/** Compact file artwork and sizes shared by both file explorers. */
import type { CSSProperties } from 'react'
import { FileTypeIcon, classifyFileType, fileExtension } from '@moonweaveai/orsus-client-ui-primitives'
import css from './FilesBody.module.css'

const sizeFormat = (unit: string, factor: number) => ({
  factor, format: new Intl.NumberFormat(undefined, { style: 'unit', unit, unitDisplay: 'narrow', maximumFractionDigits: 1 }),
})
const largeSizeFormats = [sizeFormat('gigabyte', 1000 ** 3), sizeFormat('megabyte', 1000 ** 2), sizeFormat('kilobyte', 1000)]
const byteFormat = sizeFormat('byte', 1)

/**
 * Format an available regular file's byte size for the tree.
 * @param bytes - Host-reported byte size.
 * @returns A compact size with its unit.
 */
export function displaySize(bytes: number): string {
  const entry = largeSizeFormats.find(({ factor }) => bytes >= factor) ?? byteFormat
  return entry.format.format(bytes / entry.factor)
}

const fileTileHues: Readonly<Record<string, string>> = {
  ts: 'sky', tsx: 'sky', js: 'sky', jsx: 'sky', mjs: 'sky',
  md: 'violet', mdx: 'violet', txt: 'violet',
  json: 'amber', yml: 'amber', yaml: 'amber', toml: 'amber',
  css: 'rose', scss: 'rose', html: 'rose',
  png: 'emerald', jpg: 'emerald', jpeg: 'emerald', svg: 'emerald', gif: 'emerald', webp: 'emerald',
  pdf: 'orange',
  py: 'teal', rs: 'teal', go: 'teal', sh: 'teal',
}

/**
 * Show the file's category tint and native type glyph.
 * @param props - Entry filename used to select artwork.
 * @returns A decorative file icon.
 */
export function FileTile({ name }: { readonly name: string }) {
  const hue = fileTileHues[fileExtension(name).toLowerCase()] ?? 'slate'
  const style = {
    '--file-tile-fill': `var(--dsw-cat-${hue}-tint)`,
    '--file-tile-ring': `var(--dsw-cat-${hue}-ring)`,
  } as CSSProperties
  return <span className={css.tile} style={style} aria-hidden="true"><FileTypeIcon kind={classifyFileType(name)} size={11} /></span>
}
