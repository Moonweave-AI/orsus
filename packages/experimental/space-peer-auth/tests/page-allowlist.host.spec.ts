/** Every Remote method of a Space page controller is either proof-capable or excluded for a stated reason. */
import { globSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { spaceLocalOwnerEndpoint, spacePeerUnaryEndpoints } from '../src/protocol.ts'

const EXPERIMENTAL = fileURLToPath(new URL('../../', import.meta.url))

const EXCLUDED: Readonly<Record<string, string>> = {
  [spaceLocalOwnerEndpoint]: 'Reports the automatic binding of the transport Peer. A member proof would replace that Peer.',
  'inbox/watchApprovals': 'A stream. The proof allowlist covers unary routes only.',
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
})
