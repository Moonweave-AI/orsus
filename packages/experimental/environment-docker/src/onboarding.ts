/**
 * Per-OS container runtime onboarding guidance and agent computer size preset metadata
 * surfaced to Settings › Agents' computers and the dock `+` control.
 * @module @moonweaveai/orsus-experimental-environment-docker/onboarding
 */

import { CONTAINER_SIZE_PRESET_IDS } from './config.ts'
import type {
  ContainerRuntimeInstallOption,
  ContainerRuntimeOnboarding,
  ContainerSizePresetId,
  ContainerSizePresetMetadata,
  DetectedContainerRuntime,
  DockerSpec,
  OnboardingPlatform,
  ProbedRuntimeCandidate,
} from './types.ts'

const MIB = 1024 * 1024

/* v8 ignore next 3 -- closed-union exhaustiveness helper; every OnboardingPlatform member is handled. */
function assertNever(value: never): never {
  throw new Error(`Unexpected onboarding platform: ${String(value)}`)
}

/**
 * Normalize a Node platform identifier to a supported onboarding OS family.
 * @param platform - Host OS platform string.
 * @returns `'darwin'`, `'win32'`, `'linux'`, or `'other'`.
 */
export function normalizeOnboardingPlatform(platform: NodeJS.Platform): OnboardingPlatform {
  if (platform === 'darwin' || platform === 'win32' || platform === 'linux') return platform
  return 'other'
}

const PRESET_LABEL_KEYS: Readonly<Record<ContainerSizePresetId, string>> = {
  small: 'containerRuntime.size.small.label',
  medium: 'containerRuntime.size.medium.label',
  large: 'containerRuntime.size.large.label',
}

const PRESET_DESCRIPTION_KEYS: Readonly<Record<ContainerSizePresetId, string>> = {
  small: 'containerRuntime.size.small.description',
  medium: 'containerRuntime.size.medium.description',
  large: 'containerRuntime.size.large.description',
}

/**
 * Build UI-ready size preset metadata (`small`, `medium`, `large`) from validated configuration
 * and, when available, compare each preset against the detected container runtime's host capacity.
 * @param spec - validated `sizePresets` and `defaultSizePreset` settings.
 * @param runtime - optional detected runtime capacity (`cpus` and `memoryBytes`).
 * @returns ordered preset metadata list with localization keys and capacity fit.
 */
export function buildSizePresetsMetadata(
  spec: Pick<DockerSpec, 'sizePresets' | 'defaultSizePreset'>,
  runtime?: Pick<DetectedContainerRuntime, 'cpus' | 'memoryBytes'>,
): readonly ContainerSizePresetMetadata[] {
  return Object.freeze(CONTAINER_SIZE_PRESET_IDS.map((id) => {
    const preset = spec.sizePresets[id]
    const memoryBytes = preset.memoryMiB * MIB
    const fitsDetectedRuntime = runtime === undefined || (runtime.cpus === undefined && runtime.memoryBytes === undefined)
      ? undefined
      : (runtime.cpus === undefined || preset.cpus <= runtime.cpus)
        && (runtime.memoryBytes === undefined || memoryBytes <= runtime.memoryBytes)
    return Object.freeze({
      id,
      labelKey: PRESET_LABEL_KEYS[id],
      descriptionKey: PRESET_DESCRIPTION_KEYS[id],
      isDefault: id === spec.defaultSizePreset,
      cpus: preset.cpus,
      memoryMiB: preset.memoryMiB,
      memoryBytes,
      diskGiB: preset.diskGiB,
      ...(fitsDetectedRuntime === undefined ? {} : { fitsDetectedRuntime }),
    })
  }))
}

