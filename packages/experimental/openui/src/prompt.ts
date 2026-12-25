/**
 * The system-prompt text, generated from the part library with the language's own prompt generator. It depends on no
 * clock, identity, or configuration value, so it is the same bytes on every start and keeps the provider's prompt cache.
 * @module @moonweaveai/orsus-experimental-openui/prompt
 */

import { interfaceLibrary } from './schema.ts'

const PREAMBLE = [
  '## Interface parts in answers',
  'Your reply is Markdown. Where it helps, add a fenced block with the language `openui` that holds one program in OpenUI Lang; the app draws it as figures, tables, charts, forms, and buttons.',
  'Use a block to compare figures, show a table or chart, lay out steps, collect a few values, or offer a next action. Use plain text for explanations, short answers, code, and anything with one or two facts. State the conclusion in prose and do not repeat the block in prose.',
  'Buttons never act by themselves: @ToAssistant and @Call put a request into the message box and the person sends it; @OpenUrl opens a link. Never invent figures, accounts, or operation names, and never put secrets into a block.',
  'Mermaid, svg, and self-contained html fences still preview, and lists of `**[Title](https://...)**` entries become source cards.',
].join('\n')

const EXAMPLES = [
  [
    '```openui',
    'root = Stack([stats, chart, table, actions])',
    'stats = Grid([Stat("Sales", "€48,210", "+12%", "good"), Stat("Returns", "86", "+31%", "bad")])',
    'chart = BarChart(["Mon", "Tue", "Wed"], [{name: "Sales", values: [44, 52, 49]}])',
    'table = Table(["Product", "Returns", "Reason"], [["Trail shoe", 51, "Runs small"], ["Rain jacket", 9, "Colour"]])',
    'actions = Stack([Button("Make a task", @Call("forgejo-1", "create_issue", {title: "Check shoe sizing"}), "primary")], "row")',
    '```',
  ].join('\n'),
  [
    '```openui',
    'root = Stack([view, off, saved])',
    'view = Tabs([{label: "Week", children: [week]}, {label: "Month", children: [month]}], "switch", "Sales")',
    'week = LineChart(["Mon", "Tue", "Wed"], [{name: "Sales", values: [31, 34, 33]}])',
    'month = BarChart(["W1", "W2"], [{name: "Sales", values: [190, 224]}])',
    'off = Slider("days", "Days the shoe is off the shop", 0, 7, 3, 1, "days")',
    'saved = Calc("Returns", "difference", [86, {operation: "product", values: ["days", 15]}], 86, "", "lower")',
    '```',
  ].join('\n'),
]

/**
 * Generate the section text.
 * @returns the text, identical on every call.
 */
export function interfacePrompt(): string {
  return interfaceLibrary(() => null).prompt({
    preamble: PREAMBLE,
    examples: EXAMPLES,
    toolCalls: false,
    bindings: false,
  })
}
