/** Document drag-and-drop listeners owned by one mounted attachment view. */
import type { ComposerAttachmentsProps } from '@moonweaveai/orsus-client-ui-conversation/client'
import { windowOf } from '@moonweaveai/orsus-client-ui-primitives'

/**
 * Members of a drop that are directories. The `File` a directory drop yields
 * is indistinguishable from an empty file, so the entry API is the only
 * source of that fact; browsers without it report no directories.
 */
function droppedDirectories(dataTransfer: DataTransfer, files: readonly File[]): ReadonlySet<File> {
  const directories = new Set<File>()
  let fileIndex = 0
  for (const item of dataTransfer.items) {
    if (item.kind !== 'file') continue
    const file = files[fileIndex++]
    if (typeof item.webkitGetAsEntry !== 'function') continue
    if (item.webkitGetAsEntry()?.isDirectory !== true) continue
    if (file !== undefined) directories.add(file)
  }
  return directories
}

/**
 * Install one attachment view's file-drop listeners.
 * @param canAcceptDrop - whether this view accepts the dropped files.
 * @param onAddFiles - attachment intake callback.
 * @param dragDepth - the view's retained nested-drag counter.
 * @param setDragActive - publish whether a file drag is active.
 * @param doc - document that shows the view; a second window's view takes that window's drops.
 * @returns cleanup for exactly these listeners.
 */
export function installDocumentDropEvents(
  canAcceptDrop: ComposerAttachmentsProps['canAcceptDrop'],
  onAddFiles: ComposerAttachmentsProps['onAddFiles'],
  dragDepth: { current: number },
  setDragActive: (active: boolean) => void,
  doc: Document,
): () => void {
  const view = windowOf(doc.documentElement)
  const fileTransfer = (event: globalThis.DragEvent): DataTransfer | null => {
    const dataTransfer = event.dataTransfer
    if (dataTransfer === null || !dataTransfer.types.includes('Files')) return null
    return dataTransfer
  }
  const reset = (): void => {
    dragDepth.current = 0
    setDragActive(false)
  }
  const onDragEnter = (event: globalThis.DragEvent): void => {
    if (fileTransfer(event) === null) return
    event.preventDefault()
    dragDepth.current += 1
    setDragActive(true)
  }
  const onDragOver = (event: globalThis.DragEvent): void => {
    const dataTransfer = fileTransfer(event)
    if (dataTransfer === null) return
    event.preventDefault()
    dataTransfer.dropEffect = canAcceptDrop ? 'copy' : 'none'
  }
  const onDragLeave = (event: globalThis.DragEvent): void => {
    if (fileTransfer(event) === null) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragActive(false)
    const leftViewport = event.clientX <= 0 || event.clientY <= 0
      || event.clientX >= view.innerWidth || event.clientY >= view.innerHeight
    if ((event.target === doc.documentElement || event.target === doc.body) && leftViewport) reset()
  }
  const onDrop = (event: globalThis.DragEvent): void => {
    const dataTransfer = fileTransfer(event)
    if (dataTransfer === null) return
    event.preventDefault()
    reset()
    if (canAcceptDrop) {
      const files = [...dataTransfer.files]
      onAddFiles(files, droppedDirectories(dataTransfer, files))
    }
  }
  doc.addEventListener('dragenter', onDragEnter)
  doc.addEventListener('dragover', onDragOver)
  doc.addEventListener('dragleave', onDragLeave)
  doc.addEventListener('drop', onDrop)
  view.addEventListener('dragend', reset)
  return () => {
    doc.removeEventListener('dragenter', onDragEnter)
    doc.removeEventListener('dragover', onDragOver)
    doc.removeEventListener('dragleave', onDragLeave)
    doc.removeEventListener('drop', onDrop)
    view.removeEventListener('dragend', reset)
  }
}
