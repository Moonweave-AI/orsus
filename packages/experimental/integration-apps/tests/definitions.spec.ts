import type { AppDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { apps } from '../src/index.ts'

const bothLanguages = (text: { readonly en: string; readonly zh: string }): boolean => text.en.trim() !== '' && text.zh.trim() !== ''

describe.each(apps.map((app): [string, AppDefinition] => [app.id, app]))('definition of %s', (_id, app) => {
  it('has what the app page shows, in both languages', () => {
    expect(app.id).toMatch(/^[a-z][a-z0-9-]*$/u)
    expect(bothLanguages(app.summary)).toBe(true)
    expect(app.examples.length).toBeGreaterThanOrEqual(2)
    expect(app.examples.every(bothLanguages)).toBe(true)
    expect(app.tested).not.toBe('')
    expect(app.auth.length).toBeGreaterThan(0)
    for (const method of app.auth) {
      expect(bothLanguages(method.label)).toBe(true)
      expect(method.fields.every(field => bothLanguages(field.label))).toBe(true)
      if (method.kind !== 'none') expect(method.help === undefined ? false : bothLanguages(method.help)).toBe(true)
    }
  })

  it('offers unique operations with a JSON Schema, and a preview for every change', () => {
    const ids = app.operations.map(operation => operation.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(app.operations.filter(operation => operation.effect === 'read').length).toBeGreaterThanOrEqual(1)
    for (const operation of app.operations) {
      expect(operation.id).toMatch(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/u)
      expect(bothLanguages(operation.title)).toBe(true)
      expect(operation.description.length).toBeGreaterThan(20)
      expect(z.toJSONSchema(operation.input, { io: 'input' })).toMatchObject({ type: 'object' })
      if (operation.effect !== 'read') expect(typeof operation.preview).toBe('function')
    }
  })

  it('names the values of every trigger in both languages', () => {
    const triggers = app.events?.triggers ?? []
    expect(new Set(triggers.map(trigger => trigger.id)).size).toBe(triggers.length)
    for (const trigger of triggers) {
      expect(bothLanguages(trigger.title)).toBe(true)
      expect(Object.values(trigger.fields).every(bothLanguages)).toBe(true)
      expect(trigger.deliveryOnly === true ? app.events?.webhook : app.events?.poll).toBeDefined()
    }
  })
})

describe.each(apps.map((app): [string, AppDefinition] => [app.id, app]))('own content of %s', (_id, app) => {
  const operation = (id: string) => app.operations.find(candidate => candidate.id === id)

  it('shows live views that run without a choice by the member', () => {
    const views = app.presentation?.views ?? []
    expect(app.presentation?.accent).toMatch(/^#[0-9a-f]{6}$/iu)
    expect(views.length).toBeGreaterThanOrEqual(1)
    expect(views.length).toBeLessThanOrEqual(3)
    expect(new Set(views.map(view => view.id)).size).toBe(views.length)
    for (const view of views) {
      expect(bothLanguages(view.title) && bothLanguages(view.empty)).toBe(true)
      expect(operation(view.operation)?.effect).toBe('read')
      expect(operation(view.operation)?.input.safeParse(view.input).success).toBe(true)
      expect(app.presentation?.results[view.operation]).toBeDefined()
      if (view.action !== undefined) {
        expect(operation(view.action.operation)?.effect).toBe('write')
        expect(bothLanguages(view.action.label)).toBe(true)
      }
    }
  })

  it('has a form for every result, and for every change that other people see', () => {
    const read = app.operations.filter(candidate => candidate.effect === 'read').map(candidate => candidate.id)
    expect(Object.keys(app.presentation?.results ?? {}).filter(id => operation(id) === undefined)).toEqual([])
    expect(read.filter(id => app.presentation?.results[id] === undefined)).toEqual([])
    const sent = app.operations.filter(candidate => candidate.effect === 'send').map(candidate => candidate.id)
    expect(sent.filter(id => app.presentation?.drafts?.[id] === undefined)).toEqual([])
    expect(Object.keys(app.presentation?.drafts ?? {}).filter(id => operation(id)?.preview === undefined)).toEqual([])
  })

  it('limits agents by a value that its operations take', () => {
    const scope = app.presentation?.scope
    if (scope === undefined) return
    expect(bothLanguages(scope.title)).toBe(true)
    expect(operation(scope.operation)?.effect).toBe('read')
    expect(operation(scope.operation)?.input.safeParse(scope.input).success).toBe(true)
    const limited = app.operations.filter((candidate) => {
      const { properties } = z.toJSONSchema(candidate.input, { io: 'input' })
      return properties !== undefined && scope.parameter in properties
    })
    expect(limited.length).toBeGreaterThanOrEqual(1)
  })
})

it('gives every app its own id', () => {
  expect(new Set(apps.map(app => app.id)).size).toBe(apps.length)
})

it('offers a catalogue link for every shipped app and registers every linked definition', async () => {
  const { readFile } = await import('node:fs/promises')
  const catalogue = z.array(z.object({ app: z.string().optional() })).parse(
    JSON.parse(await readFile(new URL('../../integrations/catalogue.json', import.meta.url), 'utf8')),
  )
  expect(new Set(catalogue.flatMap(entry => entry.app ?? []))).toEqual(new Set(apps.map(app => app.id)))
})

it('shows every app with the logo of its catalogue entry', async () => {
  const { readFile } = await import('node:fs/promises')
  const catalogue = z.array(z.object({ app: z.string().optional(), mark: z.string() })).parse(
    JSON.parse(await readFile(new URL('../../integrations/catalogue.json', import.meta.url), 'utf8')),
  )
  for (const app of apps) {
    const marks = new Set(catalogue.filter(entry => entry.app === app.id).map(entry => entry.mark))
    // One app can serve several catalogue products, such as mail servers; it then keeps its own symbol.
    if (marks.size === 1) expect(app.mark, app.id).toBe([...marks][0])
  }
})
