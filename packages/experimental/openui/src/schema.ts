/**
 * React-free schema of the interface parts an answer may draw: names, props in argument order, limits, and the one
 * custom action. The Host builds the system-prompt section from it and the browser builds the renderer from it, so the
 * model is told exactly what the app draws. Argument order is part of the language: changing it changes the meaning of
 * blocks already stored in Session logs.
 * @module @moonweaveai/orsus-experimental-openui/schema
 */

import { action, createLibrary, defineAction, defineComponent, tagSchemaId } from '@openuidev/lang-core'
import type { Library } from '@openuidev/lang-core'
import { z } from 'zod/v4'

/** Fence languages drawn as interface parts. */
export const FENCE_LANGS: ReadonlySet<string> = new Set(['openui', 'openui-lang'])

/** Upper bounds of one block. The renderer cuts what exceeds them and says so. */
export const LIMITS = {
  /** Characters of one block; a longer block is shown as code. */
  source: 60_000,
  /** Expanded parts of one block; a larger graph is shown as code. */
  nodes: 400,
  /** Values and string characters of one statement with every name written out; a larger program is shown as code. */
  expanded: 240_000,
  /** Nesting depth of parts. */
  depth: 8,
  /** Children of one container, list items, and steps. */
  items: 30,
  /** Table rows. */
  rows: 100,
  /** Table columns. */
  columns: 8,
  /** Chart series. */
  series: 6,
  /** Points of one chart series. */
  points: 60,
  /** Tabs of one tab set. */
  tabs: 8,
  /** Choices of one select. */
  options: 50,
  /** Characters of a title, label, or cell. */
  label: 200,
  /** Characters of a text body. */
  text: 4000,
  /** Characters of the input of one connection operation. */
  input: 2000,
} as const

/** Name of the custom action that asks for one connection operation. */
export const CALL_ACTION = 'Call'

const label = () => z.string().max(LIMITS.label)
const body = () => z.string().max(LIMITS.text)
/**
 * Name a schema for the prompt's signatures.
 * @param schema - a schema of one prop.
 * @param name - the type the prompt shows.
 * @returns the same schema.
 */
function named<T extends z.ZodType>(schema: T, name: string): T {
  tagSchemaId(schema, name)
  return schema
}
/** Calculations of the `Calc` part. They are the only arithmetic a block can do; no text is ever evaluated. */
export const OPERATIONS = ['sum', 'difference', 'product', 'ratio', 'minimum', 'maximum', 'round'] as const

/** Icons a figure may carry. */
export const STAT_ICONS = ['trend', 'list', 'people', 'clock', 'calendar', 'data', 'globe', 'check'] as const

/** Any part; the prompt calls a list of them `Part[]`. */
const part = () => z.any()
const parts = () => named(z.array(part()).max(LIMITS.items), 'Part[]')
const series = () => z.array(z.object({ name: label(), values: z.array(z.number()).max(LIMITS.points) }))
  .max(LIMITS.series)

