/**
 * Extract the design lab's inline bilingual copy into a typed locale dictionary.
 *
 * The lab writes copy as `t('中文', 'English')` calls, `{ zh, en }` object literals, and two-string tuples typed
 * `Bi`. A page port needs those pairs as dictionary keys in a `locales.ts` that the `verify-client-ui-i18n` gate
 * accepts. `extractLabCopy` reads one source text and returns every pair with its source range. `renderLocales`
 * writes the dictionary module. `rewriteLabCalls` replaces each `t(zh, en)` call with `t('key')`, passing
 * template-literal substitutions as named parameters.
 *
 * Usage: `tsx scripts/extract-lab-i18n.ts --namespace home --out locales.ts [--rewrite] <file-or-directory>...`
 */

import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

/** One substituted value of a template-literal pair, in source order. */
export interface LabParam {
  /** Dictionary placeholder name derived from the expression. */
  readonly name: string
  /** Source text of the expression, kept for the rewritten call. */
  readonly expression: string
}

/** One bilingual pair found in lab source. */
export interface LabPair {
  /** Chinese text with `{name}` placeholders. */
  readonly zh: string
  /** English text with `{name}` placeholders. */
  readonly en: string
  /** Which lab form carried the pair. */
  readonly form: 'call' | 'object' | 'tuple'
  /** Substituted values, empty for plain literals. */
  readonly params: readonly LabParam[]
  /** Source offset where the pair starts. */
  readonly start: number
  /** Source offset after the pair. */
  readonly end: number
  /** One-based source line. */
  readonly line: number
}

/** A pair that cannot become one dictionary entry, with the reason. */
export interface LabSkip {
  /** One-based source line. */
  readonly line: number
  /** Why the pair was left in place. */
  readonly reason: string
}

/** Result of reading one source text. */
export interface LabExtraction {
  readonly pairs: readonly LabPair[]
  readonly skipped: readonly LabSkip[]
}

interface TextReading { readonly text: string; readonly params: readonly LabParam[] }
type Text = TextReading | { readonly reason: string }

const IDENTIFIER_NAME = /^[A-Za-z_$][\w$]*$/

/** Placeholder name for a substituted expression: its last identifier, or `p<n>`. */
function placeholderName(expression: ts.Expression, index: number): string {
  let node: ts.Expression = expression
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) node = node.expression
  if (ts.isIdentifier(node) && IDENTIFIER_NAME.test(node.text)) return node.text
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)) return node.name.text
  return `p${index + 1}`
}

/** Read a string literal, a no-substitution template, or a template with substitutions. */
function readText(node: ts.Expression, source: ts.SourceFile): Text {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { text: node.text, params: [] }
  if (!ts.isTemplateExpression(node)) return { reason: `expected a string, found ${ts.SyntaxKind[node.kind]}` }
  const params: LabParam[] = []
  let text = node.head.text
  for (const span of node.templateSpans) {
    let name = placeholderName(span.expression, params.length)
    if (params.some(known => known.name === name && known.expression !== span.expression.getText(source))) {
      name = `p${params.length + 1}`
    }
    params.push({ name, expression: span.expression.getText(source) })
    text += `{${name}}${span.literal.text}`
  }
  return { text, params }
}

/** Placeholder names of a pair, in the order they first appear. */
function placeholderNames(text: string): readonly string[] {
  return [...new Set([...text.matchAll(/\{([A-Za-z_$][\w$]*)\}/g)].map(match => match[1] as string))]
}

/** Combine the Chinese and English readings of one pair, or say why they cannot be one entry. */
function combine(zh: Text, en: Text): { readonly zh: string; readonly en: string; readonly params: readonly LabParam[] } | string {
  if ('reason' in zh) return zh.reason
  if ('reason' in en) return en.reason
  const zhNames = placeholderNames(zh.text)
  const enNames = placeholderNames(en.text)
  if (zhNames.length !== enNames.length || [...zhNames].sort().join() !== [...enNames].sort().join()) {
    return 'the two languages substitute different values'
  }
  const sameExpressions = zh.params.every((param, index) => en.params[index]?.expression === param.expression)
  if (zh.params.length === en.params.length && sameExpressions) return { zh: zh.text, en: en.text, params: zh.params }
  // The two languages order or repeat their substitutions differently: rename by expression and merge.
  const merged = new Map<string, LabParam>()
  for (const param of [...zh.params, ...en.params]) if (!merged.has(param.expression)) merged.set(param.expression, param)
  const rename = (text: TextReading): string => text.params.reduce(
    (current, param) => current.replaceAll(`{${param.name}}`, `{${(merged.get(param.expression) as LabParam).name}}`),
    text.text,
  )
  return { zh: rename(zh), en: rename(en), params: [...merged.values()] }
}

