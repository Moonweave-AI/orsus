import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseServerConfig } from '../images/docparse/docparse-mcp-server.mjs'
import { Config, IMAGE_NAMES, ImageCatalogService, loadCatalog } from '../src/index.ts'
import { IMAGES_DIR, shippedPins, shippedRecipes } from './support.ts'

const LAYERS = [
  { name: 'env-docparse-grobid', engine: 'grobid', version: '0.9.1', parent: 'env-gui', python: false },
  { name: 'env-docparse-docling', engine: 'docling', version: '2.156.0', parent: 'env-gui', python: true },
  { name: 'env-docparse-mineru', engine: 'mineru', version: '2.7.6', parent: 'env-gui', python: true },
  { name: 'env-docparse-olmocr', engine: 'olmocr', version: '0.4.27', parent: 'env-gpu', python: true },
] as const

const read = (path: string): string => readFileSync(`${IMAGES_DIR}${path}`, 'utf8')

describe.each(LAYERS)('$name', (layer) => {
  const { recipe, dockerfile } = shippedRecipes()[layer.name]
  const serverConfig = parseServerConfig(JSON.parse(read(`${layer.name}/docparse.json`)))

  it('is part of the image catalog tuple and builds on the expected parent', () => {
    expect(IMAGE_NAMES).toContain(layer.name)
    expect(recipe.inputs[0]).toEqual({ arg: 'PARENT_IMAGE', source: { kind: 'catalog', name: layer.parent } })
    expect(recipe.platforms).toEqual(layer.name === 'env-docparse-olmocr' ? ['linux/amd64'] : ['linux/amd64', 'linux/arm64'])
    expect(recipe.lazyServices).toEqual(shippedRecipes()[layer.parent].recipe.lazyServices)
  })

  it('lists every file the Dockerfile copies from the docparse context as a context file that exists', () => {
    for (const file of recipe.contextFiles) expect(existsSync(`${IMAGES_DIR}${layer.name}/${file}`), file).toBe(true)
    const copied = [...dockerfile.matchAll(/COPY --from=docparse\s+(?:--chmod=\d+\s+)?([^/\n]+?)\s+\/opt\//g)]
      .flatMap(match => match[1]!.split(/\s+/))
    expect(copied.length).toBeGreaterThan(0)
    for (const file of copied) expect(recipe.contextFiles).toContain(`../docparse/${file}`)
    for (const [, file] of dockerfile.matchAll(/\/docparse\/([\w.-]+\.requirements\.lock)/g)) expect(recipe.contextFiles).toContain(`../docparse/${file}`)
    expect(recipe.contextFiles).toContain('docparse.json')
  })

  it('configures one pinned engine whose command files ship in the layer', () => {
    expect(serverConfig.defaultEngine).toBe(layer.engine)
    expect(Object.keys(serverConfig.engines)).toEqual([layer.engine])
    expect(serverConfig.engines[layer.engine]!.version).toBe(layer.version)
    expect(serverConfig.workspace).toBe('/workspace')
    expect(serverConfig.outputRoot.startsWith('/workspace/')).toBe(true)
    const script = serverConfig.engines[layer.engine]!.argv.find(argument => /\/docparse\/[\w-]+\.(mjs|py)$/.test(argument))!
    expect(recipe.contextFiles).toContain(`../docparse/${script.split('/').pop()!}`)
    expect(dockerfile).toContain(script.split('/').pop()!)
  })

  it('smoke-tests the server and the engine at build time', () => {
    const names = recipe.tools.map(tool => tool.name)
    expect(names).toContain('docparse-server-discover')
    expect(names.length).toBeGreaterThanOrEqual(3)
  })

  it('fetches nothing when a container runs', () => {
    expect(dockerfile).not.toMatch(/\b(?:apt-get|npm install)\b/)
    if (layer.python) {
      expect(dockerfile).toMatch(/HF_HUB_OFFLINE=1/)
      expect(dockerfile).toMatch(/TRANSFORMERS_OFFLINE=1/)
      expect(recipe.tools.some(tool => tool.argv.join(' ').includes('HF_HUB_OFFLINE'))).toBe(true)
    }
  })
})

describe('python layers', () => {
  it.each(LAYERS.filter(layer => layer.python))('pins $engine in a hash-only lock', ({ engine, version }) => {
    const input = read(`docparse/${engine}.requirements.in`).trim()
    expect(input).toMatch(new RegExp(`^${engine}(?:\\[\\w+\\])?==${version.replaceAll('.', '\\.')}$`))
    const lock = read(`docparse/${engine}.requirements.lock`)
    expect(lock).toMatch(new RegExp(`^${engine}==${version.replaceAll('.', '\\.')} \\\\$`, 'm'))
    const requirements = lock.split('\n').filter(line => /^[A-Za-z0-9][\w.-]*(?:\[[\w,-]+\])?==/.test(line))
    expect(requirements.length).toBeGreaterThan(50)
    for (const line of requirements) expect(line, line).toMatch(/ \\$/)
    const hashes = lock.split('\n').filter(line => line.startsWith('    --hash='))
    for (const hash of hashes) expect(hash).toMatch(/^ {4}--hash=sha256:[0-9a-f]{64}( \\)?$/)
    // The default index has no +cpu builds, so the image must name the index that the lock was resolved with.
    expect(read(`env-docparse-${engine}/Dockerfile`).includes('--torch-backend cpu')).toBe(lock.includes('+cpu ;'))
  })

  it.each(['mineru', 'olmocr'] as const)('downloads the %s model at a fixed Hugging Face revision', (engine) => {
    expect(shippedRecipes()[`env-docparse-${engine}`].dockerfile).toMatch(/revision='[0-9a-f]{40}'/)
  })
})

describe('env-docparse-grobid', () => {
  it('uses the base GUI services without the managed desktop overlay for both GROBID references', () => {
    const catalogPath = `${IMAGES_DIR}images.json`
    const catalog = new ImageCatalogService(loadCatalog(catalogPath), Config({ catalogPath }))
    const image = catalog.resolve('env-docparse-grobid')
    const gui = catalog.resolve('env-gui')
    const services = gui.entry.lazyServices
    expect(services.map(service => service.name)).toEqual(['display', 'dbus', 'desktop', 'vnc', 'novnc', 'browser'])
    expect(catalog.lazyServicesOf(image.ref)).toEqual(services)
    expect(catalog.lazyServicesOf(image.platformRef)).toEqual(services)
  })

  it('builds from the digest-pinned upstream image and ships the glibc compatibility libraries', () => {
    const { recipe, dockerfile } = shippedRecipes()['env-docparse-grobid']
    expect(recipe.inputs[1]).toEqual({ arg: 'GROBID_IMAGE', source: { kind: 'pin', key: 'grobid-crf' } })
    expect(shippedPins()['grobid-crf']?.image).toBe('docker.io/grobid/grobid:0.9.1-crf')
    expect(shippedPins()['grobid-crf']?.digest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(dockerfile).toContain('/opt/grobid/compat/ld.so')
    expect(read('docparse/pdfalto-wrapper.sh')).toContain('/opt/grobid/compat/ld.so --library-path /opt/grobid/compat/lib')
    expect(dockerfile).toContain('ln -s /tmp/grobid /opt/grobid/grobid-home/tmp')
  })
})