/** Prompt description and props of every part, in the order the prompt lists them. */
export const PARTS = {
  Stack: ['Lays parts out in a column, or in a row that wraps.', z.object({
    children: parts(), direction: z.enum(['column', 'row']).optional(),
  })],
  Grid: ['Equal columns that fold on narrow screens; use it for several Stat parts.', z.object({
    children: parts(), columns: z.number().int().min(1).max(4).optional(),
  })],
  Card: ['A titled section.', z.object({ children: parts(), title: label().optional() })],
  Heading: ['A short title.', z.object({ text: label(), size: z.enum(['title', 'section']).optional() })],
  Text: ['Plain text.', z.object({ text: body(), tone: z.enum(['normal', 'muted']).optional() })],
  Stat: ['A figure card; change against before is a short text such as "+12%", trend is a few earlier values drawn as a small line.', z.object({
    label: label(), value: label(), change: label().optional(), tone: z.enum(['good', 'bad', 'neutral']).optional(),
    trend: z.array(z.number()).max(LIMITS.points).optional(), icon: z.enum(STAT_ICONS).optional(),
  })],
  Table: [`rows is a list of rows, each a list of cells; a cell is a string, a number, or a part. At most ${LIMITS.columns} columns and ${LIMITS.rows} rows. The person can sort and filter it; details holds one text per row, shown when the row is opened.`, z.object({
    columns: z.array(label()).max(LIMITS.columns),
    rows: named(z.array(z.array(part()).max(LIMITS.columns)).max(LIMITS.rows), 'Cell[][]'),
    details: z.array(body()).max(LIMITS.rows).optional(),
  })],
  BarChart: [`Bars by label, at most ${LIMITS.series} series of ${LIMITS.points} values.`, z.object({
    labels: z.array(label()).max(LIMITS.points), series: series(), title: label().optional(),
  })],
  LineChart: ['Lines over ordered labels, for change over time.', z.object({
    labels: z.array(label()).max(LIMITS.points), series: series(), title: label().optional(),
  })],
  AreaChart: ['Like LineChart with the space below filled, for volumes.', z.object({
    labels: z.array(label()).max(LIMITS.points), series: series(), title: label().optional(),
  })],
  ShareChart: ['How a whole divides.', z.object({
    labels: z.array(label()).max(LIMITS.items), values: z.array(z.number().min(0)).max(LIMITS.items), title: label().optional(),
  })],
  Progress: ['A share from 0 to 100.', z.object({
    label: label(), value: z.number().min(0).max(100), detail: label().optional(),
  })],
  Callout: ['One thing that needs attention.', z.object({
    text: body(), tone: z.enum(['info', 'success', 'warning', 'danger']).optional(), title: label().optional(),
  })],
  Steps: ['Ordered steps with their state.', z.object({
    items: z.array(z.object({
      title: label(), detail: body().optional(), state: z.enum(['done', 'current', 'todo']).optional(),
    })).max(LIMITS.items),
  })],
  Tabs: [`At most ${LIMITS.tabs} views of which one shows; "switch" draws a compact period or mode switch beside the title.`, z.object({
    items: z.array(z.object({ label: label(), children: parts() })).max(LIMITS.tabs),
    style: z.enum(['tabs', 'switch']).optional(), title: label().optional(),
  })],
  List: ['A bulleted or numbered list.', z.object({ items: parts(), ordered: z.boolean().optional() })],
  Badge: ['A short status word.', z.object({ label: label(), tone: z.enum(['neutral', 'good', 'warn', 'bad']).optional() })],
  Image: ['A picture from an http or https address.', z.object({ url: z.string(), alt: label() })],
  Link: ['A link to an http or https address.', z.object({ label: label(), url: z.string() })],
  Button: ['A button. Without an action it puts its label into the message box.', z.object({
    label: label(), action: action().optional(), variant: z.enum(['primary', 'secondary', 'ghost']).optional(),
  })],
  Slider: ['A what-if control; a Calc reads it by name and changes at once.', z.object({
    name: label(), label: label(), min: z.number(), max: z.number(), value: z.number().optional(),
    step: z.number().positive().optional(), unit: label().optional(),
  })],
  Calc: ['A result computed on screen. Each entry of values is a number, the name of a Slider or NumberField, or another {operation, values}; before shows "before → result"; better says which direction is good. round takes a number and its decimals.', z.object({
    label: label(), operation: z.enum(OPERATIONS), values: z.array(part()).max(LIMITS.items),
    before: z.number().optional(), unit: label().optional(), better: z.enum(['lower', 'higher']).optional(),
  })],
  Checklist: ['Things the person ticks off; a button in the same Form takes the ticks along.', z.object({
    name: label(), items: z.array(z.object({ label: label(), done: z.boolean().optional() })).max(LIMITS.items),
  })],
  Form: ['Fields and their buttons; a button inside it takes the field values along.', z.object({
    name: label(), children: parts(),
  })],
  TextField: ['A text input.', z.object({
    name: label(), label: label(), placeholder: label().optional(), value: body().optional(),
  })],
  NumberField: ['A number input.', z.object({
    name: label(), label: label(), value: z.number().optional(), min: z.number().optional(), max: z.number().optional(),
  })],
  Select: ['A choice from a list.', z.object({
    name: label(), label: label(), options: z.array(label()).max(LIMITS.options), value: label().optional(),
  })],
  Checkbox: ['A yes or no.', z.object({ name: label(), label: label(), checked: z.boolean().optional() })],
  DateField: ['A date as YYYY-MM-DD.', z.object({ name: label(), label: label(), value: label().optional() })],
} as const

/** Name of one part. */
export type PartName = keyof typeof PARTS

const callAction = defineAction({
  name: CALL_ACTION,
  description: 'Ask to run one operation of a connected account through connector_call; input is an object. The person sends the request and approves changes.',
  params: z.object({ connection: z.string(), operation: z.string(), input: z.record(z.string(), z.any()).optional() }),
})

/**
 * Build the part library for one side.
 * @param render - the renderer of each part; the Host passes a placeholder, since it only reads the schema.
 * @returns the library whose root part is `Stack`.
 */
export function interfaceLibrary<C>(render: (name: PartName) => C): Library<C> {
  const components = (Object.keys(PARTS) as PartName[]).map((name) => {
    const [description, props] = PARTS[name]
    return defineComponent({ name, description, props, component: render(name) })
  })
  return createLibrary({ root: 'Stack', components, actions: [callAction] })
}
