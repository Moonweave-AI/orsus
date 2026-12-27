/**
 * The one interface of the engine Orsus can run itself, and its starters: Lima on macOS, WSL2 on Windows, a rootless
 * Podman on Linux. Everything after the engine answers is the same code on every system.
 * @module @moonweaveai/orsus-experimental-environment-docker/computer-engine
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { engineSocketPath, ensureManagedEngine, stopManagedEngine } from './managed-engine.ts'
import { LinuxEngine } from './linux-engine.ts'
import { WslEngine } from './wsl-engine.ts'
import type { ContainerRuntimeSetup, DockerSpec, HostFacts } from './types.ts'

/** An engine Orsus starts itself. */
export interface ComputerEngine {
  /** An engine the person already runs is used before this one. */
  readonly preferPresent: boolean
  /** Start without asking the person anything; returns the socket or pipe of the Engine API. */
  ensure(signal?: AbortSignal): Promise<string>
  /** As `ensure`, and may ask for the one permission the system needs. Call only for the person's explicit request. */
  setup(signal: AbortSignal): Promise<string>
  /** Release what `ensure` started. */
  stop(): Promise<void>
  /** The setup step in progress or failed. */
  status(): ContainerRuntimeSetup | undefined
  /** Whether `ensure` can succeed without a setup first. */
  ready(): boolean
  /** Whether a setup waits for a restart of the system and continues by itself. */
  resumes(): boolean
}

/** What a starter remembers between launches: set up, or waiting for a restart. */
export interface SetupMarker {
  read(): 'ready' | 'restart' | undefined
  write(state: 'ready' | 'restart'): void
}

/**
 * Keep the record of an unfinished engine setup in one file.
 * @param path - marker file.
 * @returns a marker kept in that file.
 */
export function fileMarker(path: string): SetupMarker {
  return {
    read: () => {
      try {
        const text = readFileSync(path, 'utf8').trim()
        return text === 'ready' || text === 'restart' ? text : undefined
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
        throw error
      }
    },
    write: (state) => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      writeFileSync(path, `${state}\n`, { mode: 0o600 })
    },
  }
}

/** Lima ships inside the macOS app and needs no permission. */
const lima: ComputerEngine = {
  preferPresent: false,
  ensure: ensureManagedEngine,
  setup: ensureManagedEngine,
  stop: stopManagedEngine,
  status: () => undefined,
  ready: () => true,
  resumes: () => false,
}

/**
 * Choose the starter of this Host.
 * @param host - facts read once at load.
 * @param spec - resolved provider settings.
 * @param bundledLima - whether the macOS app carries its engine.
 * @param hostProxy - proxy of this PC for an installation that runs inside WSL2.
 * @returns the starter, absent on a system Orsus cannot start an engine on.
 */
export function createComputerEngine(
  host: HostFacts, spec: DockerSpec, bundledLima: boolean = engineSocketPath() !== undefined,
  hostProxy?: () => Promise<string | undefined>,
): ComputerEngine | undefined {
  const marker = fileMarker(spec.computer.markerFile)
  if (host.platform === 'win32') return new WslEngine(spec.wsl, undefined, undefined, marker, hostProxy)
  if (host.platform === 'linux') return new LinuxEngine(spec.computer.linuxSocket, spec.computer.startTimeoutMs, marker)
  if (host.platform === 'darwin' && bundledLima) return lima
  return undefined
}
