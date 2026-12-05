/** The built Host entry can resolve its dependencies after package sources are removed. */
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

it('imports the built environment view Host without resolving dependency source files', async () => {
  const entry = new URL('../lib/index.js', import.meta.url)
  const run = promisify(execFile)
  const { stdout } = await run(process.execPath, ['--input-type=module', '--eval', `
    import { registerHooks } from 'node:module'
    registerHooks({ resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context)
      if (specifier.startsWith('@moonweaveai/') && specifier.includes('/src/')) throw new Error('Published package imports a source file: ' + specifier)
      return result
    } })
    const host = await import(process.argv[1])
    process.stdout.write(host.default.name)
  `, entry.href], { cwd: fileURLToPath(new URL('..', import.meta.url)) })
  expect(stdout).toBe('EnvironmentViewController')
})
