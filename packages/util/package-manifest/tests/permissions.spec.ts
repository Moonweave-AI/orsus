import { describe, expect, it } from 'vitest'
import { diffPermissions, parsePermissions, parsePermissionsSignature, permissionsSigningPayload } from '../src/index.ts'

const base = { effect: 'read', domains: ['b.example', 'a.example'], dataDestinations: ['model-provider'], secrets: false }

describe('parsePermissions', () => {
  it('sorts lists and keeps the declared fields', () => {
    expect(parsePermissions(base)).toEqual({ ...base, domains: ['a.example', 'b.example'] })
    expect(parsePermissions({ ...base, domains: ['*.example.com'] }).domains).toEqual(['*.example.com'])
  })

  it.each([
    [null, 'object'], [[], 'object'], [{ ...base, effect: 'x' }, 'effect'], [{ ...base, secrets: 1 }, 'secrets'],
    [{ ...base, domains: 'a' }, 'domains must be an array'], [{ ...base, domains: ['A B'] }, 'domains holds'],
    [{ ...base, domains: [1] }, 'domains holds'], [{ ...base, domains: ['a.example', 'a.example'] }, 'repeat'],
    [{ ...base, dataDestinations: ['-x'] }, 'dataDestinations holds'],
  ])('rejects %j', (value, text) => {
    expect(() => parsePermissions(value)).toThrow(text)
  })
})

describe('parsePermissionsSignature', () => {
  it('accepts an ed25519 base64 signature', () => {
    expect(parsePermissionsSignature({ publisher: 'p', algorithm: 'ed25519', value: 'QUJD', extra: 1 }))
      .toEqual({ publisher: 'p', algorithm: 'ed25519', value: 'QUJD' })
  })

  it.each([
    [null], [[]], [{ publisher: '', algorithm: 'ed25519', value: 'QQ==' }],
    [{ publisher: 'p', algorithm: 'rsa', value: 'QQ==' }], [{ publisher: 'p', algorithm: 'ed25519', value: '!' }],
    [{ publisher: 'p', algorithm: 'ed25519', value: 1 }],
  ])('rejects %j', (value) => {
    expect(() => parsePermissionsSignature(value)).toThrow(TypeError)
  })
})

describe('permissionsSigningPayload', () => {
  it('is canonical for equal permissions however the object was built', () => {
    const left = parsePermissions(base)
    const right = parsePermissions({ secrets: false, dataDestinations: ['model-provider'], domains: ['a.example', 'b.example'], effect: 'read' })
    expect(permissionsSigningPayload('p', '1.0.0', left)).toBe(permissionsSigningPayload('p', '1.0.0', right))
    expect(permissionsSigningPayload('p', '1.0.0', left)).toBe(
      '{"name":"p","version":"1.0.0","permissions":{"effect":"read","domains":["a.example","b.example"],"dataDestinations":["model-provider"],"secrets":false}}')
  })
})

describe('diffPermissions', () => {
  const read = parsePermissions(base)

  it('reports no change for equal permissions and for two missing declarations', () => {
    expect(diffPermissions(read, read)).toMatchObject({ unchanged: true, widened: false })
    expect(diffPermissions(undefined, undefined)).toMatchObject({ unchanged: true, widened: false })
  })

  it('reports every widening', () => {
    const wider = parsePermissions({ effect: 'write', domains: ['a.example', 'c.example'], dataDestinations: ['x.example'], secrets: true })
    expect(diffPermissions(read, wider)).toEqual({
      effectRaised: true, effectLowered: false, domainsAdded: ['c.example'], domainsRemoved: ['b.example'],
      dataDestinationsAdded: ['x.example'], dataDestinationsRemoved: ['model-provider'],
      secretsAdded: true, secretsRemoved: false, widened: true, unchanged: false,
    })
  })

  it('reports narrowing without widening, including a dropped declaration', () => {
    const wide = parsePermissions({ effect: 'write', domains: ['a.example'], dataDestinations: [], secrets: true })
    const narrow = parsePermissions({ effect: 'read', domains: ['a.example'], dataDestinations: [], secrets: false })
    expect(diffPermissions(wide, narrow)).toMatchObject({ effectLowered: true, secretsRemoved: true, widened: false, unchanged: false })
    expect(diffPermissions(wide, undefined)).toMatchObject({ widened: false, unchanged: false, domainsRemoved: ['a.example'] })
  })

  it('treats a first declaration as widening only where it asks for something', () => {
    expect(diffPermissions(undefined, read)).toMatchObject({ widened: true, domainsAdded: ['a.example', 'b.example'] })
  })
})
