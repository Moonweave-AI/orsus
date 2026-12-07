/**
 * Failure constructors shared by recipe and catalog validation.
 * @module @moonweaveai/cantilune-experimental-environment-images/errors
 */

import { EnvironmentError } from '@moonweaveai/cantilune-experimental-environment'
import type { ZodError } from 'zod'

/**
 * Build the failure for a reference that is not pinned by digest.
 * @param message - what is unpinned and where.
 * @returns an `IMAGE_NOT_PINNED` error.
 */
export function notPinned(message: string): EnvironmentError {
  return new EnvironmentError(message, 'IMAGE_NOT_PINNED')
}

/**
 * Build the failure for an invalid recipe, pins file, catalog, report, or request.
 * @param message - what is invalid.
 * @returns an `ENVIRONMENT_INPUT_INVALID` error.
 */
export function invalid(message: string): EnvironmentError {
  return new EnvironmentError(message, 'ENVIRONMENT_INPUT_INVALID')
}

/**
 * Build the failure for a JSON document that fails schema validation.
 * @param what - document kind, for example `recipe env-core`.
 * @param error - zod validation failure.
 * @returns an `ENVIRONMENT_INPUT_INVALID` error listing every issue.
 */
export function schemaFailure(what: string, error: ZodError): EnvironmentError {
  const issues = error.issues.map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
  return invalid(`${what} is invalid: ${issues.join('; ')}`)
}
