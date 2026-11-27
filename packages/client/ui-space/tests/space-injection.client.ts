/** Typed reads of the values that the Space plugin injects into its slots in assembled Client tests. */
import type { SpaceInjected } from '../src/client/index.ts'

type Command = (...args: never[]) => unknown

function readFunction(face: unknown, key: string): Command {
  const value: unknown = typeof face === 'object' && face !== null ? (face as Record<string, unknown>)[key] : undefined
  if (typeof value !== 'function') throw new Error(`Space did not inject the ${key} function`)
  return value as Command
}

function isSnapshotSource(value: unknown): value is { getSnapshot: () => unknown } {
  return typeof value === 'object' && value !== null && 'getSnapshot' in value && typeof value.getSnapshot === 'function'
}

/**
 * Read one observable that a slot injected among its hooks.
 * @param hooks - injected hook record.
 * @param name - hook key.
 * @returns a reader of the observable's current snapshot.
 */
export function getHookSnapshot(hooks: unknown, name: string): () => unknown {
  if (typeof hooks !== 'object' || hooks === null || !(name in hooks)) {
    throw new Error(`Space did not inject the ${name} hook`)
  }
  const source = (hooks as Record<string, unknown>)[name]
  if (!isSnapshotSource(source)) throw new Error(`Space hook ${name} did not expose a snapshot`)
  return () => source.getSnapshot()
}

/**
 * Read one function of an injected slot value, typed by the interface that declares the injection.
 * Both type arguments name the declaration; the key argument must match the second one.
 * @param face - injected slot value.
 * @param key - function key declared by `Face`.
 * @returns the injected function.
 */
export function injectedFunction<Face, Key extends keyof Face & string>(
  face: unknown, key: Key,
): Extract<NonNullable<Face[Key]>, Command> {
  return readFunction(face, key) as Extract<NonNullable<Face[Key]>, Command>
}

/**
 * Read the Space commands of an injected panel value.
 * @param face - injected Space panel value.
 * @param required - commands the caller invokes; each must be present.
 * @returns the injected command record.
 */
export function injectedActions(
  face: unknown, ...required: readonly (keyof SpaceInjected['actions'])[]
): SpaceInjected['actions'] {
  const actions: unknown = typeof face === 'object' && face !== null && 'actions' in face ? face.actions : undefined
  if (typeof actions !== 'object' || actions === null) throw new Error('Space did not inject its actions')
  for (const key of required) readFunction(actions, key)
  return actions as SpaceInjected['actions']
}
