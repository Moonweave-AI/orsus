/** Workbook registration and disposal through the actual locale and Slot services. */
import { Context } from '@moonweaveai/cordis'
import { expect, it } from 'vitest'
import { LocaleRuntime } from '@moonweaveai/cantilune-client-locale/client'
import { SlotRegistry } from '@moonweaveai/cantilune-client-ui-renderer/client'
import { binaryDocumentPath, DocumentPreviewRegistry } from '../src/client/document/registry.ts'
import { Config } from '../src/config.ts'
import { apply } from '../src/client/excel/index.ts'

it('provides a Session-independent workbook factory and retires it with its provider', async () => {
  const ctx = new Context()
  const registry = new DocumentPreviewRegistry()
  ctx.provide('documentPreviews', registry)
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry)
  const fiber = ctx.plugin({ inject: ['slots', 'locale', 'documentPreviews'], apply: (scope) => { apply(scope, Config({}).excel) } })
  try {
    await fiber.await()
    expect(ctx.slots.snapshot('factory:document.spreadsheet')).toMatchObject([{ type: 'factory', scope: 'root' }])
    expect(registry.candidates('budget.xlsx')[0]).toMatchObject({ loading: 'bytes-complete', wrap: false })
    expect(binaryDocumentPath(registry.getSnapshot(), 'budget.xlsx')).toBe(true)
    expect(binaryDocumentPath(registry.getSnapshot(), 'rows.csv')).toBe(false)
    await fiber.dispose()
    expect(ctx.slots.snapshot('factory:document.spreadsheet')).toEqual([])
    expect(registry.getSnapshot()).toEqual([])
  } finally {
    await ctx.fiber.dispose()
  }
})
