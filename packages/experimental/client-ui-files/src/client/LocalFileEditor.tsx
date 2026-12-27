/** Single-file reads and version-checked writes for original workbench tabs. */
import { MAX_EDIT } from './data.ts'
import { classifyFilePreview } from './FilePeek.tsx'
import { canPreviewBlob } from './LocalBlobPreview.tsx'
import type { LocalInput, OriginalContent, OriginalIssue } from './originals.ts'
import { runtime } from './runtime.tsx'

type LocalHandle = Pick<FileSystemFileHandle, 'name' | 'getFile'> & {
  createWritable?: FileSystemFileHandle['createWritable']
  requestPermission?: (options: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>
}

type Snapshot = {
  handle: LocalHandle
  bytes: Uint8Array
  modified: number
  text: string
  bom: boolean
  newline: string
  mixed: boolean
}

function hasControls(text: string): boolean {
  for (const character of text) {
    if (character < ' ' && character !== '\t' && character !== '\n' && character !== '\r') return true
  }
  return false
}

async function read(handle: LocalHandle, request: boolean, allowed: () => boolean): Promise<Snapshot | OriginalIssue | { file: File }> {
  if (request && handle.requestPermission && await handle.requestPermission({ mode: 'read' }) !== 'granted') return 'editor.readPermission'
  if (!allowed()) return 'editor.readPermission'
  const file = await handle.getFile()
  if (!allowed()) return 'editor.readPermission'
  if (file.size > MAX_EDIT && !handle.createWritable) return 'editor.large'
  if (canPreviewBlob(file.name, file.type)) return { file }
  if (file.size > MAX_EDIT) return 'editor.large'
  const textName = classifyFilePreview(file.name) !== 'binary' || /\.(?:jsonl|ndjson|properties|ini|env)$/i.test(file.name)
  const knownText = file.type.startsWith('text/') || /^application\/(?:json|xml|javascript|yaml|toml)(?:;|$)/.test(file.type)
  // Chromium reports TypeScript as MPEG transport on some desktops.
  const inferText = textName && ['', 'application/octet-stream', 'video/mp2t', 'application/x-typescript'].includes(file.type)
  if (!knownText && !inferText) return 'editor.format'
  const bytes = new Uint8Array(await file.arrayBuffer())
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  let raw: string
  try {
    raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch (error) {
    if (error instanceof TypeError) return 'editor.format'
    throw error
  }
  if (hasControls(raw)) return 'editor.format'
  const newline = /\r\n?|\n/.exec(raw)?.[0] ?? '\n'
  const text = raw.replaceAll(/\r\n?/g, '\n')
  return { handle, bytes, modified: file.lastModified, text, bom, newline, mixed: text.replaceAll('\n', newline) !== raw }
}

async function matches(file: File, bytes: Uint8Array): Promise<boolean> {
  if (file.size !== bytes.length) return false
  const current = new Uint8Array(await file.arrayBuffer())
  return bytes.every((byte, index) => byte === current[index])
}

async function unchanged(base: Snapshot): Promise<boolean> {
  const file = await base.handle.getFile()
  return file.lastModified === base.modified && matches(file, base.bytes)
}

// File System Access has no atomic compare-and-swap. Recheck the original after staging, before close commits it.
async function commit(base: Snapshot, draft: string, allowed: () => boolean): Promise<Snapshot | OriginalIssue> {
  const { handle, bom, newline } = base
  if (draft.length > MAX_EDIT || hasControls(draft)) return 'editor.invalidDraft'
  const raw = (bom ? '\uFEFF' : '') + draft.replaceAll('\n', newline)
  const bytes = new TextEncoder().encode(raw)
  if (bytes.length > MAX_EDIT || new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes) !== raw) return 'editor.invalidDraft'
  let stage: OriginalIssue = 'editor.permission'
  try {
    if (!allowed() || !handle.createWritable) return stage
    if (await handle.requestPermission?.({ mode: 'readwrite' }) !== 'granted' || !allowed()) return stage
    stage = 'editor.writeError'
    if (!await unchanged(base)) return 'editor.conflict'
    if (!allowed()) return 'editor.permission'
    const options = { keepExistingData: false, mode: 'exclusive' }
    const stream = await handle.createWritable(options)
    let ready = false
    try {
      if (!allowed()) return 'editor.permission'
      await stream.write(bytes)
      if (!await unchanged(base)) return 'editor.conflict'
      if (!allowed()) return 'editor.permission'
      ready = true
    } finally {
      if (!ready) await stream.abort()
    }
    stage = 'editor.unknown'
    await stream.close()
    if (!allowed()) return stage
    const file = await handle.getFile()
    if (!await matches(file, bytes) || !allowed()) return stage
    return { ...base, text: draft, bytes, modified: file.lastModified }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotAllowedError' && stage !== 'editor.unknown') return 'editor.permission'
    return stage
  }
}

function content(base: Snapshot, input: LocalInput): OriginalContent {
  const view = { text: base.text, mixed: base.mixed }
  if (input.readOnly || base.mixed || !base.handle.requestPermission || !base.handle.createWritable) return view
  return {
    ...view,
    async save(text, active) {
      const result = await commit(base, text, () => !input.readOnly && active() && runtime().memberScope?.() === input.scope)
      return typeof result === 'string' ? result : content(result, input)
    },
  }
}

/**
 * Read one selected file with its current access grant.
 * @param input - The selected file handle and the member who opened it.
 * @param retry - Request fresh read access from a user gesture after a failed open.
 * @returns A preview or UTF-8 baseline with a conditional writer, or a localized issue key.
 */
export async function readLocal(input: LocalInput, retry: boolean): Promise<OriginalContent | OriginalIssue> {
  const allowed = () => runtime().memberScope?.() === input.scope
  try {
    if (!allowed()) return 'editor.readPermission'
    if (!retry && input.access && await input.access !== 'granted') return 'editor.readPermission'
    const result = await read(input.handle, retry, allowed)
    if (!allowed()) return 'editor.readPermission'
    if (typeof result === 'string') return result
    if ('file' in result) return { text: '', mixed: false, media: result.file }
    return content(result, input)
  } catch (error) {
    const denied = error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError')
    return denied ? 'editor.readPermission' : 'editor.readError'
  }
}
