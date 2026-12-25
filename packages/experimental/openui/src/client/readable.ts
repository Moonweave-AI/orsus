/** The plain-text form of one block, used where the drawing cannot go: copied messages. */

import { createParser } from '@openuidev/lang-core'
import { calculate, figureText } from '../calc.ts'
import { interfaceLibrary, LIMITS } from '../schema.ts'
import { expandsSafely } from './program.ts'
import { list, number, record, text, webUrl, withinNodeBudget } from './values.ts'

const library = interfaceLibrary(() => null)
const parser = createParser(library.toJSONSchema(), library.root)

interface NodeBudget {
  left: number
}

/** Values the fields of a block start with, which its calculations read. */
function collectFields(value: unknown, fields: Map<string, number>, depth: number, seen: Set<object>): Map<string, number> {
  if (depth > LIMITS.depth * 2 || typeof value !== 'object' || value === null || seen.has(value)) return fields
  seen.add(value)
  const { typeName, name, value: written, min } = record(record(value).props ?? {})
  const type = record(value).typeName ?? typeName
  if (type === 'Slider' || type === 'NumberField') {
    const start = number(written) ?? (type === 'Slider' ? number(min) : undefined)
    if (start !== undefined) fields.set(text(name), start)
  }
  for (const child of Object.values(value)) collectFields(child, fields, depth + 1, seen)
  return fields
}

function lines(value: unknown, depth: number, fields: ReadonlyMap<string, number>, budget: NodeBudget): string[] {
  if (depth > LIMITS.depth || budget.left <= 0) return []
  if (Array.isArray(value)) return value.flatMap(item => lines(item, depth + 1, fields, budget))
  const { type, typeName, props: raw } = record(value)
  if (type !== 'element') {
    const plain = text(value, LIMITS.text)
    return plain === '' ? [] : [plain]
  }
  budget.left -= 1
  if (budget.left < 0) return []
  const props = record(raw)
  const inner = (child: unknown) => lines(child, depth + 1, fields, budget)
  const inline = (child: unknown) => inner(child).join(' ').replaceAll('|', '\\|').replaceAll('\n', ' ')
  const out: string[] = []
  const add = (...parts: string[]) => { out.push(...parts.filter(part => part !== '')) }
  switch (typeName) {
    case 'Card':
      add(text(props.title))
      return [...out, ...inner(props.children)]
    case 'Stack': case 'Grid': case 'Form':
      return inner(props.children)
    case 'Heading': case 'Text':
      add(text(props.text, LIMITS.text))
      return out
    case 'Stat':
      add(`${text(props.label)}: ${text(props.value)}${text(props.change) === '' ? '' : ` (${text(props.change)})`}`)
      return out
    case 'Table': {
      const columns = list(props.columns, LIMITS.columns).items.map(column => inline(column))
      const rows = list(props.rows, LIMITS.rows).items.map(row => list(row, LIMITS.columns).items.map(inline))
      return [columns, columns.map(() => '---'), ...rows].map(row => `| ${row.join(' | ')} |`)
    }
    case 'BarChart': case 'LineChart': case 'AreaChart': {
      add(text(props.title))
      const labels = list(props.labels, LIMITS.points).items.map(label => text(label))
      for (const entry of list(props.series, LIMITS.series).items) {
        const { name, values } = record(entry)
        const figures = list(values, LIMITS.points).items
        add(`${text(name)}: ${labels.map((label, at) => `${label} ${number(figures[at]) ?? '–'}`).join(', ')}`)
      }
      return out
    }
    case 'ShareChart': {
      add(text(props.title))
      const figures = list(props.values).items
      return [...out, ...list(props.labels).items.map((label, at) => `- ${text(label)}: ${number(figures[at]) ?? '–'}`)]
    }
    case 'Slider':
      add(`${text(props.label)}: ${figureText(number(props.value) ?? number(props.min) ?? 0, text(props.unit))}`)
      return out
    case 'Calc': {
      const result = calculate(props.operation, props.values, name => fields.get(name))
      if (result !== undefined) add(`${text(props.label)}: ${figureText(result, text(props.unit))}`)
      return out
    }
    case 'Checklist':
      return list(props.items).items.map((item) => {
        const { label, done } = record(item)
        return `- [${done === true ? 'x' : ' '}] ${text(label)}`
      })
    case 'Progress':
      add(`${text(props.label)}: ${number(props.value) ?? 0}%`)
      return out
    case 'Callout':
      add([text(props.title), text(props.text, LIMITS.text)].filter(Boolean).join(': '))
      return out
    case 'Steps':
      return list(props.items).items.map((item, index) => {
        const { title, detail } = record(item)
        return `${index + 1}. ${[text(title), text(detail, LIMITS.text)].filter(Boolean).join(': ')}`
      })
    case 'Tabs':
      return list(props.items, LIMITS.tabs).items.flatMap((item) => {
        const { label, children } = record(item)
        return [text(label), ...inner(children)]
      })
    case 'List':
      return list(props.items).items.flatMap((item) => {
        const rendered = inner(item).join(' ')
        return rendered === '' ? [] : [`- ${rendered}`]
      })
    case 'Link': case 'Image': {
      const url = webUrl(props.url)
      const label = text(typeName === 'Link' ? props.label : props.alt)
      add(url === undefined ? label : `[${label}](${url})`)
      return out
    }
    default:
      // Badge, Button, and the fields read as their label.
      add(text(props.label))
      return out
  }
}

/**
 * Write a block as plain Markdown.
 * @param code - source of the fence.
 * @returns the readable text, or undefined when nothing can be drawn, so the source stays.
 */
export function readableBlock(code: string): string | undefined {
  if (code.length > LIMITS.source || !expandsSafely(code)) return undefined
  const { root } = parser.parse(code)
  if (root === null || !withinNodeBudget(root)) return undefined
  const out = lines(root, 0, collectFields(root, new Map(), 0, new Set()), { left: LIMITS.nodes })
  return out.length === 0 ? undefined : out.join('\n')
}
