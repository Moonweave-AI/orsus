/** Compact file artwork and sizes shared by both file explorers. */
import type { CSSProperties } from 'react'
import { FileTypeIcon, classifyFileType, fileExtension } from '@moonweaveai/dsh-client-ui-primitives'
import css from './FilesBody.module.css'

const sizeFormats = [
  { unit: 'gigabyte', factor: 1000 ** 3 },
  { unit: 'megabyte', factor: 1000 ** 2 },
  { unit: 'kilobyte', factor: 1000 },
  { unit: 'byte', factor: 1 },
].map(({ unit, factor }) => ({
  factor, format: new Intl.NumberFormat(undefined, { style: 'unit', unit, unitDisplay: 'narrow', maximumFractionDigits: 1 }),
}))

/**
 * Format an available regular file's byte size for the tree.
 * @param bytes - Host-reported byte size.
 * @returns A compact size with its unit.
 */
export function displaySize(bytes: number): string {
  const entry = sizeFormats.find(({ factor }) => bytes >= factor) ?? sizeFormats.at(-1)
  return entry === undefined ? '' : entry.format.format(bytes / entry.factor)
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
    '--file-tile-fill': `var(--dsx-cat-${hue}-tint)`,
    '--file-tile-ring': `var(--dsx-cat-${hue}-ring)`,
  } as CSSProperties
  return <span className={css.tile} style={style} aria-hidden="true"><FileTypeIcon kind={classifyFileType(name)} size={11} /></span>
}
