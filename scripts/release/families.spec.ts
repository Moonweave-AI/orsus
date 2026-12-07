/** Release family discovery, publish order, tag naming, and the bump judgements. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { officialClientBuildEnvironment, writeClientBuildRecord } from '../client-build-environment.ts'
import { ON_DEMAND_BUNDLES } from '../../packages/boot/app-boot/src/official-bundles.ts'
import { releaseFamily, type ReleaseMember } from './families.ts'
import { compareVersions, nextVendorVersion, planShared, reachesPayload } from './bump.ts'
import { verifyTag } from './verify.ts'

/**
 * A release member standing in for a manifest on disk.
 * @param directory - repository-relative package directory.
 * @param name - package name.
 * @param manifest - manifest fields the subject reads.
 * @returns The member.
 */
function member(directory: string, name: string, manifest: Record<string, unknown> = {}): ReleaseMember {
  return { directory, name, version: '0.0.1', manifest }
}

const roots: string[] = []

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

function buildFixture(environment: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-release-build-'))
  roots.push(root)
  write(join(root, 'package.json'), `${JSON.stringify({ version: environment.DSH_CLIENT_VERSION ?? '0.0.1' })}\n`)
  write(join(root, 'apps/web/dist/index.html'), '<main></main>')
  write(join(root, 'packages/client/example/lib/client.js'), 'module.exports = {}\n')
  writeClientBuildRecord(root, environment)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

describe('release families', () => {
  it('publishes all current experimental packages', () => {
    const members = releaseFamily('cantilune').members(resolve(import.meta.dirname, '../..'))

    expect(members
      .filter(member => member.directory.startsWith('packages/experimental/'))
      .map(member => member.name)).toEqual([
      '@moonweaveai/cantilune-experimental-agent-bus',
      '@moonweaveai/cantilune-experimental-agent-team-profile',
      '@moonweaveai/cantilune-experimental-agent-team',
      '@moonweaveai/cantilune-experimental-api-messages',
      '@moonweaveai/cantilune-experimental-api-speech-to-text',
      '@moonweaveai/cantilune-experimental-auto-review',
      '@moonweaveai/cantilune-experimental-automations',
      '@moonweaveai/cantilune-experimental-autonomy',
      '@moonweaveai/cantilune-experimental-badge-skill-bundle',
      '@moonweaveai/cantilune-experimental-bench',
      '@moonweaveai/cantilune-experimental-browser-use-chrome-devtools-mcp',
      '@moonweaveai/cantilune-experimental-browser-use-env',
      '@moonweaveai/cantilune-experimental-browser-use-playwright-mcp',
      '@moonweaveai/cantilune-experimental-browser-use-runtime',
      '@moonweaveai/cantilune-experimental-browser-use-stagehand-native',
      '@moonweaveai/cantilune-experimental-budget',
      '@moonweaveai/cantilune-experimental-capability-catalog',
      '@moonweaveai/cantilune-experimental-channels',
      '@moonweaveai/cantilune-experimental-claude-code-mods',
      '@moonweaveai/cantilune-experimental-client-ui-agent-team',
      '@moonweaveai/cantilune-experimental-client-ui-claude-code-mods',
      '@moonweaveai/cantilune-experimental-client-ui-command-palette',
      '@moonweaveai/cantilune-experimental-client-ui-comms',
      '@moonweaveai/cantilune-experimental-client-ui-cot-translation',
      '@moonweaveai/cantilune-experimental-client-ui-customize',
      '@moonweaveai/cantilune-experimental-client-ui-docs',
      '@moonweaveai/cantilune-experimental-client-ui-environment-view',
      '@moonweaveai/cantilune-experimental-client-ui-files',
      '@moonweaveai/cantilune-experimental-client-ui-goals-dashboards',
      '@moonweaveai/cantilune-experimental-client-ui-home-inbox',
      '@moonweaveai/cantilune-experimental-client-ui-knowledge',
      '@moonweaveai/cantilune-experimental-client-ui-messages',
      '@moonweaveai/cantilune-experimental-client-ui-people',
      '@moonweaveai/cantilune-experimental-client-ui-session-workbench',
      '@moonweaveai/cantilune-experimental-client-ui-space-views',
      '@moonweaveai/cantilune-experimental-client-ui-voice-input',
      '@moonweaveai/cantilune-experimental-client-ui-work',
      '@moonweaveai/cantilune-experimental-client-workspace-store',
      '@moonweaveai/cantilune-experimental-computer-use-cua-driver-mcp',
      '@moonweaveai/cantilune-experimental-computer-use-cua-driver-native',
      '@moonweaveai/cantilune-experimental-computer-use-env',
      '@moonweaveai/cantilune-experimental-connectors',
      '@moonweaveai/cantilune-experimental-cot-translation-bundle',
      '@moonweaveai/cantilune-experimental-cua-macos',
      '@moonweaveai/cantilune-cua',
      '@moonweaveai/cantilune-experimental-deep-research',
      '@moonweaveai/cantilune-experimental-duty',
      '@moonweaveai/cantilune-experimental-environment-apple-container',
      '@moonweaveai/cantilune-experimental-environment-docker',
      '@moonweaveai/cantilune-experimental-environment-egress',
      '@moonweaveai/cantilune-experimental-environment-images',
      '@moonweaveai/cantilune-experimental-environment-ssh',
      '@moonweaveai/cantilune-experimental-environment',
      '@moonweaveai/cantilune-experimental-evidence',
      '@moonweaveai/cantilune-experimental-evolve',
      '@moonweaveai/cantilune-experimental-harness-learning',
      '@moonweaveai/cantilune-experimental-heartbeat',
      '@moonweaveai/cantilune-hook-protocol',
      '@moonweaveai/cantilune-hooks-claude-code',
      '@moonweaveai/cantilune-hooks-codex',
      '@moonweaveai/cantilune-experimental-human-inbox',
      '@moonweaveai/cantilune-experimental-inspector-profile',
      '@moonweaveai/cantilune-experimental-inspector',
      '@moonweaveai/cantilune-experimental-intervention',
      '@moonweaveai/cantilune-experimental-mcp-apps-host',
      '@moonweaveai/cantilune-experimental-mcp-environment',
      '@moonweaveai/cantilune-experimental-media-cloud',
      '@moonweaveai/cantilune-experimental-media-comfyui',
      '@moonweaveai/cantilune-experimental-media',
      '@moonweaveai/cantilune-experimental-memory-sqlite',
      '@moonweaveai/cantilune-experimental-memory',
      '@moonweaveai/cantilune-experimental-messages-profile',
      '@moonweaveai/cantilune-experimental-messages',
      '@moonweaveai/cantilune-experimental-objectives',
      '@moonweaveai/cantilune-experimental-org-profile',
      '@moonweaveai/cantilune-experimental-org-system-profile',
      '@moonweaveai/cantilune-experimental-org',
      '@moonweaveai/cantilune-experimental-otel-genai',
      '@moonweaveai/cantilune-experimental-pack-ai-research',
      '@moonweaveai/cantilune-experimental-pack-algorithms',
      '@moonweaveai/cantilune-experimental-pack-build',
      '@moonweaveai/cantilune-experimental-pack-design',
      '@moonweaveai/cantilune-experimental-pack-finance',
      '@moonweaveai/cantilune-experimental-pack-hardware',
      '@moonweaveai/cantilune-experimental-pack-life',
      '@moonweaveai/cantilune-experimental-pack-science',
      '@moonweaveai/cantilune-experimental-pack-systems',
      '@moonweaveai/cantilune-experimental-plugin-market-bundle',
      '@moonweaveai/cantilune-experimental-ptc-runtime-python',
      '@moonweaveai/cantilune-experimental-ralph-bundle',
      '@moonweaveai/cantilune-experimental-render',
      '@moonweaveai/cantilune-experimental-research-loop',
      '@moonweaveai/cantilune-experimental-resident-profile-controller',
      '@moonweaveai/cantilune-experimental-resident',
      '@moonweaveai/cantilune-experimental-scholar',
      '@moonweaveai/cantilune-experimental-session-inspector',
      '@moonweaveai/cantilune-experimental-session-search',
      '@moonweaveai/cantilune-session-title-all-prompts-llm',
      '@moonweaveai/cantilune-experimental-session-titles-bundle',
      '@moonweaveai/cantilune-skill-badge',
      '@moonweaveai/cantilune-experimental-space-chat',
      '@moonweaveai/cantilune-experimental-space-peer-auth',
      '@moonweaveai/cantilune-experimental-speech-to-text-sensevoice',
      '@moonweaveai/cantilune-experimental-speech-to-text',
      '@moonweaveai/cantilune-experimental-taint',
      '@moonweaveai/cantilune-experimental-terminal-bundle',
      '@moonweaveai/cantilune-experimental-tool-agent-bus',
      '@moonweaveai/cantilune-experimental-tool-agent-team',
      '@moonweaveai/cantilune-experimental-tool-environment',
      '@moonweaveai/cantilune-experimental-tool-memory',
      '@moonweaveai/cantilune-tool-ralph',
      '@moonweaveai/cantilune-experimental-tool-resident',
      '@moonweaveai/cantilune-tool-session-query',
      '@moonweaveai/cantilune-tool-terminal',
      '@moonweaveai/cantilune-experimental-tool-worktree',
      '@moonweaveai/cantilune-experimental-translator',
      '@moonweaveai/cantilune-experimental-user-model',
      '@moonweaveai/cantilune-experimental-verify',
      '@moonweaveai/cantilune-experimental-voice-input-bundle',
      '@moonweaveai/cantilune-experimental-watchdog-profile',
      '@moonweaveai/cantilune-experimental-watchdog',
      '@moonweaveai/cantilune-webhook-github',
      '@moonweaveai/cantilune-webhook',
      '@moonweaveai/cantilune-experimental-webworker-packer',
      '@moonweaveai/cantilune-experimental-webworker-runtime',
      '@moonweaveai/cantilune-experimental-workforce',
      '@moonweaveai/cantilune-experimental-workspace-comms',
      '@moonweaveai/cantilune-experimental-workspace-domain',
      '@moonweaveai/cantilune-experimental-workspace-knowledge',
      '@moonweaveai/cantilune-experimental-workspace-people',
      '@moonweaveai/cantilune-experimental-workspace-work',
      '@moonweaveai/cantilune-experimental-worktree',
    ])
  })

  it('excludes private applications from the publish set', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-release-private-'))
    roots.push(root)
    write(join(root, 'apps/public/package.json'), '{"name":"@moonweaveai/cantilune-public","version":"0.0.1"}\n')
    write(join(root, 'apps/private/package.json'), '{"name":"@moonweaveai/cantilune-private","version":"0.0.1","private":true}\n')

    expect(releaseFamily('cantilune').members(root).map(entry => entry.name)).toEqual(['@moonweaveai/cantilune-public'])
  })

  it('publishes unlisted experimental packages while retaining private exclusions', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-release-experimental-'))
    roots.push(root)
    write(join(root, 'packages/experimental/prototype/package.json'), JSON.stringify({
      name: '@moonweaveai/cantilune-experimental-prototype',
      version: '0.0.1',
      publishConfig: { access: 'public' },
    }))
    write(join(root, 'packages/experimental/inspector/package.json'), JSON.stringify({
      name: '@moonweaveai/cantilune-experimental-inspector',
      version: '0.0.1',
      private: true,
    }))

    expect(releaseFamily('cantilune').members(root).map(entry => entry.name)).toEqual([
      '@moonweaveai/cantilune-experimental-prototype',
    ])
  })

  it('bumps private cantilune workspaces without adding release tags', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-release-version-'))
    roots.push(root)
    write(join(root, 'package.json'), '{"version":"0.0.1"}\n')
    write(join(root, 'apps/desktop/package.json'), '{"version":"0.0.1","private":true}\n')
    write(join(root, 'packages/experimental/prototype/package.json'), '{"version":"0.0.1","private":true}\n')
    write(join(root, 'packages/core/unselected/package.json'), '{"version":"0.0.1"}\n')

    const cantilune = releaseFamily('cantilune')
    const published = member('packages/core/published', '@moonweaveai/cantilune-published')
    const { planned } = planShared(cantilune, root, [published], '0.0.2')

    expect(planned.map(entry => ({ path: entry.manifestPath, tag: entry.tag }))).toEqual([
      { path: 'package.json', tag: undefined },
      { path: 'packages/core/published/package.json', tag: 'v0.0.2' },
      { path: 'apps/desktop/package.json', tag: undefined },
      { path: 'packages/experimental/prototype/package.json', tag: undefined },
    ])
  })

  it.each(['0.0.2-alpha.1', '0.3.0-beta.1', '0.0.2-canary.1', '0.0.2-rc.1'])(
    'accepts the explicit cantilune prerelease version %s',
    (version) => {
      const root = mkdtempSync(join(tmpdir(), 'dsh-release-prerelease-'))
      roots.push(root)
      write(join(root, 'package.json'), '{"version":"0.0.1"}\n')

      const cantilune = releaseFamily('cantilune')
      const published = member('packages/core/published', '@moonweaveai/cantilune-published')
      const plan = planShared(cantilune, root, [published], version)

      expect(plan.version).toBe(version)
      expect(plan.planned[1]?.tag).toBe(`v${version}`)
    },
  )

  it('names one tag for the whole cantilune family and one per vendored package', () => {
    const cantilune = releaseFamily('cantilune')
    const vendor = releaseFamily('vendor')
    const cli = member('apps/cli', '@moonweaveai/cantilune')
    const cordis = { ...member('vendor/cordis', '@moonweaveai/cordis'), version: '4.0.1' }

    expect(cantilune.tagFor(cli)).toBe('v0.0.1')
    expect(vendor.tagFor(cordis)).toBe('vendor-cordis-v4.0.1')
    // The prefix is constructed, not recovered from a tag: a version with a
    // hyphen would defeat any suffix-stripping.
    expect(vendor.tagPrefixFor({ ...cordis, version: '4.0.0-rc.7' })).toBe('vendor-cordis-v')
    expect(vendor.tagFor({ ...cordis, version: '4.0.0-rc.7' })).toBe('vendor-cordis-v4.0.0-rc.7')
  })

  it('rejects vendor-* tags when verifying the cantilune family', () => {
    const cantilune = releaseFamily('cantilune')
    const cli = { ...member('apps/cli', '@moonweaveai/cantilune'), version: '0.3.0-beta.1' }

    expect(() => { verifyTag(cantilune, [cli], 'refs/tags/v0.3.0-beta.1') }).not.toThrow()
    expect(() => { verifyTag(cantilune, [cli], 'refs/tags/vendor-cordis-v4.0.1') })
      .toThrow(/tag vendor-cordis-v4\.0\.1 does not belong to release family cantilune/)
  })

  it('assigns alpha, beta, and canary dist-tags only to cantilune releases', () => {
    const cantilune = releaseFamily('cantilune')
    const vendor = releaseFamily('vendor')

    expect(cantilune.distTagForVersion('0.0.2-alpha.1')).toBe('alpha')
    expect(cantilune.distTagForVersion('0.3.0-beta.1')).toBe('beta')
    expect(cantilune.distTagForVersion('0.0.2-canary.1')).toBe('canary')
    expect(cantilune.distTagForVersion('0.0.2-rc.1')).toBe('next')
    expect(cantilune.distTagForVersion('0.0.2')).toBeUndefined()
    expect(vendor.distTagForVersion('4.0.1-alpha.1')).toBe('next')
    expect(vendor.distTagForVersion('4.0.1-beta.1')).toBe('next')
    expect(vendor.distTagForVersion('4.0.1-canary.1')).toBe('next')
  })

  it('rejects a family whose members disagree on the shared version', () => {
    const cantilune = releaseFamily('cantilune')
    const members = [member('apps/cli', '@moonweaveai/cantilune'), { ...member('apps/web', '@moonweaveai/cantilune-web-frontend'), version: '0.0.2' }]

    expect(() => { cantilune.verifyVersions(members) }).toThrow(/must share one version/)
    expect(() => { cantilune.verifyVersions([members[0]!]) }).not.toThrow()
  })

  it('accepts independent vendored versions and rejects an unpublishable one', () => {
    const vendor = releaseFamily('vendor')
    const members = [
      { ...member('vendor/cordis', '@moonweaveai/cordis'), version: '4.0.1' },
      { ...member('vendor/cosmokit', '@moonweaveai/cosmokit'), version: '1.8.2' },
    ]

    expect(() => { vendor.verifyVersions(members) }).not.toThrow()
    expect(() => { vendor.verifyVersions([{ ...members[0]!, version: 'latest' }]) }).toThrow(/unpublishable version/)
  })

  it('requires a current official client build only for cantilune artifacts', () => {
    const cantilune = releaseFamily('cantilune')
    const vendor = releaseFamily('vendor')
    const officialEnvironment = officialClientBuildEnvironment(resolve(import.meta.dirname, '../..'))
    vi.stubEnv('DSH_CLIENT_COMMIT_HASH', officialEnvironment.DSH_CLIENT_COMMIT_HASH)
    const official = buildFixture(officialEnvironment)
    const defaultBuild = buildFixture({})
    const missing = join(defaultBuild, 'missing')
    write(join(missing, 'package.json'), `${JSON.stringify({ version: officialEnvironment.DSH_CLIENT_VERSION })}\n`)

    expect(() => { cantilune.verifyBuildArtifacts(official) }).not.toThrow()
    expect(() => { cantilune.verifyBuildArtifacts(defaultBuild) }).toThrow(/DSH_CLIENT_TITLE/)
    expect(() => { cantilune.verifyBuildArtifacts(missing) }).toThrow(/record.*missing/)
    expect(() => { vendor.verifyBuildArtifacts(missing) }).not.toThrow()

    write(join(official, 'packages/client/example/lib/client.js'), 'module.exports = { changed: true }\n')
    expect(() => { cantilune.verifyBuildArtifacts(official) }).toThrow(/artifacts differ/)
  })

  it('publishes a dependency before its consumer, and orders ties by name', () => {
    const cantilune = releaseFamily('cantilune')
    const members = [
      member('packages/a/consumer', '@moonweaveai/cantilune-consumer', { dependencies: { '@moonweaveai/cantilune-library': 'workspace:^' } }),
      member('packages/a/library', '@moonweaveai/cantilune-library'),
      member('packages/a/zebra', '@moonweaveai/cantilune-zebra'),
    ]

    expect(cantilune.publishOrder(members).order.map(entry => entry.name)).toEqual([
      '@moonweaveai/cantilune-library',
      '@moonweaveai/cantilune-consumer',
      '@moonweaveai/cantilune-zebra',
    ])
  })

  it('publishes on-demand catalog members before cantilune without adding installed dependencies', () => {
    const cantilune = member('apps/cli', '@moonweaveai/cantilune')
    const providers = ON_DEMAND_BUNDLES.map(name => member(`packages/subagent/${name}`, name))
    const plan = releaseFamily('cantilune').publishOrder([cantilune, ...providers])
    expect(plan.order.map(entry => entry.name)).toEqual([...ON_DEMAND_BUNDLES, cantilune.name])
    expect(cantilune.manifest).toEqual({})
    expect(plan.droppedPeerEdges).toEqual([])
  })

  it('rejects an advertised provider missing from the public release family', () => {
    expect(() => releaseFamily('cantilune').publishOrder([member('apps/cli', '@moonweaveai/cantilune')]))
      .toThrow('Official catalog prerequisite')
  })

  it('keeps catalog prerequisites ahead of a cantilune peer declaration', () => {
    const cantilune = member('apps/cli', '@moonweaveai/cantilune')
    const providers = ON_DEMAND_BUNDLES.map(name => member(`packages/subagent/${name}`, name, {
      peerDependencies: { '@moonweaveai/cantilune': 'workspace:*' },
    }))
    const plan = releaseFamily('cantilune').publishOrder([cantilune, ...providers])
    expect(plan.order.map(entry => entry.name)).toEqual([...ON_DEMAND_BUNDLES, cantilune.name])
    expect(plan.droppedPeerEdges).toEqual(ON_DEMAND_BUNDLES.map(name => ({ consumer: name, peer: cantilune.name })))
  })

  it.each(['dependencies', 'optionalDependencies', 'peerDependencies'])(
    'requires exact packed cantilune %s while preserving external ranges', (section) => {
      const pkg = member('packages/example/provider', '@moonweaveai/cantilune-provider')
      const family = releaseFamily('cantilune')
      const manifest = { name: pkg.name, version: pkg.version, [section]: { '@moonweaveai/cantilune-tools': pkg.version, external: '^4.0.0' } }
      expect(() => { family.validatePackedManifest(pkg, manifest) }).not.toThrow()
      for (const range of ['workspace:*', '^0.0.1', '~0.0.1', '0.0.2', '*']) {
        expect(() => { family.validatePackedManifest(pkg, { ...manifest, [section]: { '@moonweaveai/cantilune-tools': range } }) })
          .toThrow(`packed ${section}.@moonweaveai/cantilune-tools must equal`)
      }
    },
  )

  it('checks packed identities and preserves independent vendor versions', () => {
    const pkg = member('vendor/example', '@moonweaveai/example')
    const family = releaseFamily('vendor')
    expect(() => { family.validatePackedManifest(pkg, { name: pkg.name, version: pkg.version, dependencies: { '@moonweaveai/cantilune-tools': '^4.0.0' } }) })
      .not.toThrow()
    expect(() => { family.validatePackedManifest(pkg, { name: '@moonweaveai/other', version: pkg.version }) }).toThrow('packed identity')
    expect(() => { family.validatePackedManifest(pkg, { name: pkg.name, version: '0.0.2' }) }).toThrow('packed identity')
  })

  it('reports a runtime dependency cycle instead of emitting an arbitrary order', () => {
    const cantilune = releaseFamily('cantilune')
    const members = [
      member('packages/a/left', '@moonweaveai/cantilune-left', { dependencies: { '@moonweaveai/cantilune-right': 'workspace:^' } }),
      member('packages/a/right', '@moonweaveai/cantilune-right', { dependencies: { '@moonweaveai/cantilune-left': 'workspace:^' } }),
    ]

    expect(() => { cantilune.publishOrder(members) }).toThrow(/dependency cycle/)
  })

  it('publishes a peer before its consumer', () => {
    const cantilune = releaseFamily('cantilune')
    const members = [
      member('packages/a/consumer', '@moonweaveai/cantilune-consumer', { peerDependencies: { '@moonweaveai/cantilune-zebra': 'workspace:^' } }),
      member('packages/a/zebra', '@moonweaveai/cantilune-zebra'),
    ]

    // Name order alone would place the consumer first; the peer edge moves it.
    expect(cantilune.publishOrder(members).order.map(entry => entry.name)).toEqual([
      '@moonweaveai/cantilune-zebra',
      '@moonweaveai/cantilune-consumer',
    ])
  })

  it('orders around a peer cycle rather than refusing to publish, and reports the edge it dropped', () => {
    const cantilune = releaseFamily('cantilune')
    const members = [
      member('packages/a/left', '@moonweaveai/cantilune-left', { peerDependencies: { '@moonweaveai/cantilune-right': 'workspace:^' } }),
      member('packages/a/right', '@moonweaveai/cantilune-right', { peerDependencies: { '@moonweaveai/cantilune-left': 'workspace:^' } }),
    ]

    // Sibling packages declare each other as peers, and npm treats an unmet peer
    // as a warning, so this pair has to publish rather than fail the release.
    const plan = cantilune.publishOrder(members)
    expect(plan.order.map(entry => entry.name)).toEqual([
      '@moonweaveai/cantilune-right',
      '@moonweaveai/cantilune-left',
    ])
    // One of the two edges has to give, and which one it is belongs in the log.
    expect(plan.droppedPeerEdges).toEqual([
      { consumer: '@moonweaveai/cantilune-right', peer: '@moonweaveai/cantilune-left' },
    ])
  })

  it('honours an install edge even when a peer cycle surrounds it', () => {
    const cantilune = releaseFamily('cantilune')
    const members = [
      member('packages/a/base', '@moonweaveai/cantilune-base', { peerDependencies: { '@moonweaveai/cantilune-consumer': 'workspace:^' } }),
      member('packages/a/consumer', '@moonweaveai/cantilune-consumer', {
        dependencies: { '@moonweaveai/cantilune-base': 'workspace:^' },
        peerDependencies: { '@moonweaveai/cantilune-base': 'workspace:^' },
      }),
    ]

    // The install edge is absolute: base publishes first, and the peer edge that
    // would reverse it is the one dropped.
    const plan = cantilune.publishOrder(members)
    expect(plan.order.map(entry => entry.name)).toEqual([
      '@moonweaveai/cantilune-base',
      '@moonweaveai/cantilune-consumer',
    ])
    expect(plan.droppedPeerEdges).toEqual([
      { consumer: '@moonweaveai/cantilune-base', peer: '@moonweaveai/cantilune-consumer' },
    ])
  })

  it('refuses an order that would publish a consumer before a dependency it installs', () => {
    const cantilune = releaseFamily('cantilune')
    const members = [
      member('packages/a/alpha', '@moonweaveai/cantilune-alpha', { peerDependencies: { '@moonweaveai/cantilune-bravo': 'workspace:^' } }),
      member('packages/a/bravo', '@moonweaveai/cantilune-bravo', { peerDependencies: { '@moonweaveai/cantilune-charlie': 'workspace:^' } }),
      member('packages/a/charlie', '@moonweaveai/cantilune-charlie', { dependencies: { '@moonweaveai/cantilune-alpha': 'workspace:^' } }),
    ]

    // A cycle of two peer edges closed by one install edge: dropping a peer edge
    // would order this, and the traversal drops the install edge instead. That
    // order would publish charlie before the alpha it installs, so it is refused
    // here rather than published.
    expect(() => { cantilune.publishOrder(members) }).toThrow(
      /no publish order honours @moonweaveai\/cantilune-charlie -> @moonweaveai\/cantilune-alpha/,
    )
  })

  it('ignores devDependencies when ordering', () => {
    const cantilune = releaseFamily('cantilune')
    const members = [
      member('packages/a/alpha', '@moonweaveai/cantilune-alpha', { devDependencies: { '@moonweaveai/cantilune-zebra': 'workspace:^' } }),
      member('packages/a/zebra', '@moonweaveai/cantilune-zebra'),
    ]

    // A dev dependency is absent from the published package, so it must not move
    // the consumer behind it.
    expect(cantilune.publishOrder(members).order.map(entry => entry.name)).toEqual([
      '@moonweaveai/cantilune-alpha',
      '@moonweaveai/cantilune-zebra',
    ])
  })

  it('applies the harness payload policy to cantilune and keeps upstream payloads for vendored packages', () => {
    const cantilune = releaseFamily('cantilune')
    const vendor = releaseFamily('vendor')
    const harness = member('packages/a/library', '@moonweaveai/cantilune-library')
    const vendored = member('vendor/cordis', '@moonweaveai/cordis')

    expect(() => { cantilune.validatePayload(harness, ['package/lib/index.js', 'package/src/index.ts']) })
      .toThrow(/publishes source file/)
    expect(() => { vendor.validatePayload(vendored, ['package/lib/index.js', 'package/src/index.ts']) }).not.toThrow()
    expect(() => { vendor.validatePayload(vendored, []) }).toThrow(/empty tarball/)
  })

  it('drives the installed entry only for the family that publishes one', () => {
    expect(releaseFamily('cantilune').installedEntry).toEqual({ packageName: '@moonweaveai/cantilune', binPath: 'lib/bin.js' })
    expect(releaseFamily('vendor').installedEntry).toBeUndefined()
  })

  it('rejects an unknown family identifier', () => {
    expect(() => { releaseFamily('native') }).toThrow(/unknown release family/)
  })
})

