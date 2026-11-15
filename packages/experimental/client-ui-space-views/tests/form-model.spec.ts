/** Form settings, field selection, and untrusted submission checks. */
import { describe, expect, it } from 'vitest'
import { formFields, formSettings, parseSubmit, savedFormSettings, submitterAllows } from '../src/form/model.ts'
import type { FormLimits } from '../src/form/types.ts'

const limits: FormLimits = { maxTitleChars: 200, maxFieldChars: 8, maxFields: 2 }
const allowed = new Set(['note', 'count'])

describe('submitterAllows', () => {
  it('lets members through every policy and guests through every policy except members', () => {
    for (const role of ['owner', 'admin', 'member']) {
      expect(submitterAllows('members', role)).toBe(true)
      expect(submitterAllows('guests', role)).toBe(true)
      expect(submitterAllows('public-link', role)).toBe(true)
    }
    expect(submitterAllows('members', 'guest')).toBe(false)
    expect(submitterAllows('guests', 'guest')).toBe(true)
    expect(submitterAllows('public-link', 'guest')).toBe(true)
    expect(submitterAllows('public-link', 'viewer')).toBe(false)
  })
})

describe('formSettings', () => {
  it('uses the strictest defaults when a form has no configuration', () => {
    expect(formSettings(null)).toEqual({ fields: [], submitter: 'members', onSubmit: [] })
  })

  it('keeps a valid form and drops duplicate ids once', () => {
    expect(formSettings({ fields: ['note', 'note'], submitter: 'guests', onSubmit: ['rule', 'rule'] })).toEqual({
      fields: ['note'], submitter: 'guests', onSubmit: ['rule'],
    })
    expect(formSettings({ fields: [], submitter: 'public-link', onSubmit: [] })).toEqual({
      fields: [], submitter: 'public-link', onSubmit: [],
    })
  })

  it.each([
    undefined,
    [],
    'form',
    {},
    { fields: [], submitter: 'members' },
    { fields: [], submitter: 'members', onSubmit: [], extra: true },
    { fields: [''], submitter: 'members', onSubmit: [] },
    { fields: [1], submitter: 'members', onSubmit: [] },
    { fields: 'note', submitter: 'members', onSubmit: [] },
    { fields: [], submitter: 'anyone', onSubmit: [] },
    { fields: [], submitter: 'members', onSubmit: [null] },
    { fields: ['x'.repeat(501)], submitter: 'members', onSubmit: [] },
  ])('rejects an unusable configuration %j', (config) => {
    expect(formSettings(config)).toBeNull()
  })
})

describe('formFields', () => {
  it('shows writable properties and counts the ones this form will not store', () => {
    const settings = formSettings({
      fields: ['note', 'gone', '$status', 'calc', 'file', 'button', 'note'],
      submitter: 'members', onSubmit: [],
    })
    if (settings === null) throw new Error('settings')
    expect(formFields(settings, [
      { id: 'note', name: '<script>', type: 'text' },
      { id: '$status', name: 'Status', type: 'text' },
      { id: 'calc', name: 'Calc', type: 'formula' },
      { id: 'file', name: 'File', type: 'file' },
      { id: 'button', name: 'Go', type: 'button' },
      { id: 'roll', name: 'Roll', type: 'rollup' },
    ])).toEqual({ fields: [{ id: 'note', name: '<script>', type: 'text' }], unavailable: 5 })
  })
})

describe('parseSubmit', () => {
  const request = { viewId: 'view', requestId: 'req', title: 'Hello', fields: [{ propertyId: 'note', text: '  kept  ' }] }

  it('trims text, keeps markup, and allows tab, newline, and carriage return', () => {
    expect(parseSubmit(request, limits, allowed)).toEqual({ ok: true, title: 'Hello', fields: [{ propertyId: 'note', text: 'kept' }] })
    expect(parseSubmit({ ...request, title: '  Hello  ', fields: [{ propertyId: 'note', text: 'a\tb\nc\rd' }] }, limits, allowed)).toEqual({
      ok: true, title: 'Hello', fields: [{ propertyId: 'note', text: 'a\tb\nc\rd' }],
    })
    const markup = parseSubmit({
      ...request, title: '<script>alert(1)</script>', fields: [{ propertyId: 'count', text: '<img>' }],
    }, limits, allowed)
    expect(markup).toEqual({
      ok: true, title: '<script>alert(1)</script>', fields: [{ propertyId: 'count', text: '<img>' }],
    })
    expect(parseSubmit({ ...request, fields: [{ propertyId: 'note', text: '   ' }] }, limits, allowed)).toEqual({
      ok: true, title: 'Hello', fields: [],
    })
  })

  it.each<[unknown, string]>([
    [null, 'request'],
    [[], 'request'],
    [{ ...request, extra: 1 }, 'request'],
    [{ ...request, viewId: '' }, 'request'],
    [{ ...request, requestId: 'bad\u0000' }, 'request'],
    [{ ...request, title: 1 }, 'request'],
    [{ ...request, fields: 'no' }, 'request'],
    [{ viewId: 'view' }, 'request'],
    [{
      ...request,
      fields: [{ propertyId: 'note', text: 'a' }, { propertyId: 'count', text: 'b' }, { propertyId: 'note', text: 'c' }],
    }, 'limit'],
    [{ ...request, title: '   ' }, 'title'],
    [{ ...request, title: '' }, 'title'],
    [{ ...request, title: 'x'.repeat(201) }, 'title'],
    [{ ...request, title: `${' '.repeat(200)}a` }, 'title'],
    [{ ...request, title: 'bad\u0000' }, 'title'],
    [{ ...request, fields: [{ propertyId: 'note', text: 'nope', extra: true }] }, 'fields'],
    [{ ...request, fields: [{ propertyId: 'missing', text: 'a' }] }, 'fields'],
    [{ ...request, fields: [{ propertyId: 'note', text: 'a' }, { propertyId: 'note', text: 'b' }] }, 'fields'],
    [{ ...request, fields: [{ propertyId: 'note', text: 'x'.repeat(9) }] }, 'fields'],
    [{ ...request, fields: [{ propertyId: 'note', text: 'a\u0000b' }] }, 'fields'],
    [{ ...request, fields: [{ propertyId: 'note', text: 'a\u007fb' }] }, 'fields'],
    [{ ...request, fields: [{ propertyId: 'note', text: 'a\u0001b' }] }, 'fields'],
    [{ ...request, fields: [null] }, 'fields'],
    [{ ...request, fields: [{ propertyId: 1, text: 'a' }] }, 'fields'],
  ])('refuses %j as %s', (value, reason) => {
    expect(parseSubmit(value, limits, allowed)).toEqual({ ok: false, reason })
  })
})

describe('savedFormSettings', () => {
  const body = { fields: ['a'], submitter: 'members', onSubmit: [] }
  const binding = { authorizer: 'p', viewId: 'v', databasePageId: 'd', spaceId: 's' }

  it('reads the Host binding next to the visible settings and refuses a malformed binding or body', () => {
    expect(savedFormSettings({ ...body, automationBinding: binding })).toEqual({ settings: body, automationBinding: binding })
    expect(savedFormSettings({ ...body, automationBinding: { ...binding, spaceId: 1 } })).toBeNull()
    expect(savedFormSettings({ ...body, automationBinding: null })).toBeNull()
    expect(savedFormSettings({ fields: 'bad', automationBinding: binding })).toBeNull()
    expect(savedFormSettings(body)).toEqual({ settings: body })
    expect(savedFormSettings('bad')).toBeNull()
  })
})
