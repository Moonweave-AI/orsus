/** Reads the state of a view without drawing everything again for each new picture. @module */

import type { EnvironmentViewState } from './model.ts'

/**
 * Make a selector whose value stays the same object while only the pixels of the picture change. Components that show
 * the picture itself select `screen`; for all others it says only whether there is one.
 * @returns the selector; each component keeps its own.
 */
export function withoutFrames(): (state: EnvironmentViewState) => EnvironmentViewState {
  let last: EnvironmentViewState | undefined
  return (state) => {
    if (last !== undefined && last.screen !== undefined && state.screen !== undefined && sameApartFromScreen(last, state)) return last
    last = state
    return state
  }
}

function sameApartFromScreen(left: EnvironmentViewState, right: EnvironmentViewState): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]) as Set<keyof EnvironmentViewState>
  keys.delete('screen')
  for (const key of keys) if (!Object.is(left[key], right[key])) return false
  return true
}
