/** Keep code controls outside Lexical's managed text range. */
import { setDOMUnmanaged, type EditorConfig, type ElementDOMSlot } from 'lexical'
import { CodeNode } from '@lexical/code'

/** The leading control slot is excluded from selection, clipboard content, and syntax highlighting. */
export class SpaceCodeNode extends CodeNode {
  override $config() {
    return this.config('space-code', { extends: CodeNode })
  }
  override createDOM(config: EditorConfig): HTMLElement {
    const element = super.createDOM(config)
    const toolbar = document.createElement('span')
    toolbar.dataset.spaceCodeToolbar = ''
    toolbar.contentEditable = 'false'
    setDOMUnmanaged(toolbar, { captureSelection: true })
    element.append(toolbar)
    const preview = document.createElement('span')
    preview.dataset.spaceCodePreview = ''
    preview.contentEditable = 'false'
    setDOMUnmanaged(preview, { captureSelection: true })
    element.append(preview)
    return element
  }
  override getDOMSlot(element: HTMLElement): ElementDOMSlot {
    return super.getDOMSlot(element).withAfter(element.querySelector(':scope > [data-space-code-toolbar]'))
      .withBefore(element.querySelector(':scope > [data-space-code-preview]'))
  }
}
