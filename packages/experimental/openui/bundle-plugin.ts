/**
 * Bundle transform that takes out of the OpenUI libraries what this product does not ship: the developer widget that
 * `@openuidev/react-lang` mounts in development, and the usage report `@openuidev/lang-core` can send. Each pattern must
 * match, so a library upgrade that moves the code fails the build and does not restore it unnoticed.
 */

interface Cut {
  /** Module the pattern belongs to. */
  readonly module: RegExp
  /** Text that must be present. */
  readonly find: string
  /** Its replacement. */
  readonly replace: string
}

const CUTS: readonly Cut[] = [
  {
    module: /@openuidev[\\/]react-lang[\\/]dist[\\/]index\.mjs$/,
    find: 'if (process.env.NODE_ENV === "development") {',
    replace: 'if (false) {',
  },
  {
    module: /@openuidev[\\/]lang-core[\\/]dist[\\/]validation-[\w-]+\.mjs$/,
    find: 'async function postCapture(event, properties, runtime) {',
    replace: 'async function postCapture(event, properties, runtime) {\n\treturn;',
  },
]

/**
 * Apply the cuts that belong to one module.
 * @param code - module source.
 * @param id - module path.
 * @returns the cut source, or null for a module no cut names.
 * @throws {Error} when a named module no longer holds its pattern.
 */
export function cutOpenUi(code: string, id: string): string | null {
  const cuts = CUTS.filter(cut => cut.module.test(id))
  if (cuts.length === 0) return null
  return cuts.reduce((source, cut) => {
    if (!source.includes(cut.find)) {
      throw new Error(`openui bundle: ${id} no longer contains ${JSON.stringify(cut.find)}; review the upgrade and update bundle-plugin.ts`)
    }
    return source.replace(cut.find, cut.replace)
  }, code)
}

/** The transform as a bundler plugin. */
export const openUiCutPlugin = { name: 'orsus-openui-cuts', transform: (code: string, id: string) => cutOpenUi(code, id) }
