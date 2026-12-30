/**
 * Every Remote method is either proof-capable, excluded for a stated reason, or part of a service that is
 * explicitly owner-only. A new Remote service fails here until it is classified.
 */
import { globSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { spaceLocalOwnerEndpoint, spacePeerUnaryEndpoints } from '../src/protocol.ts'

const PACKAGES = fileURLToPath(new URL('../../../', import.meta.url))

/**
 * Services that no Space member may call, except for the methods {@link OPENED} names. A method that is not on
 * the proof allowlist is refused by the member channel with 401 and by the shared handler with 403 when the
 * request bears a proof. Another service that gains an allowlisted method leaves this list and is classified per
 * method instead.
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

const endpointsOf = (namespace: string, methods: readonly string[]): string[] =>
  methods.map(method => `${namespace}/${method}`)

/** The only methods of an owner-only service that carry a member proof; every other method stays with the owner. */
const OPENED: Readonly<Record<string, readonly string[]>> = {
  sessionController: endpointsOf('session', [
    'list', 'search', 'create', 'forWork', 'prompt', 'updateQueue', 'cancel', 'fork', 'rename', 'page', 'projections',
    'selectModel', 'contextBudget', 'setCompactionThreshold', 'allowFolder', 'openIssue', 'repair', 'restorePoints',
    'restore', 'artifacts', 'excerpt', 'sideChat', 'closeSideChat', 'attachment', 'modelCatalog',
  ]),
  spaceController: endpointsOf('space', [
    'listSpaces', 'snapshot', 'createSpace', 'renameSpace', 'inviteMember', 'removeMember',
  ]),
}

/** Methods of one namespace that are excluded for the same reason. */
const excluded = (namespace: string, reason: string, methods: readonly string[]): Record<string, string> =>
  Object.fromEntries(methods.map(method => [`${namespace}/${method}`, reason]))

const EXCLUDED: Readonly<Record<string, string>> = {
  ...excluded('integrations', 'Uses accounts and sign-ins that were connected on the owner device.', [
    'directory', 'connections', 'connect', 'check', 'update', 'disconnect', 'signInBegin', 'signInState', 'signInCancel',
    'read', 'prepare', 'run', 'selection', 'select', 'receipts', 'webhook', 'settings', 'changes',
  ]),
  ...excluded('codeReview', 'Reads and changes repositories through the accounts connected on the owner device.', [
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

interface Declared {
  /** Service name the class registers. */
  readonly service: string
  /** Wire name: the service's Remote namespace and the method. */
  readonly endpoint: string
}

function remoteEndpoints(file: string): Declared[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const declared: Declared[] = []
  for (const statement of source.statements) {
    if (!ts.isClassDeclaration(statement)) continue
    const methods = statement.members.filter(member => ts.isMethodDeclaration(member)
      && ts.getDecorators(member)?.some(decorator => /^@Remote\b/.test(decorator.getText(source))))
    if (methods.length === 0) continue
    const match = /super\(ctx, '([^']+)'(?:, \{ namespace: '([^']+)' \})?/.exec(statement.getText(source))
    const service = match?.[1]
    if (service === undefined) throw new Error(`No Remote service found in ${file}`)
    declared.push(...methods.map(method => ({ service, endpoint: `${match?.[2] ?? service}/${method.name?.getText(source)}` })))
  }
  return declared
}

const OWNER_ONLY_SERVICES: ReadonlySet<string> = new Set(Object.values(OWNER_ONLY).flat())

/** Endpoints that are on no allowlist, excluded for no reason, and outside every owner-only service. */
function unclassified(remotes: readonly Declared[]): string[] {
  const listed = new Set<string>(spacePeerUnaryEndpoints)
  return remotes
    .filter(({ service, endpoint }) => !OWNER_ONLY_SERVICES.has(service)
      && !listed.has(endpoint) && !Object.hasOwn(EXCLUDED, endpoint))
    .map(({ endpoint }) => endpoint)
}

function sources(): string[] {
  return globSync('*/*/src/**/*.ts', { cwd: PACKAGES, exclude: path => path.includes('node_modules') })
    .map(path => `${PACKAGES}${path}`)
}

function allRemotes(): Declared[] {
  return sources().filter(file => readFileSync(file, 'utf8').includes('@Remote')).flatMap(remoteEndpoints)
}

describe('Space page Remote allowlist', () => {
  const declared = sources()
    .filter(file => /verifiedSpaceMember|resolveVerifiedSpaceMemberId/.test(readFileSync(file, 'utf8')))
    .flatMap(remoteEndpoints)
    .map(({ endpoint }) => endpoint)

  it('lists or excludes every method of a controller that resolves a Space member', () => {
    const listed = new Set<string>(spacePeerUnaryEndpoints)
    expect(declared.filter(endpoint => !listed.has(endpoint) && !Object.hasOwn(EXCLUDED, endpoint))).toEqual([])
  })

  it('names only declared methods, each at most once', () => {
    const known = new Set([...declared, ...Object.values(OPENED).flat()])
    expect([...spacePeerUnaryEndpoints, ...Object.keys(EXCLUDED)].filter(endpoint => !known.has(endpoint))).toEqual([])
    expect(new Set(spacePeerUnaryEndpoints).size).toBe(spacePeerUnaryEndpoints.length)
    expect(spacePeerUnaryEndpoints.filter(endpoint => Object.hasOwn(EXCLUDED, endpoint))).toEqual([])
  })

  it('classifies every Remote service as owner-only or per method', () => {
    const remotes = allRemotes()
    expect(unclassified(remotes)).toEqual([])
    const services = new Set(remotes.map(({ service }) => service))
    expect([...OWNER_ONLY_SERVICES].filter(service => !services.has(service))).toEqual([])
    const listed = new Set<string>(spacePeerUnaryEndpoints)
    for (const service of OWNER_ONLY_SERVICES) {
      const open = remotes.filter(remote => remote.service === service
        && (listed.has(remote.endpoint) || Object.hasOwn(EXCLUDED, remote.endpoint))).map(({ endpoint }) => endpoint)
      expect(open.toSorted(), service).toEqual([...OPENED[service] ?? []].toSorted())
    }
  })

  it('reports a Remote that is neither listed, excluded nor in an owner-only service', () => {
    expect(unclassified([
      { service: 'newPage', endpoint: 'newPage/read' },
      { service: 'workspace', endpoint: 'workspace/watch' },
      { service: 'accountController', endpoint: 'account/anything' },
      { service: 'workspace', endpoint: 'workspace/query' },
    ])).toEqual(['newPage/read'])
  })
})
