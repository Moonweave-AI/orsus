/**
 * Every Remote method is either proof-capable, excluded for a stated reason, or part of a namespace that is
 * explicitly owner-only. A new Remote namespace fails here until it is classified.
 */
import { globSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { spaceLocalOwnerEndpoint, spacePeerUnaryEndpoints } from '../src/protocol.ts'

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
    'sshProfiles', 'skillFoldersController',
  ],
  'Local Sessions, terminals, workspaces and files on the owner device': [
    'sessionController', 'sessionFileReferences', 'sessionSkillCatalog', 'sessionReferenceResolver', 'terminalController',
    'directoryPickerController', 'workspaceController', 'workspaceFiles', 'fileUploads', 'officeToPdf', 'sessionFeedback',
    'messageFeedback', 'commands', 'userQuestions', 'goals', 'schedule', 'subagents', 'cotTranslation',
    'harnessFleet', 'environmentView', 'mcpApps',
  ],
  'Space administration, messaging and data collection driven by the owner session': [
    'spaceController', 'teamController', 'messageController', 'speechController', 'feedController',
  ],
}

/** Methods of one namespace that are excluded for the same reason. */
const excluded = (namespace: string, reason: string, methods: readonly string[]): Record<string, string> =>
  Object.fromEntries(methods.map(method => [`${namespace}/${method}`, reason]))

const EXCLUDED: Readonly<Record<string, string>> = {
  ...excluded('integrationsController', 'Uses accounts and sign-ins that were connected on the owner device.', [
    'directory', 'connections', 'connect', 'check', 'update', 'disconnect', 'signInBegin', 'signInState', 'signInCancel',
    'read', 'prepare', 'run', 'selection', 'select', 'receipts', 'webhook', 'settings', 'changes',
  ]),
  ...excluded('codeReviewController', 'Reads and changes repositories through the accounts connected on the owner device.', [
    'list', 'resolveLink', 'detail', 'files', 'comment', 'reply', 'resolve', 'submit', 'merge', 'setLabels', 'setReviewers',
    'askAgent', 'reviewDraft',
  ]),
  [spaceLocalOwnerEndpoint]: 'Reports the automatic binding of the transport Peer. A member proof would replace that Peer.',
  'workspace/watch': 'A stream. The proof allowlist covers unary routes only.',
  'residentProfile/followAgentStates': 'A stream. The proof allowlist covers unary routes only; it answers the member '
    + 'of the calling Peer and lists the agents of that member\'s Space.',
  'knowledgePage/setClientAcl': 'Mutates host-global OpenMemory per-client ACLs without Space scoping.',
  'knowledgePage/getEngineStatus': 'Reads host-global memory engine status and runtime configuration.',
  'knowledgePage/getLocalModelStatus': 'Reads host-global local retrieval model download and reindex status.',
  'knowledgePage/updateEngineSettings': 'Mutates host-global storage mode, PostgreSQL URL, and LLM role overrides.',
  'knowledgePage/testPostgresConnection': 'Probes arbitrary host or network PostgreSQL connection strings.',
  'knowledgePage/manageLocalModel': 'Downloads, verifies, unloads, or removes host-global local model packs.',
  'knowledgePage/runEngineDoctor': 'Runs host-global memory engine diagnostics.',
  'knowledgePage/createBackup': 'Writes a host-global memory backup snapshot to disk.',
  'knowledgePage/restoreBackup': 'Restores a host-global memory backup snapshot from disk.',
  'knowledgePage/repairEngine': 'Executes host-global memory engine remediation actions.',
}

function remoteEndpoints(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const endpoints: string[] = []
  for (const statement of source.statements) {
    if (!ts.isClassDeclaration(statement)) continue
    const methods = statement.members.filter(member => ts.isMethodDeclaration(member)
      && ts.getDecorators(member)?.some(decorator => /^@Remote\b/.test(decorator.getText(source))))
    if (methods.length === 0) continue
    const text = statement.getText(source)
    const raw = /super\(ctx, '([^']+)'/.exec(text)?.[1]
    if (raw === undefined) throw new Error(`No Remote namespace found in ${file}`)
    const namespace = raw === 'memberPreferencesController' ? 'memberPreferences' : raw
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
  const declared = globSync('*/*/src/**/*.ts', { cwd: PACKAGES, exclude: path => path.includes('node_modules') })
    .map(path => `${PACKAGES}${path}`)
    .filter(file => /verifiedSpaceMember|resolveVerifiedSpaceMemberId/.test(readFileSync(file, 'utf8')))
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
      { namespace: 'workspace', endpoint: 'workspace/watch' },
      { namespace: 'accountController', endpoint: 'accountController/anything' },
      { namespace: 'workspace', endpoint: 'workspace/query' },
    ])).toEqual(['newPage/read'])
  })
})