describe('vendored version baseline', () => {
  it('drops an upstream prerelease segment and increments the patch', () => {
    expect(nextVendorVersion('4.0.0-rc.7', undefined)).toBe('4.0.1')
    expect(nextVendorVersion('1.0.0-rc.5', undefined)).toBe('1.0.1')
    expect(nextVendorVersion('1.8.1', undefined)).toBe('1.8.2')
  })

  it('increments from the last published version when a re-sync restored a lower one', () => {
    // Upstream moved rc.7 -> rc.8 after this repository published 4.0.1;
    // incrementing the manifest alone would name 4.0.1 a second time.
    expect(nextVendorVersion('4.0.0-rc.8', '4.0.1')).toBe('4.0.2')
    expect(nextVendorVersion('4.1.0', '4.0.1')).toBe('4.1.1')
  })

  it('appends a rehearsal prerelease without consuming its release numbers', () => {
    // A rehearsal burns 4.0.1-rc.1 and leaves 4.0.1 free, so the stable release
    // that follows takes those same numbers instead of skipping to 4.0.2.
    expect(nextVendorVersion('4.0.0-rc.7', undefined, 'rc.1')).toBe('4.0.1-rc.1')
    expect(nextVendorVersion('4.0.0-rc.7', '4.0.1-rc.1', 'rc.2')).toBe('4.0.1-rc.2')
    expect(nextVendorVersion('4.0.0-rc.7', '4.0.1-rc.1')).toBe('4.0.1')
    expect(nextVendorVersion('4.0.0-rc.7', '4.0.1')).toBe('4.0.2')
  })
})

