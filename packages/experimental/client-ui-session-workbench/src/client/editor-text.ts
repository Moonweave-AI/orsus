/**
 * Conversion between a file's exact text and the text a textarea holds, which has LF line ends only.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/editor-text
 */

/**
 * Decode a complete file into its exact text, keeping a byte order mark, line ends and the final newline.
 * @param data - every byte of the file.
 * @returns the text, or `undefined` when the bytes hold a NUL or are not UTF-8.
 */
export function decodeFileText(data: Uint8Array): string | undefined {
  if (data.includes(0)) return undefined
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
  } catch (_notUtf8: unknown) {
    // Bytes that are not UTF-8 are not editable text.
    return undefined
  }
}

/**
 * The text as a textarea reports it.
 * @param text - exact file text.
 * @returns `text` with every CRLF and lone CR replaced by LF.
 */
export function toEditorText(text: string): string {
  return text.replace(/\r\n?/gu, '\n')
}

/** Offset in `text` of the character at `offset` in {@link toEditorText} of it. */
function exactOffset(text: string, offset: number): number {
  let exact = 0
  for (let index = 0; index < offset; index += 1) exact += text.startsWith('\r\n', exact) ? 2 : 1
  return exact
}

/**
 * Carry an edit of the textarea back to the exact text. Lines outside the edited span keep their line ends;
 * line ends inside it take the file's most frequent one.
 * @param previous - exact text the textarea showed before the edit.
 * @param edited - textarea value after the edit.
 * @returns the exact text after the edit.
 */
export function applyEditorText(previous: string, edited: string): string {
  if (!previous.includes('\r')) return edited
  const shown = toEditorText(previous)
  const shortest = Math.min(shown.length, edited.length)
  let head = 0
  while (head < shortest && shown[head] === edited[head]) head += 1
  let tail = 0
  while (tail < shortest - head && shown[shown.length - 1 - tail] === edited[edited.length - 1 - tail]) tail += 1
  const crlf = previous.split('\r\n').length - 1
  const lf = previous.split('\n').length - 1 - crlf
  const cr = previous.split('\r').length - 1 - crlf
  const end = crlf >= lf && crlf >= cr ? '\r\n' : lf >= cr ? '\n' : '\r'
  return previous.slice(0, exactOffset(previous, head))
    + edited.slice(head, edited.length - tail).replaceAll('\n', end)
    + previous.slice(exactOffset(previous, shown.length - tail))
}
