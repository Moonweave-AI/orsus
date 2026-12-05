import { describe, expect, it } from 'vitest'
import { KNOWN_CONFIG_KEYS, PackScienceError, resolveScienceConfig, SCIENCE_CONNECTORS } from '../src/index.ts'

describe('pack-science configuration', () => {
  it('resolves defaults with polite User-Agent, base URLs, rate limits, and /cache root', () => {
    const spec = resolveScienceConfig()
    expect(spec.contact).toBe('science-pack@cantilune.invalid')
    expect(spec.userAgent).toContain('mailto:science-pack@cantilune.invalid')
    expect(spec.enabledConnectors).toEqual(SCIENCE_CONNECTORS)
    expect(spec.minIntervalMs['ncbi-entrez']).toBe(340)
    expect(spec.cacheRoot).toBe('/cache')
    expect(spec.docparseServers).toEqual({
      mineru: 'cantilune/env-docparse-mineru',
      docling: 'cantilune/env-docparse-docling',
      grobid: 'cantilune/env-docparse-grobid',
    })
    expect(spec.baseUrls.ncbiEntrez).not.toMatch(/\/$/)
  })

  it('normalizes trailing slashes and preserves custom intervals and contact', () => {
    const spec = resolveScienceConfig({
      contact: 'researcher@example.org',
      userAgent: 'my-science-agent/1.0',
      enabledConnectors: ['uniprot', 'rcsb-pdb'],
      baseUrls: { uniprot: 'https://mirror.example.org/uniprot///' },
      minIntervalMs: { uniprot: 25 },
      cacheRoot: '/mnt/shared-cache/',
      defaultLimit: 5,
      maxLimit: 20,
    })
    expect(spec.userAgent).toBe('my-science-agent/1.0 (mailto:researcher@example.org)')
    expect(spec.baseUrls.uniprot).toBe('https://mirror.example.org/uniprot')
    expect(spec.enabledConnectors).toEqual(['uniprot', 'rcsb-pdb'])
    expect(spec.minIntervalMs.uniprot).toBe(25)
    expect(spec.cacheRoot).toBe('/mnt/shared-cache')
  })

  it('keeps KNOWN_CONFIG_KEYS aligned with schema keys and rejects unknown keys', () => {
    expect(KNOWN_CONFIG_KEYS).toContain('docparseServers')
    expect(KNOWN_CONFIG_KEYS).toContain('cacheRoot')
    expect(() => resolveScienceConfig({ unexpectedFlag: true } as never)).toThrowError(PackScienceError)
    expect(() => resolveScienceConfig({ baseUrls: { bogus: 'https://example.org' } as never })).toThrowError(PackScienceError)
    expect(() => resolveScienceConfig({ docparseServers: { bogus: 'img' } as never })).toThrowError(PackScienceError)
  })

  it('fails loudly on invalid emails, URLs, bounds, connectors, and unsafe cache paths', () => {
    const badConfigs = [
      { contact: 'not-an-email' },
      { userAgent: 'bad\nheader' },
      { ncbiTool: 'bad tool with spaces' },
      { defaultLimit: 100, maxLimit: 10 },
      { baseBackoffMs: 5000, maxBackoffMs: 1000 },
      { enabledConnectors: ['unknown-db'] },
      { minIntervalMs: { 'unknown-db': 10 } },
      { baseUrls: { uniprot: 'ftp://rest.uniprot.org' } },
      { baseUrls: { galaxy: 'https://user:pass@usegalaxy.org' } },
      { cacheRoot: 'relative/cache' },
      { cacheRoot: '/cache/../etc' },
      { galaxyApiKey: 'secret\r\ninjected' },
    ]
    for (const bad of badConfigs) {
      expect(() => resolveScienceConfig(bad)).toThrowError(PackScienceError)
    }
  })
})