describe('version precedence', () => {
  it('orders alpha, canary, and release-candidate versions by semver precedence', () => {
    expect(compareVersions('4.0.1-alpha.1', '4.0.1-canary.1')).toBeLessThan(0)
    expect(compareVersions('4.0.1-canary.1', '4.0.1-rc.1')).toBeLessThan(0)
    expect(compareVersions('4.0.1-rc.1', '4.0.1')).toBeLessThan(0)
  })

  it('ranks a release above the prerelease it follows', () => {
    // git --sort=v:refname disagrees, placing 4.0.1-rc.1 above 4.0.1, which is
    // why the newest published version is chosen here rather than by git.
    expect(compareVersions('4.0.1', '4.0.1-rc.1')).toBeGreaterThan(0)
    expect(compareVersions('4.0.1-rc.1', '4.0.1')).toBeLessThan(0)
  })

  it('compares numeric prerelease fields numerically', () => {
    expect(compareVersions('4.0.1-rc.10', '4.0.1-rc.1')).toBeGreaterThan(0)
    expect(compareVersions('4.0.1-rc.2', '4.0.1-rc.10')).toBeLessThan(0)
  })

  it('ranks a numeric field below an alphanumeric one, and a shorter list below a longer', () => {
    expect(compareVersions('4.0.1-1', '4.0.1-alpha')).toBeLessThan(0)
    expect(compareVersions('4.0.1-rc', '4.0.1-rc.1')).toBeLessThan(0)
    expect(compareVersions('4.0.2', '4.0.1')).toBeGreaterThan(0)
    expect(compareVersions('4.0.1-rc.1', '4.0.1-rc.1')).toBe(0)
  })
})

