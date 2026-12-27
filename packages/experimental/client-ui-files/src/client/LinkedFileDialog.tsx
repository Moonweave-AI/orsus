/** Mounted-original reads, version-checked actions and embedded previews for workbench tabs. */
import { useMemo } from 'react'
import { k } from './cx.ts'
import { kindOf, MAX_EDIT } from './data.ts'
import { classifyFilePreview, CodeBlockPreview, CsvTablePreview } from './FilePeek.tsx'
import { LocalBlobPreview } from './LocalBlobPreview.tsx'
import type { MountInput, OriginalContent, OriginalIssue } from './originals.ts'
import { renderMd } from './parts.tsx'
import { runtime, useT, type LinkedSource } from './runtime.tsx'

function snapshot(source: LinkedSource) {
  const raw = source.body.kind === 'text' ? source.body.text : ''
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : ''
  const newline = /\r\n?|\n/.exec(raw)?.[0] ?? '\n'
  const text = raw.slice(bom.length).replaceAll(/\r\n?/g, '\n')
  return { ...source, text, bom, newline, mixed: bom + text.replaceAll('\n', newline) !== raw }
}

/**
 * Render the decoded body using the local file viewers.
 * @param props - Mounted file metadata, body and the current draft.
 * @returns The matching local viewer without launching external applications.
 */
export function MountedPreview({ name, body, text }: { name: string; body: LinkedSource['body']; text: string }) {
  const t = useT()
  const media = useMemo(() => {
    if (body.kind !== 'bytes') return undefined
    const bytes = body.preview ?? body
    try {
      return new Blob([Uint8Array.from(atob(bytes.data), ch => ch.charCodeAt(0))], { type: bytes.mediaType })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'InvalidCharacterError') return undefined
      throw error
    }
  }, [body])
  if (media) {
    const previewName = media.type === 'application/pdf' && !/\.pdf$/i.test(name) ? name + '.pdf' : name
    return <LocalBlobPreview blob={media} name={previewName} />
  }
  if (body.kind !== 'text') {
    const tooLarge = body.kind === 'unavailable' && body.reason === 'too-large'
    return <p role="alert">{t(tooLarge ? 'linkedSize' : 'peek.binaryUnavailable')}</p>
  }
  const kind = classifyFilePreview(name)
  if (text.length > MAX_EDIT) return <pre>{text}</pre>
  if (kind === 'markdown') return <div className={k('fl-md')}>{renderMd(text)}</div>
  if (kind === 'csv') return <CsvTablePreview text={text} delimiter={/\.tsv$/i.test(name) ? '\t' : ','} t={t} />
  return <CodeBlockPreview node={{ name, kind: kindOf(name) }} text={text} />
}

function content(input: MountInput, base: ReturnType<typeof snapshot>): OriginalContent {
  const { mountId, relativePath, scope } = input
  const { saveLinked, openLinked } = runtime()
  const allowed = () => runtime().memberScope?.() === scope
  const open = base.desktopAvailable && openLinked ? async () => {
    if (!allowed()) throw new Error(runtime().t('linkedOpenFailed'))
    await openLinked(mountId, relativePath, base.digest)
  } : undefined
  const view: OriginalContent = { text: base.text, mixed: base.mixed, body: base.body, ...(open ? { open } : {}) }
  if (input.readOnly || !saveLinked || !base.writable || base.mixed || base.body.kind !== 'text') return view
  return {
    ...view,
    async save(text, active) {
      const canWrite = () => !input.readOnly && active() && allowed()
      try {
        if (!canWrite()) return 'editor.permission'
        const raw = base.bom + text.replaceAll('\n', base.newline)
        const result = await saveLinked(mountId, relativePath, base.digest, raw)
        if (!result.ok) return result.reason
        if (!canWrite()) return 'editor.unknown'
        return content(input, { ...base, text, digest: result.digest, body: { kind: 'text', text: raw } })
      } catch (_unconfirmedWrite) {
        return 'editor.unknown'
      }
    },
  }
}

/**
 * Load a versioned original from a secondary folder.
 * @param input - A single mounted file and the member who selected it.
 * @returns A preview and authorized actions bound to the loaded digest, or a localized issue key.
 */
export async function readMount(input: MountInput): Promise<OriginalContent | OriginalIssue> {
  try {
    const { readLinked, memberScope } = runtime()
    if (!readLinked || memberScope?.() !== input.scope) return 'editor.readError'
    const source = await readLinked(input.mountId, input.relativePath)
    if (runtime().memberScope?.() !== input.scope) return 'editor.readError'
    return content(input, snapshot(source))
  } catch (_unreadableOriginal) {
    return 'editor.readError'
  }
}
