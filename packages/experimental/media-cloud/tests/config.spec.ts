import { describe, expect, it } from 'vitest'
import type { MediaModel } from '@moonweaveai/cantilune-experimental-media'
import {
  isLoopbackHost, selectModels, validateBaseUrl, validateCredentialRef, validateModelChoices, type CatalogModel,
} from '../src/config.ts'

const model = (id: string, micros: number): CatalogModel => ({
  id, operations: ['generateImage', 'editImage'], sizes: ['64x64'], formats: ['image/png'], voices: [], factors: [], maxReferences: 0,
  prices: { generateImage: { unit: 'image', micros }, editImage: { unit: 'image', micros } }, moderation: 'none',
})
const catalog = [model('a', 10), model('b', 20)]

describe('validateBaseUrl', () => {
  it.each(['https://api.example.test/v1', 'http://localhost:8080', 'http://127.0.0.1:9000/v1', 'http://[::1]:9000'])('accepts %s', (url) => {
    expect(() => { validateBaseUrl('x', url) }).not.toThrow()
  })

  it.each([
    ['not a url', 'is not a URL'],
    ['http://api.example.test', 'must use https'],
    ['ftp://api.example.test', 'must use https'],
    ['https://user:pw@api.example.test', 'must not carry credentials'],
    ['https://api.example.test/v1?key=abc', 'must not carry credentials'],
    ['https://api.example.test/v1#frag', 'must not carry credentials'],
  ])('refuses %s', (url, message) => {
    expect(() => { validateBaseUrl('x', url) }).toThrow(message)
  })

  it('knows loopback hosts', () => {
    expect(isLoopbackHost('localhost')).toBe(true)
    expect(isLoopbackHost('example.test')).toBe(false)
  })
})

describe('validateCredentialRef', () => {
  it('accepts an identifier and refuses a key-like value', () => {
    expect(() => { validateCredentialRef('x', 'OPENAI_API_KEY') }).not.toThrow()
    expect(() => { validateCredentialRef('x', 'sk-abc123') }).toThrow('`apiKeyRef` must name a credential')
    expect(() => { validateCredentialRef('x', '') }).toThrow('`apiKeyRef` must name a credential')
  })
})

describe('validateModelChoices', () => {
  it('accepts known models and prices of enabled models', () => {
    expect(() => { validateModelChoices('x', ['a'], { a: 5 }, catalog) }).not.toThrow()
  })

  it.each([
    [[], {}, '`models` is empty'],
    [['c'], {}, 'unknown model "c"'],
    [['a'], { b: 5 }, 'names "b", which is not in `models`'],
    [['a'], { a: -1 }, 'must be a non-negative whole number'],
    [['a'], { a: 1.5 }, 'must be a non-negative whole number'],
  ])('refuses models %j with prices %j', (models, prices, message) => {
    expect(() => { validateModelChoices('x', models, prices, catalog) }).toThrow(message)
  })
})

describe('selectModels', () => {
  it('keeps catalog order and applies a price override to every operation of that model', () => {
    const selected: readonly MediaModel[] = selectModels(catalog, ['b', 'a'], { b: 99 })
    expect(selected.map(entry => entry.id)).toEqual(['a', 'b'])
    expect(selected[0]).toBe(catalog[0])
    expect(selected[1]?.prices).toEqual({ generateImage: { unit: 'image', micros: 99 }, editImage: { unit: 'image', micros: 99 } })
  })
})
