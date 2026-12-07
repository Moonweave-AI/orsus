/**
 * Shared declarations for package.json fields and plugin display metadata.
 * Each reader owns JSON validation and resolved defaults.
 * @module @moonweaveai/orsus-package-manifest/types
 */

/** Package identity and metadata; local profile readers may accept a partial declaration. */
export interface DshPackageManifest {
  /** Published npm package name. */
  name: string
  /** Published npm package version. */
  version: string
  /** Package summary for discovery and display. */
  description?: string
  /** SVG, PNG, JPEG, or WebP file relative to this manifest's directory, at most 256 KiB and contained there after realpath resolution. */
  icon?: string
  /** Prevent npm publication, for example for local profile projects. */
  private?: boolean
  /** Packages installed alongside this package. */
  dependencies?: Record<string, string>
  /** Compatible versions of packages supplied by the consuming project. */
  peerDependencies?: Record<string, string>
  /** Runtime requirements; Orsus compatibility is declarative until a reader enforces it. */
  engines?: DshEnginesManifest
  /** Orsus-specific author declarations. */
  orsus?: DshManifest
  /** Legacy alias for `orsus`; readers fall back to this field when `orsus` is absent. */
  cantilune?: DshManifest
  /** Legacy alias for `orsus`; readers fall back to this field when `orsus` is absent. */
  dsh?: DshManifest
}

/** Public author fields under `package.json.dsh`; a package may declare several roles. */
export interface DshManifest {
  /** Manifest format version, independent of the npm package and Session format versions. */
  manifestVersion?: 1
  /** Bundle metadata consumed by the profile launcher. */
  bundle?: DshBundleManifest
  /** Profile metadata consumed by the profile launcher. */
  profile?: DshProfileManifest
  /** Client module loading and build metadata. */
  client?: DshClientManifest
  /** Author-declared permissions for review before installation; honored as risk information only when its signature verifies. */
  permissions?: DshPermissionsManifest
  /** Detached publisher signature over `name`, `version` and `permissions`; see `permissionsSigningPayload`. */
  permissionsSignature?: DshPermissionsSignature
}

/** What a package may do, as its author declares it; a reader compares versions with `diffPermissions`. */
export interface DshPermissionsManifest {
  /** `write` when any registered tool can change state outside the session; `read` otherwise. */
  effect: 'read' | 'write'
  /** Network host names the package contacts, lowercase; a leading `*.` matches subdomains. Sorted, without repeats. */
  domains: string[]
  /** Destinations that receive user data, such as `model-provider` or a host name. Sorted, without repeats. */
  dataDestinations: string[]
  /** Whether the package reads secrets from the credential store. */
  secrets: boolean
}

/** Publisher signature of one package version's permissions. */
export interface DshPermissionsSignature {
  /** Publisher id looked up in the reader's trusted publisher list. */
  publisher: string
  /** Signature algorithm; ed25519 is the only one defined. */
  algorithm: 'ed25519'
  /** Base64 signature over the UTF-8 bytes of `permissionsSigningPayload`. */
  value: string
}

/** Literal text or translations indexed by lowercase language id, with a required English fallback. */
export type LocalizedText = string | { readonly en: string; readonly [locale: string]: string }

/** Validated plugin display fields and diagnostics from exported locales, manifests, or icon files. */
export interface PluginLocalizedMeta {
  /** Display title; omission preserves the consumer's technical-name fallback. */
  readonly title?: LocalizedText
  /** Display introduction after locale and package-field fallback. */
  readonly description?: LocalizedText
  /** Base64 image data URL from a package root's manifest icon or an exported `<specifier>/icon`; render as an image, not inline markup. */
  readonly icon?: string
  /** Unmodified local metadata diagnostic; the plugin remains manageable. */
  readonly error?: string
}

/** Runtime version requirements under `package.json.engines`. */
export interface DshEnginesManifest {
  /** Compatible Orsus versions as a SemVer range, including an exact version. */
  orsus?: string
  /** Legacy alias for `engines.orsus`. */
  cantilune?: string
  /** Legacy alias for `engines.orsus`. */
  dsh?: string
  /** Compatible Node.js versions. */
  node?: string
  /** Compatible npm versions. */
  npm?: string
  /** Requirements for additional runtimes or package managers. */
  [engine: string]: string | undefined
}

/** The configuration layer exported by a bundle package. */
export interface DshBundleManifest {
  /** One patch file path, or an ordered list applied in sequence, each relative to the declaring package root. */
  patch: string | string[]
}

/** The bundle composition declared by a profile directory. */
export interface DshProfileManifest {
  /** Ordered bundle layer list, using installed package names. */
  bundles?: string[]
}

/** Client module declaration read by client-modules and the client build. */
export interface DshClientManifest {
  /** Client platform identifier; the Web consumer selects `web`. */
  platform: string
  /** Informational package-name dependencies, not Cordis service injection. */
  inject?: string[]
  /** Boot phase-one registration barrier; absent means the shared application batch. */
  immediately?: boolean
  /**
   * Exact module-table requests beyond the implicit client baseline, including
   * subpaths such as `<pkg>/client`; absent means baseline externals only.
   * Type-only imports are erased and create no module request.
   */
  external?: string[]
}
