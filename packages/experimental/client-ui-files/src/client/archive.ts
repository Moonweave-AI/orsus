/** ZIP archive of a Files selection, keeping relative paths. */
import { strToU8, zipSync } from 'fflate'
import { kids, type FNode } from './data.ts'

/**
 * Pack the selected files and folders into one uncompressed ZIP.
 * @param fs - every live file node.
 * @param selection - ids of the selected nodes; a folder brings its contents.
 * @param read - content of one file: text, bytes, or undefined when it cannot be read.
 * @returns the archive and its file count, or null when a name cannot be a ZIP path or a file cannot be read, so
 *   the archive never holds only part of the selection.
 */
export async function fileArchive(
  fs: FNode[],
  selection: readonly string[],
  read: (node: FNode) => Promise<string | Uint8Array | undefined>,
): Promise<{ readonly blob: Blob; readonly files: number } | null> {
  const entries: Record<string, Uint8Array> = {}
  const queue = selection.map(id => ({ prefix: '', node: fs.find(item => item.id === id) }))
  const visited = new Set<string>()
  let files = 0
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    const { prefix, node } = next
    if (node === undefined || node.name === '' || node.name === '.' || node.name === '..' || /[\\/:\0]/.test(node.name)) return null
    if (visited.has(node.id)) continue
    visited.add(node.id)
    const path = prefix + node.name
    if (node.kind === 'folder') {
      entries[`${path}/`] = new Uint8Array()
      for (const child of kids(fs, node.id)) queue.push({ prefix: `${path}/`, node: child })
    } else {
      const content = await read(node)
      if (content === undefined) return null
      entries[path] = typeof content === 'string' ? strToU8(content) : content
      files++
    }
  }
  return { blob: new Blob([new Uint8Array(zipSync(entries, { level: 0 }))], { type: 'application/zip' }), files }
}
