import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  isPlaceholderDigest,
  readArchiveEntry,
  verifyGlobalShortcutContract,
  verifyMacOSNativeHelper,
  verifyNoSecretsOrPlaceholderDigests,
  verifyScreenWindowAssets,
  verifySpeechManifest,
  verifyStructuredPermissionReport,
} from '../scripts/cua-release-smoke.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('cua-release-smoke (DP-5)', () => {
  it('verifies macOS helper presence, strict signature, and protocol handshake and rejects invalid cases', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orsus-cua-smoke-test-'))
    tempDirs.push(dir)
    const helperPath = join(dir, 'orsus-cua-native')
    writeFileSync(helperPath, '#!/bin/sh\nexit 0\n')
    chmodSync(helperPath, 0o755)

    const okResult = await verifyMacOSNativeHelper({
      helperPath,
      protocolSchema: { $schema: 'https://json-schema.org/draft/2020-12/schema' },
      verifyCodeSign: () => {},
      invokeHelper: async () => ({
        id: 'cua-smoke-1',
        result: { screenRecording: false, accessibility: false, listenEvent: false, sessionLocked: false },
      }),
    })
    expect(okResult.signed).toBe(true)
    expect(okResult.protocolVerified).toBe(true)

    // Rejects codesign failure loudly.
    await expect(verifyMacOSNativeHelper({
      helperPath,
      protocolSchema: {},
      verifyCodeSign: () => { throw new Error('code object is not signed at all') },
      invokeHelper: async () => ({ id: 'cua-smoke-1', result: {} }),
    })).rejects.toThrow(/not signed/i)

    // Rejects malformed handshake response loudly.
    await expect(verifyMacOSNativeHelper({
      helperPath,
      protocolSchema: {},
      verifyCodeSign: () => {},
      invokeHelper: async () => ({ id: 'wrong-id', result: {} }),
    })).rejects.toThrow(/reply id mismatch/i)
  })

  it('reads nested archive entries through platform-separator lookup and reports a missing entry as undefined', async () => {
    // The app-builder archive reader walks directories by splitting on the platform separator.
    const tree: Record<string, unknown> = { orsus: { node_modules: { pkg: { 'index.js': 'packaged' } } } }
    const archive = {
      readFile: async (path: string) => {
        let node: unknown = tree
        for (const segment of dirname(path).split(sep)) {
          if (segment !== '.') node = (node as Record<string, unknown>)[segment]
        }
        const file = (node as Record<string, unknown> | undefined)?.[basename(path)]
        if (typeof file !== 'string') throw new Error(`file not found: ${path}`)
        return Buffer.from(file)
      },
    }

    expect((await readArchiveEntry(archive, 'orsus/node_modules/pkg/index.js'))?.toString('utf8')).toBe('packaged')
    expect(await readArchiveEntry(archive, 'orsus/node_modules/pkg/missing.js')).toBeUndefined()
  })

  it('verifies packaged bar and overlay assets and rejects missing assets or non-hidden startup', async () => {
    const validEntries = new Map<string, Buffer>([
      ['lib/main.js', Buffer.from('const opts = { show: false }; load("orsus-app://screen-bar", "orsus-app://screen-overlay")')],
      ['lib/screen-bar/index.html', Buffer.from('<!doctype html><script src="./bar.js"></script>')],
      ['lib/screen-bar/bar.js', Buffer.from('console.log("bar")')],
      ['lib/screen-bar/bar.css', Buffer.from('.bar {}')],
      ['lib/screen-bar-preload.cjs', Buffer.from('module.exports = {}')],
      ['lib/screen-overlay-preload.cjs', Buffer.from('module.exports = {}')],
    ])
    const ok = await verifyScreenWindowAssets({
      readEntry: async (entry: string) => validEntries.get(entry),
    })
    expect(ok.verifiedAssets).toBe(6)
    expect(ok.hiddenStartupWired).toBe(true)

    // Rejects missing screen-bar HTML entry.
    const missingHtml = new Map(validEntries)
    missingHtml.delete('lib/screen-bar/index.html')
    await expect(verifyScreenWindowAssets({
      readEntry: async (entry: string) => missingHtml.get(entry),
    })).rejects.toThrow(/lib\/screen-bar\/index\.html/)

    // Rejects missing screen-bar preload.
    const missingPreload = new Map(validEntries)
    missingPreload.delete('lib/screen-bar-preload.cjs')
    await expect(verifyScreenWindowAssets({
      readEntry: async (entry: string) => missingPreload.get(entry),
    })).rejects.toThrow(/screen-bar-preload\.cjs/)

    // Rejects main.js without hidden startup.
    const visibleMain = new Map(validEntries)
    visibleMain.set('lib/main.js', Buffer.from('load("screen-bar", "screen-overlay", { show: true })'))
    await expect(verifyScreenWindowAssets({
      readEntry: async (entry: string) => visibleMain.get(entry),
    })).rejects.toThrow(/hidden-window startup/)
  })

  it('verifies global shortcut contract and rejects unreported conflict', () => {
    const mainSource = 'const DEFAULT_SHORTCUT = "Control+Alt+Space"; const conflict = true;'
    expect(verifyGlobalShortcutContract({ mainSource })).toEqual({
      accelerator: 'Control+Alt+Space',
      registered: true,
      conflictReported: false,
    })
    expect(verifyGlobalShortcutContract({
      mainSource,
      shortcutProbe: () => ({ accelerator: 'Control+Alt+Space', registered: false, conflictReason: 'taken by another app' }),
    })).toEqual({
      accelerator: 'Control+Alt+Space',
      registered: false,
      conflictReported: true,
    })
    expect(() => verifyGlobalShortcutContract({
      mainSource,
      shortcutProbe: () => ({ accelerator: 'Control+Alt+Space', registered: false }),
    })).toThrow(/conflictReason/)
  })

  it('returns structured permission report with zero grants and rejects unknown platforms', () => {
    const mac = verifyStructuredPermissionReport({
      platform: 'darwin',
      nativeFlags: { screenRecording: false, accessibility: false, listenEvent: false },
    })
    expect(mac.permissions.map((p: { kind: string }) => p.kind)).toEqual([
      'screen-recording', 'accessibility', 'input-monitoring', 'microphone',
    ])
    expect(() => verifyStructuredPermissionReport({ platform: 'freebsd' })).toThrow(/unsupported platform/)
  })

  it('validates the real speech manifest and rejects bad SHA-256 or non-HTTPS URLs', () => {
    const realManifest = JSON.parse(readFileSync(
      join(REPO_ROOT, 'packages/experimental/speech-to-text-stream/runtime/manifest.json'),
      'utf8',
    )) as Record<string, unknown>
    const ok = verifySpeechManifest(realManifest)
    expect(ok.version).toBe(1)
    expect(ok.assetCount).toBe(9)
    expect(() => verifySpeechManifest({ ...realManifest, finalRecognizer: {} })).toThrow(/finalRecognizer.model/)
    const missing = structuredClone(realManifest) as { transducer: { fp32Output?: object } }
    delete missing.transducer.fp32Output
    expect(() => verifySpeechManifest(missing)).toThrow(/fp32Output.decoder/)

    const badManifest = structuredClone(realManifest) as { vad: { sha256: string } }
    badManifest.vad.sha256 = 'not-a-valid-sha256'
    expect(() => verifySpeechManifest(badManifest)).toThrow(/sha256/)
  })

  it('validates real images.json and rejects placeholder digests and leaked API keys', () => {
    const realImages = JSON.parse(readFileSync(
      join(REPO_ROOT, 'packages/experimental/environment-images/images/images.json'),
      'utf8',
    )) as Record<string, unknown>
    const ok = verifyNoSecretsOrPlaceholderDigests({
      imagesManifest: realImages,
      textEntries: [{ path: 'package.json', text: '{"name":"orsus"}' }],
    })
    expect(ok.digestsChecked).toBeGreaterThan(0)

    expect(isPlaceholderDigest('2a1b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809')).toBe(true)
    expect(() => verifyNoSecretsOrPlaceholderDigests({
      imagesManifest: {
        images: [{ name: 'env-gui', ref: 'orsus/env-gui@sha256:2a1b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809' }],
      },
      textEntries: [],
    })).toThrow(/placeholder digest/)

    expect(() => verifyNoSecretsOrPlaceholderDigests({
      textEntries: [{ path: 'orsus/cordis.yml', text: 'apiKey: sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456' }],
    })).toThrow(/leaked credential/)
  })
})