function optionsForPlatform(platform: OnboardingPlatform): readonly ContainerRuntimeInstallOption[] {
  switch (platform) {
    case 'darwin':
      return Object.freeze([
        Object.freeze({
          id: 'darwin-docker-desktop',
          kind: 'docker-desktop',
          displayName: 'Docker Desktop',
          recommended: true,
          summaryKey: 'containerRuntime.onboarding.darwin.dockerDesktop.summary',
          installUrl: 'https://docs.docker.com/desktop/setup/install/mac-install/',
          installCommands: Object.freeze(['brew install --cask docker']),
          startCommands: Object.freeze(['open -a Docker']),
          stepKeys: Object.freeze([
            'containerRuntime.onboarding.darwin.dockerDesktop.step.install',
            'containerRuntime.onboarding.darwin.dockerDesktop.step.start',
            'containerRuntime.onboarding.step.recheck',
          ]),
        }),
        Object.freeze({
          id: 'darwin-colima',
          kind: 'colima',
          displayName: 'Colima',
          recommended: false,
          summaryKey: 'containerRuntime.onboarding.darwin.colima.summary',
          installUrl: 'https://github.com/abiosoft/colima#installation',
          installCommands: Object.freeze(['brew install colima docker']),
          startCommands: Object.freeze(['colima start --cpu 4 --memory 8']),
          stepKeys: Object.freeze([
            'containerRuntime.onboarding.darwin.colima.step.install',
            'containerRuntime.onboarding.darwin.colima.step.start',
            'containerRuntime.onboarding.step.recheck',
          ]),
        }),
      ])
    case 'win32':
      return Object.freeze([
        Object.freeze({
          id: 'win32-docker-desktop-wsl2',
          kind: 'docker-desktop-wsl2',
          displayName: 'Docker Desktop (WSL2)',
          recommended: true,
          summaryKey: 'containerRuntime.onboarding.win32.dockerDesktopWsl2.summary',
          installUrl: 'https://docs.docker.com/desktop/setup/install/windows-install/',
          installCommands: Object.freeze([
            'wsl --install',
            'winget install -e --id Docker.DockerDesktop',
          ]),
          startCommands: Object.freeze(['Start-Process "Docker Desktop"']),
          stepKeys: Object.freeze([
            'containerRuntime.onboarding.win32.dockerDesktopWsl2.step.wsl2',
            'containerRuntime.onboarding.win32.dockerDesktopWsl2.step.install',
            'containerRuntime.onboarding.win32.dockerDesktopWsl2.step.start',
            'containerRuntime.onboarding.step.recheck',
          ]),
        }),
      ])
    case 'linux':
      return Object.freeze([
        Object.freeze({
          id: 'linux-docker-engine',
          kind: 'docker-engine',
          displayName: 'Docker Engine',
          recommended: true,
          summaryKey: 'containerRuntime.onboarding.linux.dockerEngine.summary',
          installUrl: 'https://docs.docker.com/engine/install/',
          installCommands: Object.freeze(['sudo systemctl enable --now docker']),
          startCommands: Object.freeze(['sudo systemctl start docker']),
          stepKeys: Object.freeze([
            'containerRuntime.onboarding.linux.dockerEngine.step.install',
            'containerRuntime.onboarding.linux.dockerEngine.step.permissions',
            'containerRuntime.onboarding.step.recheck',
          ]),
        }),
        Object.freeze({
          id: 'linux-podman-rootless',
          kind: 'podman-rootless',
          displayName: 'Podman (rootless)',
          recommended: false,
          summaryKey: 'containerRuntime.onboarding.linux.podmanRootless.summary',
          installUrl: 'https://podman.io/docs/installation',
          installCommands: Object.freeze(['systemctl --user enable --now podman.socket']),
          startCommands: Object.freeze(['systemctl --user start podman.socket']),
          stepKeys: Object.freeze([
            'containerRuntime.onboarding.linux.podmanRootless.step.install',
            'containerRuntime.onboarding.linux.podmanRootless.step.socket',
            'containerRuntime.onboarding.step.recheck',
          ]),
        }),
      ])
    case 'other':
      return Object.freeze([
        Object.freeze({
          id: 'other-custom-engine',
          kind: 'custom',
          displayName: 'Docker-compatible Engine',
          recommended: true,
          summaryKey: 'containerRuntime.onboarding.other.custom.summary',
          installUrl: 'https://docs.docker.com/engine/install/',
          installCommands: Object.freeze([]),
          startCommands: Object.freeze([]),
          stepKeys: Object.freeze([
            'containerRuntime.onboarding.other.custom.step.configureSocket',
            'containerRuntime.onboarding.step.recheck',
          ]),
        }),
      ])
    /* v8 ignore next 2 -- OnboardingPlatform is closed and every member is handled above. */
    default:
      return assertNever(platform)
  }
}

function buildRemediationKeys(checked: readonly ProbedRuntimeCandidate[] | undefined): readonly string[] {
  const keys: string[] = []
  const hasIncompatible = checked?.some(candidate => candidate.status === 'incompatible') ?? false
  const hasStoppedOrTimedOut = checked?.some(
    candidate => candidate.status === 'unreachable' || candidate.status === 'timeout',
  ) ?? false
  if (hasIncompatible) keys.push('containerRuntime.remediation.checkCompatibility')
  if (hasStoppedOrTimedOut) keys.push('containerRuntime.remediation.startExistingRuntime')
  keys.push('containerRuntime.remediation.installRuntime')
  keys.push('containerRuntime.remediation.configureCustomSocket')
  return Object.freeze(keys)
}

/**
 * Build structured per-OS onboarding guidance and configured size presets for Settings and the dock.
 * All user-facing copy is referenced by localization keys so client UI remains locale-owned.
 * @param platform - Host OS platform (`darwin`, `win32`, `linux`, or other).
 * @param spec - validated size preset settings from {@link DockerSpec}.
 * @param checked - optional candidate probe trace used to tailor remediation keys.
 * @returns structured {@link ContainerRuntimeOnboarding}.
 */
export function buildContainerRuntimeOnboarding(
  platform: NodeJS.Platform,
  spec: Pick<DockerSpec, 'sizePresets' | 'defaultSizePreset'>,
  checked?: readonly ProbedRuntimeCandidate[],
): ContainerRuntimeOnboarding {
  const normalized = normalizeOnboardingPlatform(platform)
  return Object.freeze({
    platform: normalized,
    disabledReasonKey: 'containerRuntime.unavailable.dockDisabledReason',
    titleKey: `containerRuntime.onboarding.${normalized}.title`,
    summaryKey: `containerRuntime.onboarding.${normalized}.summary`,
    retryActionKey: 'containerRuntime.onboarding.action.recheck',
    remediationKeys: buildRemediationKeys(checked),
    options: optionsForPlatform(normalized),
    sizePresets: buildSizePresetsMetadata(spec),
    defaultSizePreset: spec.defaultSizePreset,
  })
}
