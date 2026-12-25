/**
 * Document-wide input tracking shared by tooltips and focus-ring styles.
 * Tooltips follow the last input. Rings follow keys that move focus: Tab, arrows, Home, End, PageUp and
 * PageDown. Typing, shortcuts and focus placed by a dialog or menu keep rings silent.
 * Module-level listeners live for the document lifetime; Node imports are inert.
 */

/** Modality values published on the document element. */
export const INPUT_MODALITY = { pointer: 'pointer', keyboard: 'keyboard' } as const

/** Attribute carrying the last focus input; absent until the first press or navigation key. */
export const INPUT_MODALITY_ATTRIBUTE = 'data-input-modality'

const FOCUS_NAVIGATION = new Set(['Tab', 'Home', 'End', 'PageUp', 'PageDown'])

let pointer = false

function publish(modality: 'pointer' | 'keyboard'): void {
  document.documentElement.setAttribute(INPUT_MODALITY_ATTRIBUTE, modality)
}

/**
 * Whether the last input came from a pointer, independently of ring visibility.
 * @returns True after pointer input; false after any key.
 */
export function pointerModality(): boolean {
  return pointer
}

if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => {
    pointer = true
    publish(INPUT_MODALITY.pointer)
  }, true)
  window.addEventListener('keydown', (event) => {
    pointer = false
    if (event.isComposing || (!FOCUS_NAVIGATION.has(event.key) && !event.key.startsWith('Arrow'))) return
    publish(INPUT_MODALITY.keyboard)
  }, true)
}
