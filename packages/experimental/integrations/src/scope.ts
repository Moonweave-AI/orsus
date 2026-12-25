/**
 * The part of an account that agents and automations may use. The app names the input that carries a choice, such as
 * `repository`. A call that declares this input must name a chosen value, and its answer belongs to that value; a read
 * without it is answered only with rows that can be assigned to a chosen value; everything else is refused. An
 * operation can also be marked `unscoped` or ask the server where its record lies with `locate`.
 * @module @moonweaveai/orsus-experimental-integrations/scope
 */

import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import { IntegrationError } from './errors.ts'
import { localText, type IntegrationLocaleKey } from './locales.ts'
import type { AppScope } from './presentation.ts'
import type { AppContext, AppDefinition, AppEvent, OperationDefinition, OperationResult } from './types.ts'

/** Names that every row may carry for itself; they never assign a foreign row to a choice. */
const OWN_NAMES = new Set(['id', 'name', 'title', 'key', 'slug', 'number', 'uid'])
const LISTED_CHOICES = 20

function at(value: unknown, path: string): unknown {
  let current = value
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

const plain = (value: unknown): string | undefined => (typeof value === 'string' || typeof value === 'number' ? String(value) : undefined)

function declares(schema: unknown, parameter: string): boolean {
  if (schema === null || typeof schema !== 'object') return false
  const node = schema as { properties?: object; anyOf?: unknown[]; oneOf?: unknown[] }
  if (node.properties !== undefined && Object.hasOwn(node.properties, parameter)) return true
  const branches = node.anyOf ?? node.oneOf
  return branches !== undefined && branches.length > 0 && branches.every(branch => declares(branch, parameter))
}

/**
 * The input of an operation as JSON Schema.
 * @param operation - operation.
 * @returns plain JSON.
 */
export function inputSchema(operation: OperationDefinition): JsonValue {
  // The generated object carries members that are not JSON; a round trip leaves the schema alone.
  return JSON.parse(JSON.stringify(z.toJSONSchema(operation.input, { io: 'input', unrepresentable: 'any' }))) as JsonValue
}

/**
 * Whether an operation takes the input that carries a choice.
 * @param operation - operation.
 * @param parameter - input name of the scope.
 * @returns true when every accepted input form declares it.
 */
export function takesScope(operation: OperationDefinition, parameter: string): boolean {
  return declares(inputSchema(operation), parameter)
}

function refuse(scope: AppScope, allowed: readonly string[], why: IntegrationLocaleKey, operation: string): never {
  const reason = localText(why, { operation, parameter: scope.parameter })
  const listed = allowed.slice(0, LISTED_CHOICES).join(', ')
  const rest = String(allowed.length - LISTED_CHOICES)
  const over = allowed.length > LISTED_CHOICES
  const local = {
    en: localText('error.scopeOnly', {
      title: scope.title.en, why: reason.en,
      parts: listed === '' ? 'none' : `${listed}${over ? ` and ${rest} more` : ''}`,
    }).en,
    zh: localText('error.scopeOnly', {
      title: scope.title.zh, why: reason.zh,
      parts: listed === '' ? '无' : `${listed}${over ? ` 等另外 ${rest} 项` : ''}`,
    }).zh,
  }
  throw new IntegrationError(local.en, 'INTEGRATION_NOT_ALLOWED', { local })
}

function allChosen(value: unknown, allowed: readonly string[]): boolean {
  const named = (Array.isArray(value) ? value : [value]).map(plain)
  return named.length > 0 && named.every(item => item !== undefined && allowed.includes(item))
}

/**
 * Check an input against the chosen parts.
 * @param app - app of the connection.
 * @param operation - operation being prepared.
 * @param input - parsed input.
 * @param allowed - chosen parts, or `undefined` when all of the account may be used.
 * @throws IntegrationError `INTEGRATION_NOT_ALLOWED` for a value outside the choice, for a change that names none,
 * and for an `unscoped` operation.
 */
export function checkScope(
  app: AppDefinition, operation: OperationDefinition, input: unknown, allowed: readonly string[] | undefined,
): void {
  const scope = app.presentation?.scope
  if (allowed === undefined || scope === undefined) return
  if (operation.unscoped === true) refuse(scope, allowed, 'error.scopeUnscoped', operation.id)
  if (takesScope(operation, scope.parameter)) {
    const value = at(input, scope.parameter)
    if (value !== undefined && value !== null) {
      if (allChosen(value, allowed)) return
      refuse(scope, allowed, 'error.scopeName', operation.id)
    }
  }
  if (operation.effect !== 'read') refuse(scope, allowed, 'error.scopeChange', operation.id)
}

/**
 * Ask the server where the record of a call lies, for an operation that declares `locate`, and refuse the call
 * when it is not inside the chosen parts. Run it after {@link checkScope} and before the operation.
 * @param app - app of the connection.
 * @param operation - operation about to run.
 * @param context - connection and requests.
 * @param input - parsed input.
 * @param allowed - chosen parts, or `undefined` when all of the account may be used.
 * @throws IntegrationError `INTEGRATION_NOT_ALLOWED` when the record is elsewhere or its part cannot be told; a
 * failed lookup throws what the request threw.
 */
export async function checkPlace(
  app: AppDefinition, operation: OperationDefinition, context: AppContext, input: unknown,
  allowed: readonly string[] | undefined,
): Promise<void> {
  const scope = app.presentation?.scope
  if (allowed === undefined || scope === undefined || operation.locate === undefined) return
  const parts = await operation.locate(context, input)
  if (!allChosen(parts, allowed)) refuse(scope, allowed, 'error.scopeElsewhere', operation.id)
}

function partOf(item: unknown, names: readonly string[], valueField: string): string | undefined {
  for (const name of names) {
    const found = at(item, name)
    const value = plain(found) ?? plain(at(found, valueField))
    if (value !== undefined && value !== '') return value
  }
  return undefined
}

/**
 * Remove everything outside the choice from the result of a read. When the input named a chosen part and the operation
 * does not list the parts, the answer belongs to that part, and only what states another part under the input's name
 * is removed. Otherwise rows that cannot be attributed to a chosen part are left out. `omitted` says how many were
 * left out.
 * @param app - app of the connection.
 * @param operation - read operation.
 * @param input - parsed input.
 * @param result - what the server answered.
 * @param allowed - chosen parts, or `undefined` when all of the account may be used.
 * @returns the result, holding only rows of chosen parts.
 * @throws IntegrationError `INTEGRATION_NOT_ALLOWED` when an unscoped non-row answer cannot be divided by part.
 */
export function filterScope(
  app: AppDefinition, operation: OperationDefinition, input: unknown, result: OperationResult, allowed: readonly string[] | undefined,
): OperationResult {
  const scope = app.presentation?.scope
  if (allowed === undefined || scope === undefined) return result
  const named = takesScope(operation, scope.parameter) ? at(input, scope.parameter) : undefined
  const hasNamed = named !== undefined && named !== null
  // A list of the choices identifies itself by the value field; other rows name the choice they belong to.
  const names = operation.id === scope.operation
    ? [scope.value]
    : [scope.parameter, ...OWN_NAMES.has(scope.value) ? [] : [scope.value]]
  const envelopePart = Array.isArray(result.data) ? undefined : partOf(result.data, names, scope.value)
  const view = app.presentation?.results[operation.id]
  const path = view !== undefined && 'rows' in view ? view.rows : undefined
  const fallback = path === undefined && !Array.isArray(result.data) ? 'items' : path
  const rows = fallback === undefined ? result.data : at(result.data, fallback)
  // Checked again here: the choice can be narrowed while the request is under way.
  const within = hasNamed && operation.id !== scope.operation && allChosen(named, allowed)
  const stated = within && !Array.isArray(result.data) ? partOf(result.data, [scope.parameter], scope.value) : envelopePart
  if (!Array.isArray(rows)) {
    if (stated === undefined ? !within : !allowed.includes(stated)) {
      refuse(scope, allowed, 'error.scopeAcross', operation.id)
    }
    return result
  }
  if (within && stated !== undefined && !allowed.includes(stated)) refuse(scope, allowed, 'error.scopeAcross', operation.id)
  let omitted = 0
  const kept = (rows as JsonValue[]).filter((row) => {
    const value = within ? partOf(row, [scope.parameter], scope.value) : partOf(row, names, scope.value) ?? envelopePart
    if (value === undefined ? within : allowed.includes(value)) return true
    omitted += 1
    return false
  })
  if (within && omitted === 0) return result
  // Only the rows are passed on unless the outer answer itself belongs to one chosen part.
  const whole = within || (envelopePart !== undefined && allowed.includes(envelopePart))
  const data = fallback === undefined
    ? kept
    : whole && typeof result.data === 'object' && result.data !== null && !fallback.includes('.')
      ? { ...(result.data as Readonly<Record<string, JsonValue>>), [fallback]: kept }
      : fallback.split('.').reduceRight<JsonValue>((inner, part) => ({ [part]: inner }), kept)
  return {
    data,
    ...result.url === undefined || !hasNamed ? {} : { url: result.url },
    ...result.more === undefined ? {} : { more: result.more },
    ...omitted === 0 ? {} : { omitted },
  }
}

/**
 * Whether a change belongs to the chosen parts.
 * @param app - app of the connection.
 * @param event - change.
 * @param allowed - chosen parts.
 * @returns true only when all parts are allowed or the change names a chosen part.
 */
export function eventInScope(app: AppDefinition, event: AppEvent, allowed: readonly string[] | undefined): boolean {
  const parameter = app.presentation?.scope?.parameter
  if (allowed === undefined || parameter === undefined) return true
  if (!Object.hasOwn(event.data, parameter)) return false
  const value = plain(event.data[parameter])
  return value !== undefined && allowed.includes(value)
}
