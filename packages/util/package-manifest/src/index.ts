/**
 * Public package manifest and plugin display types, and the pure permission helpers.
 * @module @moonweaveai/cantilune-package-manifest
 */

export type {
  DshBundleManifest,
  DshClientManifest,
  DshEnginesManifest,
  DshManifest,
  DshPackageManifest,
  DshPermissionsManifest,
  DshPermissionsSignature,
  DshProfileManifest,
  LocalizedText,
  PluginLocalizedMeta,
} from './types.ts'
export {
  diffPermissions, parsePermissions, parsePermissionsSignature, permissionsSigningPayload,
  type PermissionsDiff,
} from './permissions.ts'
