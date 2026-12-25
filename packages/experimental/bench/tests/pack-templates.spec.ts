import { describe, expect, it } from 'vitest'
import { packTemplateChecks } from '../src/index.ts'

class TemplateError extends Error {}

const checks = packTemplateChecks((subject, rule) => {
  throw new TemplateError(`${subject}: ${rule}`)
})

describe('packTemplateChecks', () => {
  it('rejects blank text and accepts other text', () => {
    expect(() => { checks.text('role "a"', 'title', '  ') }).toThrow(new TemplateError('role "a": title must not be empty'))
    expect(() => { checks.text('role "a"', 'title', 'Title') }).not.toThrow()
  })

  it('rejects empty, blank-entry, and repeating lists', () => {
    expect(() => { checks.list('s', 'skills', [], true) }).toThrow('s: skills must not be empty')
    expect(() => { checks.list('s', 'skills', [], false) }).not.toThrow()
    expect(() => { checks.list('s', 'skills', ['a', ' '], false) }).toThrow('s: skills must not contain blank entries')
    expect(() => { checks.list('s', 'skills', ['a', 'b', 'a'], true) }).toThrow('s: skills repeats "a"')
  })

  it('validates each template and the catalog links in order', () => {
    const seen: string[] = []
    const role = (id: string, duties: string[] = []) => ({ id, duties })
    const duty = (id: string, defaultRole: string) => ({ id, defaultRole })
    const run = (roles: ReturnType<typeof role>[], duties: ReturnType<typeof duty>[]): void => {
      checks.catalog(roles, duties, r => seen.push(`role:${r.id}`), d => seen.push(`duty:${d.id}`))
    }
    run([role('a', ['x'])], [duty('x', 'a')])
    expect(seen).toEqual(['role:a', 'duty:x'])
    expect(() => { run([role('a'), role('a')], []) }).toThrow('role "a": duplicate role id')
    expect(() => { run([role('a')], [duty('x', 'a'), duty('x', 'a')]) }).toThrow('duty "x": duplicate duty id')
    expect(() => { run([role('a')], [duty('x', 'b')]) }).toThrow('duty "x": defaultRole "b" is not in the catalog')
    expect(() => { run([role('a', ['y'])], [duty('x', 'a')]) }).toThrow('role "a": references unknown duty "y"')
  })
})