describe('payload change judgement', () => {
  const sourceShipping = member('vendor/cosmokit', '@moonweaveai/cosmokit', {
    files: ['lib/index.js', 'lib/types/**/*.d.ts', 'src'],
  })
  const buildOutputOnly = member('vendor/cordis', '@moonweaveai/cordis', {
    files: ['lib/index.js', 'lib/types/**/*.d.ts', 'bin.js'],
  })

  it('counts the manifest and the files npm always publishes', () => {
    expect(reachesPayload(sourceShipping, 'vendor/cosmokit/package.json')).toBe(true)
    expect(reachesPayload(sourceShipping, 'vendor/cosmokit/README.md')).toBe(true)
    expect(reachesPayload(sourceShipping, 'vendor/cosmokit/src/index.ts')).toBe(true)
  })

  it('counts build inputs for a package whose payload is build output', () => {
    // cordis publishes lib/ only, and lib/ is not tracked: without this, a real
    // source change reads as "nothing changed" and the next publish fails on a
    // version whose bytes moved.
    expect(reachesPayload(buildOutputOnly, 'vendor/cordis/src/context.ts')).toBe(true)
    expect(reachesPayload(buildOutputOnly, 'vendor/cordis/tsconfig.json')).toBe(true)
  })

  it('ignores paths no tarball carries', () => {
    expect(reachesPayload(sourceShipping, 'vendor/cosmokit/tests/unit.spec.ts')).toBe(false)
    expect(reachesPayload(sourceShipping, 'vendor/cosmokit/CHANGELOG.md')).toBe(false)
    // The README pattern is deliberately loose: over-reporting a change costs one
    // unnecessary patch bump, while under-reporting fails the next publish on a
    // version whose bytes moved.
    expect(reachesPayload(sourceShipping, 'vendor/cosmokit/README.i18n.yaml')).toBe(true)
    expect(reachesPayload(member('packages/a/library', '@moonweaveai/cantilune-library', { files: ['lib/index.js'] }),
      'packages/a/library/tests/library.spec.ts')).toBe(false)
  })
})
