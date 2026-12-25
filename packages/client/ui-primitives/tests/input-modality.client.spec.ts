// @vitest-environment jsdom
/** Keyboard navigation and pointer focus use distinct tooltip and ring policies. */
import { afterEach, describe, expect, it } from 'vitest'
import { INPUT_MODALITY, INPUT_MODALITY_ATTRIBUTE, pointerModality } from '../src/input-modality.ts'

const press = (key: string, init: KeyboardEventInit = {}): void => {
  document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, composed: true, ...init }))
}
const click = (): void => { window.dispatchEvent(new Event('pointerdown')) }
const published = (): string | null => document.documentElement.getAttribute(INPUT_MODALITY_ATTRIBUTE)
const button = (): HTMLButtonElement => {
  const element = document.createElement('button')
  document.body.append(element)
  return element
}

afterEach(() => {
  document.body.replaceChildren()
  press('Tab')
  document.documentElement.removeAttribute(INPUT_MODALITY_ATTRIBUTE)
})

describe('input modality', () => {
  it('returns tooltips to the keyboard on any key', () => {
    for (const key of ['Shift', 'Escape', 'a', 'Enter', 'Tab']) {
      click()
      expect(pointerModality()).toBe(true)
      press(key)
      expect(pointerModality()).toBe(false)
    }
  })

  it('keeps a pointer focused control silent through keys that do not navigate', () => {
    click()
    for (const key of ['Shift', 'Escape', 'a', 'Control', 'Meta', 'Enter', ' ']) press(key)
    expect(published()).toBe(INPUT_MODALITY.pointer)
  })

  it('returns the ring to the keyboard on focus-navigation keys', () => {
    for (const key of ['Tab', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowDown', 'ArrowLeft']) {
      click()
      press(key)
      expect(published()).toBe(INPUT_MODALITY.keyboard)
    }
  })

  it.each(['Enter', ' ', 'Escape'])('keeps the ring silent when %s moves focus to another control', (key) => {
    const anchor = button()
    const destination = button()
    click()
    anchor.focus()
    press(key)
    destination.focus()
    expect(document.activeElement).toBe(destination)
    expect(published()).toBe(INPUT_MODALITY.pointer)
  })

  it('publishes nothing before the first press or navigation key', () => {
    button().focus()
    press('Enter')
    expect(published()).toBeNull()
  })

  it('keeps keyboard modality when a navigation key moves focus', () => {
    click()
    button().focus()
    press('Tab')
    button().focus()
    expect(published()).toBe(INPUT_MODALITY.keyboard)
  })

  it('keeps pointer focus silent when no key precedes the focus change', () => {
    click()
    button().focus()
    expect(published()).toBe(INPUT_MODALITY.pointer)
  })

  it('does not interpret input-method navigation as focus navigation', () => {
    click()
    press('ArrowDown', { isComposing: true })
    expect(published()).toBe(INPUT_MODALITY.pointer)
    button().focus()
    expect(published()).toBe(INPUT_MODALITY.pointer)
  })
})
