export interface PackagedTargetLayout {
  readonly targetDir: string
  readonly platform: string
  readonly arch: string
  readonly appPath: string
  readonly resourcesPath: string
  readonly asarPath: string
}

export function resolvePackagedTargetLayout(opts: {
  readonly targetDir?: string | undefined
  readonly appPath?: string | undefined
  readonly unsigned?: boolean | undefined
  readonly skipNotarization?: boolean | undefined
  readonly appRoot?: string | undefined
}): PackagedTargetLayout

export function verifyMacOSNativeHelper(options: {
  readonly helperPath: string
  readonly protocolSchema: unknown
  readonly verifyCodeSign?: ((helperPath: string) => void) | undefined
  readonly invokeHelper?: ((helperPath: string) => Promise<unknown>) | undefined
}): Promise<{
  readonly helperPath: string
  readonly signed: true
  readonly protocolVerified: true
  readonly permissions: Record<string, unknown>
}>

export function invokeNativeHelperHandshake(helperPath: string): Promise<Record<string, unknown>>

export function verifyScreenWindowAssets(archiveReader: {
  readonly readEntry: (entryPath: string) => Promise<Buffer | undefined>
}): Promise<{ readonly verifiedAssets: number; readonly hiddenStartupWired: true }>

export function verifyGlobalShortcutContract(options: {
  readonly mainSource: string
  readonly shortcutProbe?: (() => {
    readonly accelerator: string
    readonly registered: boolean
    readonly conflictReason?: string | undefined
  }) | undefined
}): {
  readonly accelerator: string
  readonly registered: boolean
  readonly conflictReported: boolean
}

export function verifyStructuredPermissionReport(options: {
  readonly platform: string
  readonly nativeFlags?: {
    readonly screenRecording: boolean
    readonly accessibility: boolean
    readonly listenEvent: boolean
  } | undefined
}): {
  readonly platform: string
  readonly permissions: Array<{ readonly kind: string; readonly status: string }>
}

export function verifySpeechManifest(rawManifest: unknown): {
  readonly version: 1
  readonly transducerId: string
  readonly assetCount: number
}

export function isPlaceholderDigest(hexDigest: string): boolean

export function verifyNoSecretsOrPlaceholderDigests(options: {
  readonly imagesManifest?: unknown
  readonly textEntries: ReadonlyArray<{ readonly path: string; readonly text: string }>
}): { readonly digestsChecked: number; readonly filesScanned: number }

export function readArchiveEntry(
  archive: { readonly readFile: (path: string) => Promise<Buffer> },
  entryPath: string,
): Promise<Buffer | undefined>

export function runCuaReleaseSmoke(cliOptions: {
  readonly targetDir?: string | undefined
  readonly appPath?: string | undefined
  readonly unsigned?: boolean | undefined
  readonly skipNotarization?: boolean | undefined
}): Promise<Record<string, unknown>>
