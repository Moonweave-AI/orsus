/**
 * Public package manifest and plugin display types, and the pure permission helpers.
 * @module @moonweaveai/orsus-package-manifest
 */

export type {
  OrsusBundleManifest,
  OrsusClientManifest,
  OrsusEnginesManifest,
  OrsusManifest,
  OrsusPackageManifest,
  OrsusPermissionsManifest,
  OrsusPermissionsSignature,
  OrsusProfileManifest,
  LocalizedText,
  PluginLocalizedMeta,
} from './types.ts'
export {
  diffPermissions, parsePermissions, parsePermissionsSignature, permissionsSigningPayload,
  type PermissionsDiff,
} from './permissions.ts'
