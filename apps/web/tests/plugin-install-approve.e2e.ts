// A real Host/browser composition with a controllable package-manager process: pnpm leaves an install script
// undecided, the Host names the blocked package, and the approved retry installs it. Customize has no build-script
// approval, so the approval runs through the Host's plugin manager and Customize shows the installed bundle.
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { ensurePersonalSpace, openCustomize, ORGANIZATION_PROFILE } from './customize-support.ts'
import { ZH_BROWSER_LOCALE } from './support.ts'

it('names blocked install scripts and installs once they are allowed', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'orsus-install-approve-'))
  const overlay = join(scratch, 'cordis.patch.yml')
  await writeFile(overlay, `- id: plugin-manager\n  config: ${JSON.stringify({ pnpmCommand: process.execPath })}\n`)
  let scaffold: WebScaffold | undefined
  try {
    scaffold = await launchWebScaffold({
      ...ORGANIZATION_PROFILE, extraOverlayPath: [...ORGANIZATION_PROFILE.extraOverlayPath, overlay], profile: { packages: [] },
    })
    await ensurePersonalSpace(scaffold)
    const browser = await chromium.launch()
    try {
      const profile = join(scaffold.harnessHome, 'profiles', 'scaffold')
      const policyPath = join(profile, 'pnpm-workspace.yaml')
      // Node stands in for pnpm: `view` answers the check, and `add` first leaves the script undecided in the
      // profile policy the way pnpm 11 does and fails; once the policy allows it, the same `add` installs the package.
      await writeFile(join(profile, 'view'), 'console.log(JSON.stringify({ name: "native-package", version: "1.0.0", orsus: { bundle: { patch: "./cordis.patch.yml" } } }))\n')
      await writeFile(join(profile, 'add'), `
        import('node:fs').then(fs => {
        const policy = fs.readFileSync('pnpm-workspace.yaml', 'utf8');
        if (!/native-package: true/.test(policy)) {
          const pending = '  native-package: set this to true or false\\n';
          fs.writeFileSync('pnpm-workspace.yaml', /^allowBuilds:/m.test(policy)
            ? policy.replace(/^allowBuilds:\\n/m, 'allowBuilds:\\n' + pending)
            : policy + 'allowBuilds:\\n' + pending);
          console.error('ERR_PNPM_IGNORED_BUILDS  Ignored build scripts: native-package');
          process.exitCode = 1;
          return;
        }
        fs.mkdirSync('node_modules/native-package', { recursive: true });
        fs.writeFileSync('node_modules/native-package/package.json', JSON.stringify({ name: 'native-package', version: '1.0.0', orsus: { bundle: { patch: './cordis.patch.yml' } } }));
        fs.writeFileSync('node_modules/native-package/cordis.patch.yml', '[]\\n');
        fs.writeFileSync('package.json', JSON.stringify({ ...JSON.parse(fs.readFileSync('package.json', 'utf8')), dependencies: { 'native-package': '1.0.0' } }));
        console.log('Built native-package');
        });
      `)
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: ZH_BROWSER_LOCALE })
      const tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl)
      await page.waitForSelector('[class*="frame"]')
      const manager = scaffold.ctx.get('pluginManager')!
      const blocked = await manager.installBundle('native-package')
      expect(blocked, JSON.stringify(blocked)).toMatchObject({ application: 'failed', pendingBuilds: ['native-package'] })
      expect(await readFile(policyPath, 'utf8')).toContain('native-package: set this to true or false')
      // The Host saves the permission before running pnpm again.
      const installed = await manager.installBundle('native-package', { approvedBuilds: ['native-package'] })
      expect(installed, JSON.stringify(installed)).toMatchObject({ approvedBuilds: ['native-package'] })
      expect(installed.application).not.toBe('failed')
      expect(await readFile(policyPath, 'utf8')).toMatch(/native-package: true/)
      expect(JSON.parse(await readFile(join(profile, 'package.json'), 'utf8'))).toMatchObject({ dependencies: { 'native-package': '1.0.0' } })
      const customize = await openCustomize(page)
      await customize.getByRole('switch', { name: '启用 native-package', exact: true }).waitFor({ timeout: 20_000 })
      expect(tripwire.pageErrors).toEqual([])
    } finally { await browser.close() }
  } finally {
    await scaffold?.close()
    await rm(scratch, { recursive: true, force: true })
  }
})
