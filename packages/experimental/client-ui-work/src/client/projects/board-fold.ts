/**
 * Per-person, per-board folded column state persisted in localStorage (`orsus.work.boardFolded`).
 * Done-category columns with many cards start folded until the person explicitly unfolds or folds them on that board.
 */

import { useCallback, useEffect, useRef, useState } from 'react'

/** Storage key remembering explicit column fold choices per `${actor}::${boardKey}`. */
export const BOARD_FOLD_STORAGE_KEY = 'orsus.work.boardFolded'

/** Card count at or above which a done-category column starts folded when no person choice is stored. */
export const MANY_CARDS_THRESHOLD = 20

type FoldOverridesByScope = Readonly<Record<string, Readonly<Record<string, boolean>>>>

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readStoredFoldOverrides(): FoldOverridesByScope {
  if (typeof localStorage === 'undefined') return {}
  try {
    const raw = localStorage.getItem(BOARD_FOLD_STORAGE_KEY)
    if (raw === null) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!isRecordObject(parsed)) return {}
    const out: Record<string, Record<string, boolean>> = {}
    for (const [scope, cols] of Object.entries(parsed)) {
      if (!isRecordObject(cols)) continue
      const cleanCols: Record<string, boolean> = {}
      for (const [col, val] of Object.entries(cols)) {
        if (typeof val === 'boolean') cleanCols[col] = val
      }
      out[scope] = cleanCols
    }
    return out
  } catch (error) {
    void error /* corrupt or unavailable localStorage falls back to defaults */
    return {}
  }
}

/**
 * Default folded state for a board column when the person has not saved an explicit choice on this board.
 * @param column - column identifier (`status` on task boards, `group` on project boards).
 * @param count - authoritative item count in the column.
 * @returns true when the column starts folded.
 */
export function defaultColumnFolded(column: string, count: number): boolean {
  if (column === 'canceled') return true
  if (column === 'done' || column === 'finished') return count >= MANY_CARDS_THRESHOLD
  return false
}

/**
 * Read and persist per-person, per-board folded column overrides.
 * @param actor - signed-in person identifier (`work.actor`).
 * @param boardKey - active board identifier (`all`, `view:<id>`, `project:<ids>`, or `projects`).
 * @param viewKey - names the shown filter; while it stays the same, a column's default does not change under the person.
 * @returns `isFolded(column, count)`, `hasExplicitChoice(column)`, and `setFolded(column, folded)`.
 */
export function useBoardFoldState(actor: string, boardKey: string, viewKey = ''): {
  readonly isFolded: (column: string, count: number) => boolean
  readonly hasExplicitChoice: (column: string) => boolean
  readonly setFolded: (column: string, folded: boolean) => void
} {
  const scopeKey = `${actor}::${boardKey}`
  const [allOverrides, setAllOverrides] = useState<FoldOverridesByScope>(readStoredFoldOverrides)

  useEffect(() => {
    setAllOverrides(readStoredFoldOverrides())
  }, [scopeKey])

  const scopeOverrides = allOverrides[scopeKey]
  // The default is decided when a column is first counted, so cards that arrive later do not fold an open column.
  const defaults = useRef(new Map<string, boolean>())

  const isFolded = useCallback(
    (column: string, count: number): boolean => {
      const explicit = scopeOverrides?.[column]
      if (explicit !== undefined) return explicit
      const key = JSON.stringify([scopeKey, viewKey, column])
      const decided = defaults.current.get(key)
      if (decided !== undefined) return decided
      const folded = defaultColumnFolded(column, count)
      defaults.current.set(key, folded)
      return folded
    },
    [scopeOverrides, scopeKey, viewKey],
  )

  const hasExplicitChoice = useCallback(
    (column: string): boolean => scopeOverrides?.[column] !== undefined,
    [scopeOverrides],
  )

  const setFolded = useCallback(
    (column: string, folded: boolean): void => {
      setAllOverrides((prev) => {
        const latest = readStoredFoldOverrides()
        const mergedBase = { ...prev, ...latest }
        const nextScope = { ...(mergedBase[scopeKey] ?? {}), [column]: folded }
        const nextAll: FoldOverridesByScope = { ...mergedBase, [scopeKey]: nextScope }
        try {
          localStorage.setItem(BOARD_FOLD_STORAGE_KEY, JSON.stringify(nextAll))
        } catch (error) {
          void error /* storage quota or privacy mode keeps the choice for this session */
        }
        return nextAll
      })
    },
    [scopeKey],
  )

  return { isFolded, hasExplicitChoice, setFolded }
}
