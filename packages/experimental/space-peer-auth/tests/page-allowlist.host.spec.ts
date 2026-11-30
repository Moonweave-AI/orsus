/**
 * Every Remote method is either proof-capable, excluded for a stated reason, or part of a namespace that is
 * explicitly owner-only. A new Remote namespace fails here until it is classified.
 */
import { globSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { spaceLocalOwnerEndpoint, spacePeerUnaryEndpoints } from '../src/protocol.ts'

const EXPERIMENTAL = fileURLToPath(new URL('../../', import.meta.url))
const PACKAGES = fileURLToPath(new URL('../../../', import.meta.url))

/**
 * Namespaces that no Space member may call. None of their methods is on the proof allowlist, so the member
 * channel refuses them with 401 and the shared handler refuses a proof-bearing request with 403. A namespace
 * that gains an allowlisted method leaves this list and is classified per method instead.
 */
const OWNER_ONLY: Readonly<Record<string, readonly string[]>> = {
  'Host administration (accounts, plugins, profile, configuration, credentials, models, jobs, remote access)': [
    'accountController', 'jobController', 'remoteAccess', 'credentialsController', 'settingsController', 'mcpController',
    'pluginConfigController', 'pluginManager', 'pluginMarket', 'pluginRegistryProbe', 'pluginInventory', 'llm',
    'permissionPresets', 'agentPresets', 'dynamicCordisRunner', 'claudeCodeMods', 'watchdogControl', 'productAnalytics',
  ],
  'Local Sessions, terminals, workspaces and files on the owner device': [
    'sessionController', 'sessionFileReferences', 'sessionSkillCatalog', 'sessionReferenceResolver', 'terminalController',
    'directoryPickerController', 'workspaceController', 'workspaceFiles', 'fileUploads', 'officeToPdf', 'sessionFeedback',
    'messageFeedback', 'commands', 'userQuestions', 'goals', 'schedule', 'subagents', 'cotTranslation',
  ],
  'Space administration, messaging and data collection driven by the owner session': [
    'spaceController', 'teamController', 'messageController', 'speechController', 'feedController',
    'memberPreferencesController',
  ],
}

const EXCLUDED: Readonly<Record<string, string>> = {
  [spaceLocalOwnerEndpoint]: 'Reports the automatic binding of the transport Peer. A member proof would replace that Peer.',
  'inbox/watchApprovals': 'A stream. The proof allowlist covers unary routes only.',
  'workspace/watch': 'A stream. The proof allowlist covers unary routes only.',
  'appCenterPage/read': 'Host owner configuration. The controller refuses a Peer that resolves to a Space member.',
  'appCenterPage/replace': 'Host owner configuration. The controller refuses a Peer that resolves to a Space member.',
  'chatPage/linkSession': 'Writes a Session id into a conversation for every member. The id is not checked against the caller, so it stays local.',
  'chatPage/updateGroup': 'Edits shared group settings. No peer-allowed channel operation edits membership or settings, so it stays local.',
  'chatPage/addMember': 'Changes group membership. No peer-allowed channel operation does this, so it stays local.',
  'chatPage/removeMember': 'Changes group membership. No peer-allowed channel operation does this, so it stays local.',
  'chatPage/leaveGroup': 'Changes group membership. No peer-allowed channel operation does this, so it stays local.',
  'chatPage/deleteGroup': 'Deletes a group for every member. No peer-allowed channel operation does this, so it stays local.',
  'chatPage/restoreGroup': 'Restores a group for every member. No peer-allowed channel operation does this, so it stays local.',
  'automationsPage/readProposal': 'Local Session review. The controller does not authorize a Space member to read the named Session.',
  'automationsPage/decideProposal': 'Local Session review. The controller does not authorize a Space member to read the named Session.',
}

function remoteEndpoints(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const endpoints: string[] = []
  for (const statement of source.statements) {
    if (!ts.isClassDeclaration(statement)) continue
    const methods = statement.members.filter(member => ts.isMethodDeclaration(member)
      && ts.getDecorators(member)?.some(decorator => /^@Remote\b/.test(decorator.getText(source))))
    if (methods.length === 0) continue
    const namespace = /super\(ctx, '([^']+)'/.exec(statement.getText(source))?.[1]
    if (namespace === undefined) throw new Error(`No Remote namespace found in ${file}`)
    endpoints.push(...methods.map(method => `${namespace}/${method.name?.getText(source)}`))
  }
  return endpoints
}

