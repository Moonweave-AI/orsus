/** Strict browser fixture for read-only feed adapters. */
import type { IPage } from '@jackwener/opencli/types'

/** Supply only the browser operations the test expects to exercise.
 * @param methods - Fixture implementations keyed by the browser API.
 * @returns A page that fails on an unexpected browser operation.
 */
export function feedPageFixture(methods: Partial<Record<keyof IPage, unknown>>): IPage {
  return new Proxy({} as IPage, {
    get(_target, key) {
      if (!Object.hasOwn(methods, key)) throw new Error(`Unexpected page method: ${String(key)}`)
      const method: unknown = Reflect.get(methods, key)
      return method
    },
  })
}
