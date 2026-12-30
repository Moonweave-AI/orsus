/**
 * Comparison of execution locations and the sentence that reports a changed working directory.
 * @module @moonweaveai/orsus-util-workspace-path/src/location
 */

/** The fields of a `WorkspaceLocation` (`@moonweaveai/orsus-workspace`) that name a device and its display text. */
export type ComparableLocation =
  | { readonly kind: 'host' }
  | { readonly kind: 'ssh'; readonly profileId: string; readonly hostLabel?: string | undefined }
  | { readonly kind: 'environment'; readonly environmentId: string; readonly label?: string | undefined }

/**
 * Whether two locations are the same device, whatever text they show for it.
 * @param left - first location.
 * @param right - second location.
 * @returns true for this computer twice, the same SSH profile, or the same agent computer.
 */
export function sameLocationDevice(left: ComparableLocation, right: ComparableLocation): boolean {
  switch (left.kind) {
    case 'host': return right.kind === 'host'
    case 'ssh': return right.kind === 'ssh' && left.profileId === right.profileId
    case 'environment': return right.kind === 'environment' && left.environmentId === right.environmentId
    default: return false
  }
}

/**
 * Whether two locations are the same device and show the same text for it.
 * @param left - first location.
 * @param right - second location.
 * @returns true when device and display text are equal.
 */
export function sameLocation(left: ComparableLocation, right: ComparableLocation): boolean {
  if (!sameLocationDevice(left, right)) return false
  if (left.kind === 'ssh' && right.kind === 'ssh') return left.hostLabel === right.hostLabel
  if (left.kind === 'environment' && right.kind === 'environment') return left.label === right.label
  return true
}

/**
 * Model-visible sentence that reports a changed working directory.
 * @param previous - directory before the change.
 * @param directory - directory now in effect.
 * @param recovered - whether `previous` became unavailable, rather than being left on request.
 * @returns the sentence, with both paths quoted as JSON strings.
 */
export function workingDirectoryNotice(previous: string, directory: string, recovered: boolean): string {
  return recovered
    ? `The working directory ${JSON.stringify(previous)} is unavailable. The working directory is now ${JSON.stringify(directory)}.`
    : `The working directory changed from ${JSON.stringify(previous)} to ${JSON.stringify(directory)}.`
}
