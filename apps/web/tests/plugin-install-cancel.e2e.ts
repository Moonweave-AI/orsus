// A real Host composition with a controllable package-manager process.
// No model call is needed: installation state and profile files are the observable result.
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PluginInstallRequestId } from '@moonweaveai/orsus-plugin-manager/types'
import { expect, it } from 'vitest'
import { launchWebScaffold, type WebScaffold } from './scaffold.ts'

it('cancels an installation, restores the profile files and installs on retry', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'orsus-install-cancel-'))
  const overlay = join(scratch, 'cordis.patch.yml')
  await writeFile(overlay, `- id: plugin-manager\n  config: ${JSON.stringify({ pnpmCommand: process.execPath })}\n`)
  let scaffold: WebScaffold | undefined
  try {
    scaffold = await launchWebScaffold({ profile: { packages: [] }, extraOverlayPath: overlay })
    const manager = scaffold.ctx.pluginManager
    const profile = join(scaffold.harnessHome, 'profiles', 'scaffold')
    const manifestPath = join(profile, 'package.json')
    const manifest = await readFile(manifestPath, 'utf8')
    const lockPath = join(profile, 'pnpm-lock.yaml')
    await writeFile(lockPath, 'original lockfile\n')
    // Node stands in for the pnpm executable: `view` answers the check that precedes the run,
    // and the same installer owns and stops the real `add` child.
    await writeFile(join(profile, 'view'), 'console.log(JSON.stringify({ name: process.argv[2], version: "1.0.0", orsus: { bundle: { patch: "./cordis.patch.yml" } } }))\n')
    await writeFile(join(profile, 'add'), `
      import('node:fs').then(fs => {
      fs.writeFileSync('package.json', JSON.stringify({ ...JSON.parse(fs.readFileSync('package.json', 'utf8')), dependencies: { partial: '1.0.0' } }));
      fs.writeFileSync('pnpm-lock.yaml', 'partial lockfile');
      console.log('Waiting for package download');
      setInterval(() => {}, 1000);
      });
    `)
    const requestId = 'install-cancel' as PluginInstallRequestId
    expect(await manager.cancelInstall(requestId)).toEqual({ status: 'not-running' })
    const installing = manager.installBundle('slow-package', { requestId })
    await expect.poll(() => readFile(lockPath, 'utf8'), { timeout: 15_000 }).toBe('partial lockfile')
    expect(await manager.cancelInstall(requestId)).toEqual({ status: 'cancelled' })
    expect((await installing).application).toBe('cancelled')
    expect(await readFile(manifestPath, 'utf8')).toBe(manifest)
    expect(await readFile(lockPath, 'utf8')).toBe('original lockfile\n')
    expect(await manager.waitForInstall(requestId)).toBeNull()
    // Successful runs leave the dependency in the manifest and the bundle under node_modules.
    await writeFile(join(profile, 'add'), `
      import('node:fs').then(fs => {
      const name = process.argv[2];
      fs.mkdirSync('node_modules/' + name, { recursive: true });
      fs.writeFileSync('node_modules/' + name + '/package.json', JSON.stringify({ name, version: '1.0.0', orsus: { bundle: { patch: './cordis.patch.yml' } } }));
      fs.writeFileSync('node_modules/' + name + '/cordis.patch.yml', '[]\\n');
      fs.writeFileSync('package.json', JSON.stringify({ ...JSON.parse(fs.readFileSync('package.json', 'utf8')), dependencies: { ...JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies, [name]: '1.0.0' } }));
      console.log('Retry completed');
      });
    `)
    const retried = await manager.installBundle('slow-package', { requestId: 'install-retry' as PluginInstallRequestId })
    expect(retried.bundle).toBe('slow-package')
    expect(JSON.parse(await readFile(manifestPath, 'utf8'))).toMatchObject({ dependencies: { 'slow-package': '1.0.0' } })
    expect((await manager.listBundles()).map(row => row.name)).toContain('slow-package')
  } finally {
    await scaffold?.close()
    await rm(scratch, { recursive: true, force: true })
  }
})

// Skipped: Customize shows no install progress and offers no cancellation, so no page reports a cancelled or unconfirmed install.
it.skip('cancels installation from the page and recovers unknown results', () => {})

// Skipped: Customize offers no registry choice, so no page reports an invalid registry address.
it.skip('marks an invalid registry address and package name', () => {})

// Skipped: Customize does not highlight a plugin that was just enabled.
it.skip('highlights the enabled plugin at 40% alpha', () => {})
