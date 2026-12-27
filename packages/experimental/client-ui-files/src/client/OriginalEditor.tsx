/** Workbench editor for selected files and secondary mounts. */
import { ErrorBar } from '@moonweaveai/orsus-client-ui-primitives'
import { useState, type ReactElement } from 'react'
import { ExternalLink, Eye, FilePenLine, Save } from 'lucide-react'
import { kindOf } from './data.ts'
import { CodeEditor } from './Editor.tsx'
import { Button } from './kit.ts'
import { MountedPreview } from './LinkedFileDialog.tsx'
import { LocalBlobPreview } from './LocalBlobPreview.tsx'
import css from './LocalFileEditor.module.css'
import { editOriginal, loadOriginal, saveOriginal, type OriginalDocument } from './originals.ts'
import { useT } from './runtime.tsx'

interface EditorProps {
  doc: OriginalDocument
  readOnly: boolean
  onPin: () => void
  onCursor: (position: { ln: number; col: number }) => void
}

/**
 * Present the shared draft and its preview in the active editor group.
 * @param props - Document and group actions for the selected original.
 * @returns In-place editor or media preview with actions scoped to the loaded version.
 */
export function OriginalEditor({ doc, readOnly, onPin, onCursor }: EditorProps): ReactElement {
  const t = useT()
  const [preview, setPreview] = useState(false)
  const [openFailed, setOpenFailed] = useState(false)
  const { name, content, issue } = doc
  const writable = !readOnly && !doc.input.readOnly && !!content?.save
  const text = !!content && !content.media && (!content.body || content.body.kind === 'text')
  const retry = issue === 'editor.readPermission' || issue === 'editor.readError'
  const external = content?.open
  const canPreview = text && /\.(?:md|markdown|mdx|csv|tsv)$/i.test(name)
  return <>
    <div className={css.tools}>
      <span title={doc.path} className={css.path}>{doc.path.replaceAll('\\', '/').replaceAll('/', '  ›  ')}</span>
      {text && !writable && <span>{t(content.mixed ? 'editor.mixed' : 'editor.readOnly')}</span>}
      {canPreview && <Button variant="ghost" size="xs" icon={preview ? <FilePenLine size={14} /> : <Eye size={14} />}
        onClick={() => { setPreview(!preview) }}>{t(preview ? 'edit' : 'preview')}</Button>}
      {writable && <Button variant="ghost" size="xs" icon={<Save size={14} />}
        disabled={!doc.dirty || doc.busy || issue === 'editor.conflict' || issue === 'editor.unknown'}
        onClick={() => { void saveOriginal(doc) }}>{t('editor.save')}</Button>}
      {external && <Button variant="ghost" size="xs" aria-label={t('openWithSystemApp')} title={t('openWithSystemApp')}
        disabled={doc.dirty || doc.busy} onClick={() => {
          setOpenFailed(false)
          void external().catch(() => { setOpenFailed(true) })
        }}><ExternalLink size={14} /></Button>}
    </div>
    {(issue || openFailed) && <ErrorBar>{t(issue ?? 'linkedOpenFailed')}
      {retry && <Button size="xs" variant="ghost" onClick={() => { void loadOriginal(doc, true) }}>{t('retry')}</Button>}
    </ErrorBar>}
    {!content ? !issue && <div role="status" className={css.tools}>{t('editor.loading')}</div>
      : content.media ? <LocalBlobPreview blob={content.media} name={name} />
        : !text || (preview && canPreview) ? <div className={css.surface}>
          <MountedPreview name={name} body={content.body ?? { kind: 'text', text: doc.draft }} text={doc.draft} />
        </div>
          : <CodeEditor file={{ id: doc.id, kind: kindOf(name), name }} label={t('editor.contents')} text={doc.draft}
            onCursor={onCursor} readOnly={!writable || doc.busy} onChange={(value) => {
              editOriginal(doc, value)
              onPin()
            }} />}
  </>
}
