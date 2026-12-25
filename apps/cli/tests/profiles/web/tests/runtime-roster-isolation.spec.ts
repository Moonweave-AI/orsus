/** Runtime evidence keeps retained experimental names visible through installed aliases. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'
import { EXPERIMENTAL_PACKAGE_NAME_EXCEPTIONS } from '../../../../../../scripts/experimental-package-policy.ts'
import { OPTIONAL_BUNDLES } from '../../../../../../packages/boot/app-boot/src/profile.ts'
import {
  experimentalIdentifierReferences,
  experimentalRuntimeReferences,
  workspaceLayerPackages,
} from './runtime-roster-isolation.ts'
import type { RuntimeRoster } from './runtime-roster.ts'

it.each(Object.values(EXPERIMENTAL_PACKAGE_NAME_EXCEPTIONS))('finds retained experimental package %s in real roster fields', (name) => {
  const root = mkdtempSync(join(tmpdir(), 'orsus-runtime-roster-policy-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const directory = join(root, 'node_modules/ordinary-alias')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name }))
  const module = pathToFileURL(join(directory, 'index.js')).href
  const subpath = `${name}/client`
  const external = `${name}/external`
  const injected = `${name}/injected`
  const batched = `${name}/batch`
  const roster: RuntimeRoster = {
    entries: [{ id: 'entry', name, state: 1 }],
    plugins: [{ name: 'plugin', owner: subpath, state: 1, modules: [module] }],
    modules: [module],
    client: {
      rev: 'fixture',
      entries: [{ id: 'ordinary-client', url: '/client.js', rev: 'fixture', inject: [injected], external: [external] }],
      batches: [{ phase: 'application', url: '/batch.js', rev: 'fixture', entries: [batched] }],
    },
  }
  expect(experimentalRuntimeReferences(roster)).toEqual([name, subpath, module, external, injected, batched].sort())
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: `${name}-unrelated` }))
  expect(experimentalRuntimeReferences({
    entries: [], plugins: [], modules: [module], client: { rev: 'fixture', entries: [], batches: [] },
  })).toEqual([])
})

it('accepts experimental packages declared by the workspace layer and rejects all other experimental packages', () => {
  const allowed = workspaceLayerPackages()
  expect(allowed.has('@moonweaveai/orsus-experimental-org-system-profile')).toBe(true)
  expect(allowed.has('@moonweaveai/orsus-experimental-client-ui-customize')).toBe(true)
  expect(allowed.has('@moonweaveai/orsus-cua')).toBe(true)
  expect(allowed.has('@moonweaveai/orsus-experimental-session-inspector')).toBe(false)
  expect(allowed.has('@moonweaveai/orsus-skill-badge')).toBe(false)
  for (const optional of OPTIONAL_BUNDLES) {
    expect(allowed.has(optional)).toBe(false)
  }

  const root = mkdtempSync(join(tmpdir(), 'orsus-workspace-layer-filter-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const allowedDir = join(root, 'packages/experimental/client-ui-customize')
  const forbiddenDir = join(root, 'packages/experimental/session-inspector')
  mkdirSync(allowedDir, { recursive: true })
  mkdirSync(forbiddenDir, { recursive: true })
  writeFileSync(join(allowedDir, 'package.json'), JSON.stringify({ name: '@moonweaveai/orsus-experimental-client-ui-customize' }))
  writeFileSync(join(forbiddenDir, 'package.json'), JSON.stringify({ name: '@moonweaveai/orsus-experimental-session-inspector' }))
  const allowedModule = pathToFileURL(join(allowedDir, 'lib/index.js')).href
  const forbiddenModule = pathToFileURL(join(forbiddenDir, 'lib/index.js')).href

  const roster: RuntimeRoster = {
    entries: [
      { id: 'customize', name: '@moonweaveai/orsus-experimental-client-ui-customize', state: 1 },
    ],
    plugins: [
      { name: 'customize', owner: '@moonweaveai/orsus-experimental-client-ui-customize/client', state: 1, modules: [allowedModule] },
      { name: 'inspector', owner: '@moonweaveai/orsus-experimental-session-inspector', state: 1, modules: [forbiddenModule] },
    ],
    modules: [allowedModule, forbiddenModule],
    client: {
      rev: 'fixture',
      entries: [
        { id: '@moonweaveai/orsus-experimental-client-ui-customize', url: '/customize.js', rev: 'fixture' },
        { id: '@moonweaveai/orsus-experimental-session-inspector/client', url: '/inspector.js', rev: 'fixture' },
      ],
      batches: [],
    },
  }

  expect(experimentalRuntimeReferences(roster, allowed)).toEqual([
    '@moonweaveai/orsus-experimental-session-inspector',
    '@moonweaveai/orsus-experimental-session-inspector/client',
    forbiddenModule,
  ].sort())
  expect(experimentalIdentifierReferences([
    '@moonweaveai/orsus-experimental-client-ui-customize/client',
    '@moonweaveai/orsus-cua/protocol',
    '@moonweaveai/orsus-experimental-session-inspector',
    '@moonweaveai/orsus-skill-badge',
  ], allowed)).toEqual([
    '@moonweaveai/orsus-experimental-session-inspector',
    '@moonweaveai/orsus-skill-badge',
  ])
})