/**
 * Find every bilingual pair in one lab source text.
 * @param sourceText - TypeScript or TSX source.
 * @param fileName - name used only to pick the TS or TSX grammar.
 * @returns the pairs in source order and the pairs that were left in place with their reasons.
 */
export function extractLabCopy(sourceText: string, fileName = 'lab.tsx'): LabExtraction {
  const source = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true,
    fileName.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.TSX)
  const pairs: LabPair[] = []
  const skipped: LabSkip[] = []
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
  const add = (node: ts.Node, form: LabPair['form'], zh: ts.Expression, en: ts.Expression): void => {
    const joined = combine(readText(zh, source), readText(en, source))
    if (typeof joined === 'string') { skipped.push({ line: lineOf(node), reason: joined }); return }
    pairs.push({ ...joined, form, start: node.getStart(source), end: node.getEnd(), line: lineOf(node) })
  }
  const isBi = (node: ts.Node): boolean => {
    const parent = node.parent
    if (ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent)) {
      return ts.isTypeReferenceNode(parent.type) && parent.type.typeName.getText(source) === 'Bi'
    }
    return ts.isVariableDeclaration(parent) && parent.type !== undefined
      && ts.isTypeReferenceNode(parent.type) && parent.type.typeName.getText(source) === 'Bi'
  }
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't' && node.arguments.length === 2) {
      add(node, 'call', node.arguments[0] as ts.Expression, node.arguments[1] as ts.Expression)
      return
    }
    if (ts.isObjectLiteralExpression(node)) {
      const named = (name: string): ts.Expression | undefined => {
        const property = node.properties.find((candidate): candidate is ts.PropertyAssignment =>
          ts.isPropertyAssignment(candidate) && candidate.name.getText(source) === name)
        return property?.initializer
      }
      const zh = named('zh')
      const en = named('en')
      if (zh !== undefined && en !== undefined && node.properties.length === 2) {
        add(node, 'object', zh, en)
        return
      }
    }
    if (ts.isArrayLiteralExpression(node) && node.elements.length === 2 && isBi(node)) {
      add(node, 'tuple', node.elements[0] as ts.Expression, node.elements[1] as ts.Expression)
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { pairs, skipped }
}

/** One dictionary entry with the pairs that share it. */
export interface LabEntry {
  readonly key: string
  readonly zh: string
  readonly en: string
}

const MAX_KEY_WORDS = 5

/** Camel-case key stem from the English text; a Chinese-only or symbol-only text yields `copy`. */
function keyStem(en: string): string {
  const words = en.replace(/\{[^}]*\}/g, ' ').match(/[A-Za-z][A-Za-z0-9]*/g) ?? []
  const picked = words.slice(0, MAX_KEY_WORDS).map(word => word.toLowerCase())
  if (picked.length === 0) return 'copy'
  return picked.map((word, index) => index === 0 ? word : `${word.charAt(0).toUpperCase()}${word.slice(1)}`).join('')
}

/**
 * Assign one dictionary key to each distinct pair.
 * Equal pairs share a key. Pairs whose English text gives the same stem get a numeric suffix in first-seen order.
 * @param pairs - pairs from one or many sources, in the order they are met.
 * @returns the entries in first-seen order and a lookup from `zh` and `en` to the key.
 */
export function assignKeys(pairs: readonly Pick<LabPair, 'zh' | 'en'>[]): {
  readonly entries: readonly LabEntry[]
  readonly keyOf: (pair: Pick<LabPair, 'zh' | 'en'>) => string
} {
  const byPair = new Map<string, LabEntry>()
  const used = new Set<string>()
  const identity = (pair: Pick<LabPair, 'zh' | 'en'>): string => JSON.stringify([pair.zh, pair.en])
  for (const pair of pairs) {
    if (byPair.has(identity(pair))) continue
    const stem = keyStem(pair.en)
    let key = stem
    for (let n = 2; used.has(key); n += 1) key = `${stem}${n}`
    used.add(key)
    byPair.set(identity(pair), { key, zh: pair.zh, en: pair.en })
  }
  return { entries: [...byPair.values()], keyOf: pair => (byPair.get(identity(pair)) as LabEntry).key }
}

