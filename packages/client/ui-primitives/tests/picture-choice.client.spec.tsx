// @vitest-environment jsdom
/** Choice of a profile picture. */
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { drawPicture, PictureChoice, PicturePreview, type AccountPicture, type PictureValue } from '../src/avatar/PictureChoice.tsx'

const drawing = { fillRect: vi.fn(), fillText: vi.fn(), drawImage: vi.fn() }
let size = { width: 400, height: 200 }

beforeEach(() => {
  size = { width: 400, height: 200 }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(drawing as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(type => `data:${type};base64,AAAA`)
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockImplementation(() => size.width)
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockImplementation(() => size.height)
  Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: async () => undefined })
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  for (const each of [drawing.fillRect, drawing.fillText, drawing.drawImage]) each.mockClear()
  Reflect.deleteProperty(HTMLImageElement.prototype, 'decode')
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})

function mount(account?: AccountPicture, start: PictureValue = account === undefined ? { kind: 'letter', color: 0 } : { kind: 'account' }) {
  const seen: PictureValue[] = []
  function Harness() {
    const [value, setValue] = useState(start)
    return <>
      <PicturePreview value={value} name="mia" account={account} size={64} />
      <PictureChoice value={value} onChange={(next) => { seen.push(next); setValue(next) }} name="mia" account={account} chinese={false} t={key => key} />
    </>
  }
  const view = render(<Harness />)
  const last = () => seen.at(-1)
  const drop = async (file: File) => {
    await act(async () => {
      fireEvent.drop(view.container.querySelector('[data-source="image"] > div')!, { dataTransfer: { files: [file] } })
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
  return { view, last, drop }
}

describe('PictureChoice', () => {
  it('offers the picture of the account first and any character, letter or own image besides', () => {
    const { view, last } = mount({ src: 'https://example.com/a.png', provider: 'google' })
    expect([...view.container.querySelectorAll('[role="group"] button')].map(button => button.textContent)).toEqual([
      'Google', 'pictureCharacter', 'pictureLetter', 'pictureImage',
    ])
    fireEvent.click(screen.getByRole('button', { name: 'pictureCharacter' }))
    const faces = screen.getAllByRole<HTMLInputElement>('radio')
    expect(faces).toHaveLength(40)
    fireEvent.click(faces[3]!)
    expect(last()).toMatchObject({ kind: 'character', seat: { assetId: faces[3]!.value } })
    fireEvent.click(screen.getByRole('button', { name: 'pictureShuffle' }))
    expect(last()).toMatchObject({ kind: 'character' })
    expect(last()).not.toMatchObject({ seat: { assetId: faces[3]!.value } })
    fireEvent.click(screen.getByRole('button', { name: 'pictureLetter' }))
    fireEvent.click(screen.getByRole('radio', { name: 'pictureGold' }))
    expect(last()).toEqual({ kind: 'letter', color: 3 })
    fireEvent.click(screen.getByRole('button', { name: 'Google' }))
    expect(last()).toEqual({ kind: 'account' })
  })

  it('has no account source without an account picture and names it neutrally when several accounts are linked', () => {
    expect(mount().view.container.querySelectorAll('[role="group"] button')).toHaveLength(3)
    cleanup()
    mount({ src: undefined })
    expect(screen.getByRole('button', { name: 'pictureAccount' })).toBeTruthy()
  })

  it('takes an own image, keeps the frame filled while it is moved, and says when a file is no image', async () => {
    const { last, drop } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'pictureImage' }))
    size = { width: 0, height: 0 }
    await drop(new File(['x'], 'broken.png'))
    expect(screen.getByRole('alert').textContent).toBe('pictureUnreadable')
    size = { width: 400, height: 200 }
    await drop(new File(['x'], 'wide.png'))
    expect(last()).toMatchObject({ kind: 'image', width: 400, height: 200, zoom: 1, x: 0, y: 0 })
    fireEvent.change(screen.getByRole('slider'), { target: { value: '2' } })
    expect(last()).toMatchObject({ zoom: 2 })
  })
})

describe('drawPicture', () => {
  it('leaves the picture to the account, and draws a letter, a character or an own image', async () => {
    await expect(drawPicture({ kind: 'account' }, 'mia')).resolves.toBeNull()
    await expect(drawPicture({ kind: 'letter', color: 2 }, ' mia')).resolves.toBe('data:image/png;base64,AAAA')
    expect(drawing.fillText).toHaveBeenCalledWith('M', 96, 96)
    const image: PictureValue = { kind: 'image', src: 'data:image/png;base64,AAAA', width: 400, height: 200, zoom: 1, x: 0, y: 0 }
    await expect(drawPicture(image, 'mia')).resolves.toBe('data:image/jpeg;base64,AAAA')
    // A wide image is cut at both sides, never squeezed.
    expect(drawing.drawImage).toHaveBeenLastCalledWith(expect.anything(), -96, 0, 384, 192)
  })
})
