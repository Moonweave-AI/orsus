/**
 * `latex-claim-consistency` verifier: parses a manuscript syntax tree and fails on a literal number in a table or
 * headline claim that does not come from a generated macro, and on a generated macro whose claim is missing,
 * retracted, contradicted, or unverified in the evidence ledger.
 * @module @moonweaveai/cantilune-experimental-verify/builtins/latex-claims
 */

import { ClaimId, type EvidenceService } from '@moonweaveai/cantilune-experimental-evidence'
import type * as Ast from '@unified-latex/unified-latex-types'
import { parse } from '@unified-latex/unified-latex-util-parse'
import { z } from 'zod'
import type { VerifierSettings } from '../settings.ts'
import type { Verdict, Verifier } from '../types.ts'
import { FindingCollector, deterministicVerdict, loadText, textInput } from './common.ts'

/** Artifact of the `latex-claim-consistency` verifier. */
export const latexClaimsSchema = z.object({
  /** Manuscript sources whose tables and headline claims are checked. */
  files: z.tuple([textInput], textInput),
  /** Generated macro files; their definitions name the macros whose numbers come from data, and their own literals are not checked. */
  generated: z.array(textInput).default([]),
  /** Evidence claim behind each generated macro, by macro name without the backslash. */
  claims: z.record(z.string().min(1), z.string().min(1)).default({}),
}).strict()

/** Validated artifact of the `latex-claim-consistency` verifier. */
export type LatexClaimsArtifact = z.infer<typeof latexClaimsSchema>

type Scope = 'plain' | 'table' | 'headline'

/** Commands that define a macro; the name is the first argument that holds one macro. */
const DEFINING_COMMANDS: ReadonlySet<string> = new Set(['newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand'])
/** Commands that define the macro named by the next node. */
const PRIMITIVE_DEFINITIONS: ReadonlySet<string> = new Set(['def', 'gdef', 'edef', 'xdef'])

/** Arguments of content commands that hold typeset text; other commands' arguments are not scanned for literals. */
const CONTENT_ARGUMENTS: Readonly<Record<string, 'all' | readonly number[]>> = {
  textbf: 'all',
  textit: 'all',
  textsc: 'all',
  textsf: 'all',
  texttt: 'all',
  textrm: 'all',
  emph: 'all',
  underline: 'all',
  mathbf: 'all',
  mathrm: 'all',
  mathit: 'all',
  text: 'all',
  mbox: 'all',
  multicolumn: [2],
  multirow: [2],
}

const NUMBER = /(?<![A-Za-z_\d.])\d+(?:[.,]\d+)*(?![A-Za-z_])/g

/**
 * Arguments of a macro or environment.
 * @param node - parsed macro or environment.
 * @returns its arguments, empty when it has none.
 */
export function argsOf(node: Ast.Macro | Ast.Environment): readonly Ast.Argument[] {
  return node.args ?? []
}

/**
 * One-based source line where a node starts.
 * @param node - parsed node.
 * @returns the line, or `0` for a node the parser did not locate.
 */
export function lineOf(node: Ast.Node): number {
  return node.position?.start.line ?? 0
}

function childNodes(node: Ast.Node): readonly Ast.Node[] {
  switch (node.type) {
    case 'environment':
    case 'mathenv':
    case 'inlinemath':
    case 'displaymath':
    case 'group':
      return node.content
    default:
      return []
  }
}

/** Every node below `nodes` in document order, including macro arguments and environment arguments. */
function* descendants(nodes: readonly Ast.Node[]): Generator<Ast.Node> {
  for (const node of nodes) {
    yield node
    yield* descendants(childNodes(node))
    if (node.type === 'macro' || node.type === 'environment' || node.type === 'mathenv') {
      for (const arg of argsOf(node)) yield* descendants(arg.content)
    }
  }
}

function macroNameOf(nodes: readonly Ast.Node[]): string | undefined {
  const [only, ...rest] = nodes
  return only?.type === 'macro' && rest.length === 0 ? only.content : undefined
}

/** Name of the macro the node after `index` defines, as `\\def\\x` or `\\DeclareRobustCommand{\\x}` leave it in the tree. */
function nextMacroName(nodes: readonly Ast.Node[], index: number): string | undefined {
  const next = nodes.slice(index + 1).find(node => node.type !== 'whitespace')
  if (next?.type === 'macro') return next.content
  return next?.type === 'group' ? macroNameOf(next.content) : undefined
}

/**
 * Names of the macros a generated file defines.
 * @param root - parsed generated file.
 * @returns macro names without the backslash.
 */
export function definedMacros(root: Ast.Root): ReadonlySet<string> {
  const names = new Set<string>()
  const visit = (nodes: readonly Ast.Node[]): void => {
    nodes.forEach((node, index) => {
      if (node.type === 'macro' && (DEFINING_COMMANDS.has(node.content) || PRIMITIVE_DEFINITIONS.has(node.content))) {
        const args = argsOf(node)
        const name = args.length === 0
          ? nextMacroName(nodes, index)
          : args.map(arg => macroNameOf(arg.content)).find(found => found !== undefined)
        if (name !== undefined) names.add(name)
      }
      visit(childNodes(node))
    })
  }
  visit(root.content)
  return names
}