const quote = (text: string): string => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\n', '\\n')}'`

/**
 * Render a `locales.ts` module in the product's dictionary form.
 * @param namespace - dictionary namespace, such as `home`.
 * @param entries - entries from {@link assignKeys}.
 * @returns the module source, ending in one newline.
 */
export function renderLocales(namespace: string, entries: readonly LabEntry[]): string {
  const pascal = namespace.replace(/(?:^|[-_.])([a-z])/g, (_all, letter: string) => letter.toUpperCase())
  const body = (language: 'zh' | 'en'): string => entries.map(entry => `  ${quote(entry.key)}: ${quote(entry[language])},`).join('\n')
  return [
    `/** \`${namespace}\` dictionaries extracted from the design lab. */`,
    '',
    '/** Locale namespace of this page. */',
    `export const NS = ${quote(namespace)}`,
    '',
    '/** Simplified Chinese dictionary and key source. */',
    'export const zh = {',
    body('zh'),
    '} satisfies Record<string, string>',
    '',
    `/** Keys of the \`${namespace}\` namespace. */`,
    `export type ${pascal}Key = keyof typeof zh`,
    '',
    '/** English dictionary, checked complete against the Chinese key set. */',
    'export const en = {',
    body('en'),
    `} satisfies Record<${pascal}Key, string>`,
    '',
  ].join('\n')
}

/**
 * Replace each `t(zh, en)` call with a keyed call.
 * Object and tuple pairs stay in place because their consumers differ by page; they appear in the dictionary only.
 * @param sourceText - the source the pairs came from.
 * @param pairs - pairs extracted from `sourceText`.
 * @param keyOf - lookup from {@link assignKeys}.
 * @returns the rewritten source.
 */
export function rewriteLabCalls(sourceText: string, pairs: readonly LabPair[], keyOf: (pair: LabPair) => string): string {
  let result = sourceText
  for (const pair of [...pairs].filter(candidate => candidate.form === 'call').sort((a, b) => b.start - a.start)) {
    const parameters = pair.params.length === 0 ? '' : `, { ${pair.params.map(param => param.name === param.expression ? param.name : `${param.name}: ${param.expression}`).join(', ')} }`
    result = `${result.slice(0, pair.start)}t(${quote(keyOf(pair))}${parameters})${result.slice(pair.end)}`
  }
  return result
}

/** Collect `.ts` and `.tsx` files under each path, skipping tests and declaration files. */
export function collectSources(paths: readonly string[]): readonly string[] {
  const files: string[] = []
  const walk = (path: string): void => {
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path).sort()) walk(join(path, name))
    } else if (/\.tsx?$/.test(path) && !/\.(?:spec|test)\.tsx?$/.test(path) && !path.endsWith('.d.ts')) files.push(path)
  }
  for (const path of paths) walk(path)
  return files
}

interface Options {
  readonly namespace: string
  readonly out: string
  readonly rewrite: boolean
  readonly paths: readonly string[]
}

/** Parse the command line. @param argv - arguments after the script name. @returns options, or a usage message. */
export function parseArguments(argv: readonly string[]): Options | string {
  let namespace: string | undefined
  let out: string | undefined
  let rewrite = false
  const paths: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] as string
    if (argument === '--namespace') namespace = argv[++index]
    else if (argument === '--out') out = argv[++index]
    else if (argument === '--rewrite') rewrite = true
    else if (argument.startsWith('--')) return `unknown option ${argument}`
    else paths.push(argument)
  }
  if (namespace === undefined || !/^[a-z][a-z0-9]*(?:[-.][a-z0-9]+)*$/.test(namespace)) return '--namespace <name> is required (lowercase, dot or dash separated)'
  if (out === undefined) return '--out <locales.ts> is required'
  if (paths.length === 0) return 'at least one source file or directory is required'
  return { namespace, out, rewrite, paths }
}

/**
 * Run the codemod.
 * @param argv - arguments after the script name.
 * @returns the process exit code and the report lines.
 */
export function run(argv: readonly string[]): { readonly code: number; readonly lines: readonly string[] } {
  const options = parseArguments(argv)
  if (typeof options === 'string') return { code: 2, lines: [options] }
  const sources = collectSources(options.paths.map(path => resolve(path)))
  const found = sources.map(file => ({ file, text: readFileSync(file, 'utf8') }))
    .map(source => ({ ...source, ...extractLabCopy(source.text, source.file) }))
  const { entries, keyOf } = assignKeys(found.flatMap(source => source.pairs))
  mkdirSync(dirname(resolve(options.out)), { recursive: true })
  writeFileSync(resolve(options.out), renderLocales(options.namespace, entries))
  const lines = [`${entries.length} entries from ${found.reduce((count, source) => count + source.pairs.length, 0)} pairs in ${sources.length} files -> ${options.out}`]
  for (const source of found) {
    for (const skip of source.skipped) lines.push(`skipped ${source.file}:${skip.line}: ${skip.reason}`)
    if (options.rewrite && source.pairs.some(pair => pair.form === 'call')) {
      writeFileSync(source.file, rewriteLabCalls(source.text, source.pairs, keyOf))
    }
  }
  return { code: 0, lines }
}

/* v8 ignore start -- direct invocation; `run` carries the behavior and is covered through its spec. */
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = run(process.argv.slice(2))
  for (const line of result.lines) console.log(line)
  process.exitCode = result.code
}
/* v8 ignore stop */
