// @vitest-environment jsdom
/** A composer shown in a second window takes that window's drops and draws its overlay there. */
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { createPortal } from 'react-dom'
import type { ComposerAttachmentsProps } from '@moonweaveai/orsus-client-ui-conversation/client'
import { OverlayDocumentProvider } from '@moonweaveai/orsus-client-ui-primitives'
import { ComposerAttachments } from '../src/client/ComposerAttachments.tsx'

afterEach(cleanup)

it('accepts a file dropped on its own window and shows the drop overlay there', () => {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  const other = frame.contentDocument!
  const onAddFiles = vi.fn()
  const props = {
    attachments: [], canAcceptDrop: true, onAddFiles, onRemoveAttachment: vi.fn(), uploads: {}, onRetryFile: vi.fn(),
    dropLimits: undefined, t: (key: string) => key,
  } as never as ComposerAttachmentsProps
  const view = render(createPortal(
    <OverlayDocumentProvider value={other}><ComposerAttachments {...props} /></OverlayDocumentProvider>, other.body))
  const file = new File(['a'], 'a.txt')
  const drag = (type: string): void => {
    const event = new other.defaultView!.Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: [file], items: [], dropEffect: 'none' } })
    act(() => { other.body.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(true)
  }
  drag('dragenter')
  expect(other.body.querySelector('[role="status"]')).not.toBeNull()
  expect(document.body.querySelector(':scope > [role="status"]')).toBeNull()
  drag('drop')
  expect(onAddFiles).toHaveBeenCalledWith([file], new Set())
  view.unmount()
  frame.remove()
})