const OWNER_ONLY_NAMESPACES: ReadonlySet<string> = new Set(Object.values(OWNER_ONLY).flat())

/** Endpoints that are on no allowlist, excluded for no reason, and outside every owner-only namespace. */
function unclassified(remotes: ReadonlyArray<{ namespace: string; endpoint: string }>): string[] {
  const listed = new Set<string>(spacePeerUnaryEndpoints)
  return remotes
    .filter(({ namespace, endpoint }) => !OWNER_ONLY_NAMESPACES.has(namespace)
      && !listed.has(endpoint) && !Object.hasOwn(EXCLUDED, endpoint))
    .map(({ endpoint }) => endpoint)
}

function allRemotes(): Array<{ namespace: string; endpoint: string }> {
  return globSync('*/*/src/**/*.ts', { cwd: PACKAGES, exclude: path => path.includes('node_modules') })
    .map(path => `${PACKAGES}${path}`)
    .filter(file => readFileSync(file, 'utf8').includes('@Remote'))
    .flatMap(file => remoteEndpoints(file).map(endpoint => ({ namespace: endpoint.slice(0, endpoint.indexOf('/')), endpoint })))
}

describe('Space page Remote allowlist', () => {
  const declared = globSync('*/src/**/*.ts', { cwd: EXPERIMENTAL })
    .map(path => `${EXPERIMENTAL}${path}`)
    .filter(file => readFileSync(file, 'utf8').includes('verifiedSpaceMember'))
    .flatMap(remoteEndpoints)

  it('lists or excludes every method of a controller that resolves a Space member', () => {
    const listed = new Set<string>(spacePeerUnaryEndpoints)
    expect(declared.filter(endpoint => !listed.has(endpoint) && !Object.hasOwn(EXCLUDED, endpoint))).toEqual([])
  })

  it('names only declared methods, each at most once', () => {
    const known = new Set(declared)
    expect([...spacePeerUnaryEndpoints, ...Object.keys(EXCLUDED)].filter(endpoint => !known.has(endpoint))).toEqual([])
    expect(new Set(spacePeerUnaryEndpoints).size).toBe(spacePeerUnaryEndpoints.length)
    expect(spacePeerUnaryEndpoints.filter(endpoint => Object.hasOwn(EXCLUDED, endpoint))).toEqual([])
  })

  it('classifies every Remote namespace as owner-only or per method', () => {
    const remotes = allRemotes()
    expect(unclassified(remotes)).toEqual([])
    const declaredNamespaces = new Set(remotes.map(({ namespace }) => namespace))
    expect([...OWNER_ONLY_NAMESPACES].filter(namespace => !declaredNamespaces.has(namespace))).toEqual([])
    const listed = new Set<string>(spacePeerUnaryEndpoints)
    expect(remotes.filter(({ namespace, endpoint }) => OWNER_ONLY_NAMESPACES.has(namespace)
      && (listed.has(endpoint) || Object.hasOwn(EXCLUDED, endpoint))).map(({ endpoint }) => endpoint)).toEqual([])
  })

  it('reports a Remote that is neither listed, excluded nor in an owner-only namespace', () => {
    expect(unclassified([
      { namespace: 'newPage', endpoint: 'newPage/read' },
      { namespace: 'home', endpoint: 'home/getToday' },
      { namespace: 'accountController', endpoint: 'accountController/anything' },
      { namespace: 'chatPage', endpoint: 'chatPage/deleteGroup' },
    ])).toEqual(['newPage/read'])
  })
})
