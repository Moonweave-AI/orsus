// Stand-in for pnpm in the install specs, run as a real child process of the plugin manager.
// FAKE_PNPM_MODE: `install` writes the package, `block` records its pid and never exits.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [command, spec] = process.argv.slice(2)
const dir = process.cwd()
const env = process.env
const manifestPath = join(dir, 'package.json')
const manifest = () => JSON.parse(readFileSync(manifestPath, 'utf8'))
const name = env.FAKE_PNPM_NAME

if (command === 'add') {
  const next = { ...manifest(), dependencies: { ...manifest().dependencies, [name]: spec } }
  if (env.FAKE_PNPM_MODE === 'block') {
    // Half-done work, as an interrupted real run leaves it, then a hang.
    writeFileSync(manifestPath, JSON.stringify(next))
    writeFileSync(env.FAKE_PNPM_PIDFILE, String(process.pid))
    setInterval(() => {}, 1000)
  } else {
    const path = join(dir, 'node_modules', name)
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'package.json'), JSON.stringify({ name, version: env.FAKE_PNPM_VERSION, orsus: { bundle: { patch: './cordis.patch.yml' } } }))
    writeFileSync(join(path, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: 'diagram-render', name: env.FAKE_PNPM_PLUGIN_URL }] }]))
    writeFileSync(manifestPath, JSON.stringify(next))
    writeFileSync(join(dir, 'pnpm-lock.yaml'), [
      "lockfileVersion: '9.0'", '', 'importers:', '', '  .:', '    dependencies:', `      ${name}:`, `        specifier: ${spec}`, `        version: ${spec}`, '',
      'packages:', '', `  ${name}@${spec}:`, `    resolution: {commit: ${env.FAKE_PNPM_COMMIT}, repo: https://example.test/acme/diagram-kit.git, type: git}`,
      `    version: ${env.FAKE_PNPM_VERSION}`, '',
    ].join('\n'))
  }
} else if (command === 'remove') {
  const { [spec]: _removed, ...rest } = manifest().dependencies ?? {}
  writeFileSync(manifestPath, JSON.stringify({ ...manifest(), dependencies: rest }))
  rmSync(join(dir, 'node_modules', spec), { recursive: true, force: true })
  rmSync(join(dir, 'pnpm-lock.yaml'), { force: true })
} else {
  process.exit(1)
}
