import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const decoratorSyntax = /^\s*@[A-Za-z_$][\w$]*/m

/**
 * Worker arguments that keep process-wide Web Storage from shadowing jsdom storage.
 * Node lists the positive spelling in `allowedNodeEnvironmentFlags` for this negatable flag.
 */
export const vitestExecArgv = process.allowedNodeEnvironmentFlags.has('--webstorage') ? ['--no-webstorage'] : []

/**
 * Transform standard TypeScript decorators before Vite's default parser sees source files.
 * @returns a pre-transform Vite plugin shared by source-mode test configurations.
 */
export function standardDecoratorPlugin() {
  return {
    name: 'orsus-standard-decorators',
    enforce: 'pre' as const,
    transform(code: string, id: string) {
      const file = id.split('?', 1)[0]!
      if (!/\.[cm]?tsx?$/.test(file) || !decoratorSyntax.test(code)) return
      const result = ts.transpileModule(code, {
        fileName: file,
        compilerOptions: {
          target: ts.ScriptTarget.ES2024,
          module: ts.ModuleKind.ESNext,
          ...(file.endsWith('x') ? { jsx: ts.JsxEmit.ReactJSX } : {}),
          sourceMap: true,
        },
      })
      return {
        code: result.outputText
          .replace(
            /^(\s*)(__esDecorate\()/gmu,
            '$1/* v8 ignore next -- compiler-synthetic decorator accessors have no source behavior */ $2',
          )
          .replace(/\n?\/\/# sourceMappingURL=.*$/u, '\n'),
        map: result.sourceMapText,
      }
    },
  }
}

/** Generated client modules, which exist only after a build: `@moonweaveai/<package>/remote`. */
const GENERATED_REMOTE = /^@moonweaveai\/[\w-]+\/remote$/u
const PACKAGES = fileURLToPath(new URL('./packages/', import.meta.url))

/** The source of a workspace module that `import.meta.resolve` addressed by its built file. */
function sourceOfBuilt(url: string): string | undefined {
  const [, directory, name] = /^(.+)[\\/]lib[\\/](?:types[\\/])?(.+)\.js$/u.exec(fileURLToPath(url)) ?? []
  if (directory === undefined || name === undefined || !existsSync(directory)) return undefined
  const source = join(realpathSync(directory), 'src', `${name}.ts`)
  return source.startsWith(PACKAGES) && existsSync(source) ? source : undefined
}

/**
 * Keep unit tests independent of build output, so that they give the same result with and without it. A generated client
 * module becomes an empty contribution, and a test that needs one mocks it. A module addressed by the URL of its built
 * file, as product code does for plugins it mounts by name, comes from its source.
 * @returns a Vite plugin for the source-mode unit configuration.
 */
export function sourcePlanePlugin() {
  return {
    name: 'orsus-source-plane',
    enforce: 'pre' as const,
    resolveId(id: string) {
      if (GENERATED_REMOTE.test(id)) return `\0${id}`
      return id.startsWith('file:') ? sourceOfBuilt(id) : undefined
    },
    load(id: string) { return id.startsWith('\0') && GENERATED_REMOTE.test(id.slice(1)) ? 'export default {}\n' : undefined },
  }
}
