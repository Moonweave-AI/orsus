/** Bounded OOXML text extraction. No macros, formula evaluation, HTML or external relationships. */
import { Unzip, UnzipInflate } from 'fflate'
import type { FileOfficePreview } from './runtime.tsx'

const MAX_ARCHIVE = 16 * 1024 * 1024
const MAX_XML = 4 * 1024 * 1024
const MAX_TOTAL = 16 * 1024 * 1024
const PART = /^(?:word\/document|ppt\/slides\/slide\d+|xl\/(?:workbook|sharedStrings|worksheets\/sheet\d+))\.xml$/

function parts(bytes: Uint8Array) {
  const entries = new Map<string, string>()
  let count = 0
  let total = 0
  const zip = new Unzip((entry) => {
    if (++count > 512) throw new Error('Too many Office parts')
    const entryName = entry.name.replaceAll('\\', '/').replace(/^\/+/u, '')
    if (!PART.test(entryName) && entryName !== 'xl/_rels/workbook.xml.rels') return
    let size = 0
    let xml = ''
    const decoder = new TextDecoder('utf-8', { fatal: true })
    entry.ondata = (error, data, final) => {
      if (error) throw error
      size += data.length
      total += data.length
      if (size > MAX_XML || total > MAX_TOTAL) throw new Error('Oversize Office XML')
      xml += decoder.decode(data, { stream: !final })
      if (final) entries.set(entryName, xml)
    }
    entry.start()
  })
  zip.register(UnzipInflate)
  for (let i = 0; i < bytes.length; i += 4096) zip.push(bytes.subarray(i, i + 4096), i + 4096 >= bytes.length)
  return entries
}

function parse(xml: string) {
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(xml) || xml.split('<', 100_001).length > 100_000) throw new Error('Unsupported Office XML')
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.querySelector('parsererror')) throw new Error('Invalid Office XML')
  return doc
}

function nodes(root: Element | Document, tag: string) {
  return Array.from(root.getElementsByTagNameNS('*', tag))
}

function inline(node: Element) {
  return nodes(node, 't').map(part => part.textContent).join('')
}

function column(ref: string | null, next: number): number {
  const letters = /^([A-Z]{1,3})\d+$/.exec(ref ?? '')?.[1]
  if (!letters) return next
  let result = 0
  for (const letter of letters) result = result * 26 + letter.charCodeAt(0) - 64
  return result - 1
}

/**
 * Read text and cells from a bounded local OOXML archive without contacting the Host.
 * @param blob - Local Office archive.
 * @param name - Filename identifying the OOXML application.
 * @returns Extracted text, slides or tables. Rejects unsupported or over-budget archives.
 */
export async function localOffice(blob: Blob, name: string): Promise<FileOfficePreview> {
  if (blob.size > MAX_ARCHIVE) throw new Error('Oversize Office file')
  const files = parts(new Uint8Array(await blob.arrayBuffer()))
  let truncated = false
  let remaining = 120_000
  const clip = (value: string) => {
    if (value.length > remaining) truncated = true
    const shown = value.slice(0, remaining)
    remaining -= shown.length
    return shown
  }
  const read = (key: string) => {
    const xml = files.get(key)
    if (!xml) throw new Error('Missing Office part')
    return parse(xml)
  }
  const list = (prefix: string) => [...files.keys()].filter(key => key.startsWith(prefix)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  const paragraphs = (key: string) => nodes(read(key), 'p').map(inline).filter(Boolean)
  if (/\.docx$/i.test(name)) {
    const text = clip(paragraphs('word/document.xml').join('\n'))
    if (text.trim()) return { format: 'docx', text, truncated }
  }
  if (/\.pptx$/i.test(name)) {
    const slides = list('ppt/slides/').map((key, i) => ({ index: i + 1, lines: paragraphs(key).map(clip).filter(Boolean) }))
    if (slides.some(slide => slide.lines.length > 0)) return { format: 'pptx', slides, truncated }
  }
  if (/\.xlsx$/i.test(name)) {
    const strings = files.has('xl/sharedStrings.xml') ? nodes(read('xl/sharedStrings.xml'), 'si').map(inline) : []
    const sheets: { name: string; rows: string[][] }[] = []
    const labels = new Map<string, string>()
    if (files.has('xl/workbook.xml') && files.has('xl/_rels/workbook.xml.rels')) {
      const links = new Map(nodes(read('xl/_rels/workbook.xml.rels'), 'Relationship').map(link => [link.getAttribute('Id'), link.getAttribute('Target')]))
      for (const sheet of nodes(read('xl/workbook.xml'), 'sheet')) {
        const relId = sheet.getAttribute('r:id')
          ?? sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id')
        const target = links.get(relId)
        const label = sheet.getAttribute('name')
        if (target && label) {
          const cleanTarget = target.replaceAll('\\', '/').replace(/^(?:\.\.\/)+/u, '').replace(/^\/+/u, '')
          labels.set(cleanTarget.startsWith('xl/') ? cleanTarget : `xl/${cleanTarget}`, label)
        }
      }
    }
    for (const key of list('xl/worksheets/')) {
      const rows: string[][] = []
      if (sheets.length >= 20 || !remaining) { truncated = true; break }
      for (const row of nodes(read(key), 'row')) {
        if (rows.length >= 200 || !remaining) { truncated = true; break }
        const values: string[] = []
        for (const cell of nodes(row, 'c')) {
          const at = column(cell.getAttribute('r'), values.length)
          if (at >= 40) { truncated = true; continue }
          while (values.length < at) values.push('')
          const value = nodes(cell, 'v')[0]?.textContent ?? ''
          const type = cell.getAttribute('t')
          values[at] = clip(type === 's' && value !== '' ? strings[Number(value)] ?? '' : type === 'inlineStr' ? inline(cell) : value)
        }
        rows.push(values)
      }
      sheets.push({ name: labels.get(key) ?? key.slice('xl/worksheets/'.length, -4), rows })
    }
    if (sheets.length) return { format: 'xlsx', sheets, truncated }
  }
  throw new Error('No readable Office contents')
}