interface Segment {
  readonly start: number
  readonly line: number
}

/** Collects the typeset text of one table or headline region and reports its literal numbers. */
class LiteralScanner {
  private text = ''
  private segments: Segment[] = []

  constructor(
    private readonly label: string,
    private readonly settings: VerifierSettings,
    private readonly findings: FindingCollector,
  ) {}

  scan(nodes: readonly Ast.Node[], scope: Scope): void {
    for (const node of nodes) this.visit(node, scope)
    this.flush(scope)
  }

  private visit(node: Ast.Node, scope: Scope): void {
    const line = lineOf(node)
    switch (node.type) {
      case 'string':
        if (scope !== 'plain') this.append(node.content, line)
        break
      case 'whitespace':
      case 'parbreak':
        this.append(' ', line)
        break
      case 'macro': {
        this.append(' ', line)
        const wanted = CONTENT_ARGUMENTS[node.content]
        if (wanted !== undefined && scope !== 'plain') {
          argsOf(node).forEach((arg, index) => {
            if (wanted === 'all' || wanted.includes(index)) for (const child of arg.content) this.visit(child, scope)
          })
        } else if (scope === 'plain') {
          for (const arg of argsOf(node)) for (const child of arg.content) this.visit(child, scope)
        }
        break
      }
      case 'environment':
      case 'mathenv': {
        this.flush(scope)
        const inner = this.scopeOf(node.env, scope)
        for (const child of node.content) this.visit(child, inner)
        this.flush(inner)
        break
      }
      case 'inlinemath':
      case 'displaymath':
      case 'group':
        for (const child of node.content) this.visit(child, scope)
        break
      default:
        break
    }
  }

  private scopeOf(env: string, scope: Scope): Scope {
    if (this.settings.tableEnvironments.includes(env)) return 'table'
    if (scope !== 'table' && this.settings.headlineEnvironments.includes(env)) return 'headline'
    return scope
  }

  private append(text: string, line: number): void {
    this.segments.push({ start: this.text.length, line })
    this.text += text
  }

  private flush(scope: Scope): void {
    const text = this.text
    const segments = this.segments
    this.text = ''
    this.segments = []
    if (scope === 'plain') return
    for (const match of text.matchAll(NUMBER)) {
      if (this.settings.exemptLiterals.includes(match[0])) continue
      let line = 0
      for (const segment of segments) {
        if (segment.start > match.index) break
        line = segment.line
      }
      this.findings.add({
        code: 'LITERAL_NUMBER',
        message: `literal number ${match[0]} in ${scope === 'table' ? 'a table' : 'a headline claim'} does not come from a generated macro`,
        location: `${this.label}:${line}`,
      })
    }
  }
}

function checkMacroClaim(
  name: string,
  location: string,
  claims: Readonly<Record<string, string>>,
  evidence: EvidenceService,
  settings: VerifierSettings,
  findings: FindingCollector,
): void {
  const id = claims[name]
  if (id === undefined) {
    findings.add({ code: 'MACRO_UNLINKED', message: `generated macro \\${name} has no claim in the evidence ledger`, location })
    return
  }
  const claim = evidence.getClaim(ClaimId(id))
  if (claim === undefined) findings.add({ code: 'MACRO_CLAIM_MISSING', message: `the claim behind \\${name} is not in the evidence ledger`, location })
  else if (claim.status === 'retracted') findings.add({ code: 'MACRO_RETRACTED', message: `the claim behind \\${name} is retracted`, location })
  else if (claim.status === 'contradicted') findings.add({ code: 'MACRO_CONTRADICTED', message: `the claim behind \\${name} is contradicted`, location })
  else if (claim.status === 'unverified' && !settings.allowUnverifiedMacros) findings.add({ code: 'MACRO_UNVERIFIED', message: `the claim behind \\${name} is not verified`, location })
}

/** The `latex-claim-consistency` verifier. */
export const latexClaimsVerifier: Verifier<LatexClaimsArtifact> = {
  schema: latexClaimsSchema,
  async run(artifact, runtime): Promise<Verdict> {
    const [primary, ...others] = artifact.files
    const first = await loadText(primary, runtime)
    const files = [first, ...await Promise.all(others.map(file => loadText(file, runtime)))]
    const generated = await Promise.all(artifact.generated.map(file => loadText(file, runtime)))
    const names = new Set(Object.keys(artifact.claims))
    for (const file of generated) for (const name of definedMacros(parse(file.text))) names.add(name)
    const findings = new FindingCollector(runtime.settings.maxFindings)
    for (const file of files) {
      const root = parse(file.text)
      for (const node of descendants(root.content)) {
        if (node.type === 'macro' && names.has(node.content)) {
          checkMacroClaim(node.content, `${file.label}:${lineOf(node)}`, artifact.claims, runtime.evidence, runtime.settings, findings)
        }
      }
      new LiteralScanner(file.label, runtime.settings, findings).scan(root.content, 'plain')
    }
    return deterministicVerdict(findings, { label: first.label, content: files.map(file => file.text).join('\n') })
  },
}
