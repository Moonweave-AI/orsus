/** Scope validation and PostgreSQL scope-kind projection for evaluation runners. */

import { isQualifiedNamespace } from '@moonweaveai/orsus-experimental-memory-embedded'
import type { NamespaceKind } from '@moonweaveai/orsus-experimental-memory-pg'
import type { QualifiedNamespace } from '@moonweaveai/orsus-experimental-memory-pipeline'

/**
 * Validate a scope before it enters a storage or model request.
 * @param raw - Evaluation request or fixture scope.
 * @returns The validated qualified namespace.
 */
export function requireEvalNamespace(raw: string): QualifiedNamespace {
  const scope = raw.trim()
  if (isQualifiedNamespace(scope)) return scope
  throw new Error('Expected a qualified evaluation scope')
}

/**
 * Resolve the PostgreSQL kind for a qualified scope.
 * @param scope - A validated scope including its kind prefix.
 * @returns The kind accepted by PostgreSQL scope storage.
 */
export function evalNamespaceKind(scope: QualifiedNamespace): NamespaceKind {
  const separator = scope.indexOf(':')
  const kind = scope.slice(0, separator)
  switch (kind) {
    case 'user':
    case 'project':
    case 'session':
    case 'team':
    case 'agent_private':
    case 'environment':
      return kind
    default:
      throw new Error('Unsupported evaluation scope kind')
  }
}
