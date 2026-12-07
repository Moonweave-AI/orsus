/**
 * Parsers that turn each renderer's real error output into a source location.
 * Each parser reads only the renderer's stderr and stdout plus the source it was given;
 * a parser that finds no diagnostic returns `undefined` so the caller reports a generic failure.
 * @module @moonweaveai/cantilune-experimental-render/diagnostics
 */

import type { RenderKind } from './types.ts'

/** Diagnostic recovered from renderer output. */
export interface RenderDiagnostic {
  /** Renderer message with location prefixes removed, one line. */
  readonly message: string
  /** 1-based source line. */
  readonly line?: number | undefined
  /** 1-based source column. */
  readonly column?: number | undefined
}

/** Renderer output and source handed to a parser. */
export interface DiagnosticInput {
  /** Collected stderr of the failing step. */
  readonly stderr: string
  /** Collected stdout of the failing step; some renderers print diagnostics there. */
  readonly stdout: string
  /** Source text, split by the caller into lines when a parser needs a column. */
  readonly source: string
  /** File name of the source inside the execution world; used to pick the user's frame in tracebacks. */
  readonly sourceName: string
}

type Parser = (input: DiagnosticInput) => RenderDiagnostic | undefined

const MESSAGE_LIMIT = 300

function oneLine(text: string): string {
  const collapsed = text.replace(/\s+/gu, ' ').trim()
  return collapsed.length > MESSAGE_LIMIT ? `${collapsed.slice(0, MESSAGE_LIMIT - 1)}…` : collapsed
}

/** Text of one capture group; an optional group that did not take part reads as an empty string. */
function cap(match: RegExpExecArray, index: number): string {
  return match[index] ?? ''
}

function sourceLine(source: string, line: number): string {
  return source.split(/\r?\n/u)[line - 1] ?? ''
}

/** Convert a 0-based character offset in `source` to a 1-based line and column. */
function positionOfOffset(source: string, offset: number): { line: number; column: number } {
  const lines = source.slice(0, offset).split(/\r?\n/u)
  return { line: lines.length, column: (lines.at(-1) as string).length + 1 }
}

/** Column of the first occurrence of `token` on a source line, when the renderer names only a token. */
function columnOfToken(source: string, line: number, token: string): number | undefined {
  const index = token === '' ? -1 : sourceLine(source, line).indexOf(token)
  return index < 0 ? undefined : index + 1
}

/** Parse V8 `JSON.parse` messages: `(line L column C)` in Node 22 and later, `position N` before. */
function parseJsonError(input: DiagnosticInput): RenderDiagnostic | undefined {
  const head = /^(?:[A-Za-z]*Error: )?(.*(?:JSON|not valid).*)$/mu.exec(input.stderr)
  if (head === null) return undefined
  const text = cap(head, 1)
  const located = /\(line (\d+) column (\d+)\)/u.exec(text)
  if (located !== null) {
    return { message: oneLine(text.replace(/\s*\(line \d+ column \d+\)/u, '')), line: Number(cap(located, 1)), column: Number(cap(located, 2)) }
  }
  const offset = /position (\d+)/u.exec(text)
  if (offset !== null) return { message: oneLine(text), ...positionOfOffset(input.source, Number(cap(offset, 1))) }
  return { message: oneLine(text) }
}

/**
 * Mermaid prints `Parse error on line N:`, the text around the failure with newlines removed,
 * and a dash ruler ending in `^` under the failure; newer diagrams print `Lexer error on line N, column C`.
 */
function parseMermaid(input: DiagnosticInput): RenderDiagnostic | undefined {
  const lexer = /(?:Lexer|Parser) error on line (\d+), column (\d+): ?([^\n]*)/iu.exec(input.stderr)
  if (lexer !== null) return { message: oneLine(cap(lexer, 3)), line: Number(cap(lexer, 1)), column: Number(cap(lexer, 2)) }
  const jison = /(?:Parse|Lexical) error on line (\d+)[.:]?[^\n]*\n([^\n]*)\n(-*)\^\n?([^\n]*)/u.exec(input.stderr)
  if (jison === null) return undefined
  const line = Number(cap(jison, 1))
  const context = cap(jison, 2)
  const ruler = cap(jison, 3).length
  const past = context.slice(0, ruler).replace(/\s+/gu, '').replace(/^\.\.\./u, '')
  const upcoming = context.slice(ruler)
  const text = sourceLine(input.source, line)
  const compactLine = text.replace(/\s+/gu, '')
  const upcomingAt = upcoming === '' ? -1 : text.indexOf(upcoming)
  let column: number | undefined
  if (upcomingAt >= 0) column = upcomingAt + 1
  // With nothing after the caret, the failure is at the end of the line when the line closes the text printed before it.
  else if (upcoming === '' && compactLine !== '' && past.endsWith(compactLine)) column = text.trimEnd().length + 1
  return { message: oneLine(cap(jison, 4)), line, column }
}

/** Graphviz prints `Error: <file>: syntax error in line N near 'token'`. */
function parseGraphviz(input: DiagnosticInput): RenderDiagnostic | undefined {
  const match = /^Error: [^\n]*?: (syntax error in line (\d+)(?: near '([^']*)')?[^\n]*)$/mu.exec(input.stderr)
  if (match === null) return undefined
  const line = Number(cap(match, 2))
  return { message: oneLine(cap(match, 1)), line, column: columnOfToken(input.source, line, cap(match, 3)) }
}

/** D2 prints `err: failed to compile: <file>:LINE:COL: message`. */
function parseD2(input: DiagnosticInput): RenderDiagnostic | undefined {
  const match = /\.d2:(\d+):(\d+):\s*([^\n]*)/u.exec(input.stderr)
  if (match === null) return undefined
  return { message: oneLine(cap(match, 3)), line: Number(cap(match, 1)), column: Number(cap(match, 2)) }
}

/** WaveDrom parses its input as JSON5 and prints `JSON5: message at LINE:COL`. */
function parseWavedrom(input: DiagnosticInput): RenderDiagnostic | undefined {
  const match = /JSON5: ([^\n]*?) at (\d+):(\d+)/u.exec(input.stderr)
  if (match === null) return parseJsonError(input)
  return { message: oneLine(cap(match, 1)), line: Number(cap(match, 2)), column: Number(cap(match, 3)) }
}

/** librsvg prints `XML parse error: ... on line N column C of data: message`. */
function parseSvg(input: DiagnosticInput): RenderDiagnostic | undefined {
  const match = /on line (\d+) column (\d+) of data: ([^\n]*)/u.exec(input.stderr)
  if (match === null) return undefined
  return { message: oneLine(cap(match, 3)), line: Number(cap(match, 1)), column: Number(cap(match, 2)) }
}

/** Tectonic prints `error: <file>.tex:LINE: message`; TeX logs print `! message` then `l.LINE context`. */
function parseLatex(input: DiagnosticInput): RenderDiagnostic | undefined {
  const tectonic = /^error: [^\n]*?\.tex:(\d+): ([^\n]*)$/mu.exec(input.stderr)
  if (tectonic !== null) return { message: oneLine(cap(tectonic, 2)), line: Number(cap(tectonic, 1)) }
  const tex = /^! ([^\n]*)\n(?:[^\n]*\n)*?l\.(\d+) /mu.exec(`${input.stderr}\n${input.stdout}`)
  if (tex !== null) return { message: oneLine(cap(tex, 1)), line: Number(cap(tex, 2)) }
  return undefined
}

/**
 * Python prints `File "<path>", line N` for each frame. The last frame inside the user's script is the
 * location; for a SyntaxError the next lines are the source text and a caret ruler, from which the column follows.
 */
function parsePython(input: DiagnosticInput): RenderDiagnostic | undefined {
  const lines = input.stderr.split('\n')
  const frame = lines.findLastIndex(text => text.includes(input.sourceName) && /^\s*File "[^"]*", line \d+/u.test(text))
  if (frame < 0) return undefined
  const line = Number(/, line (\d+)/u.exec(lines[frame] as string)?.[1])
  const last = lines.findLast(text => /^[A-Za-z_][\w.]*(?:Error|Exception|Warning|Exit|Interrupt)\b/u.test(text))
  const message = oneLine(last ?? 'error')
  const printed = lines[frame + 1] ?? ''
  const ruler = lines[frame + 2] ?? ''
  if (!/^\s+\S/u.test(printed) || !/^\s*\^+\s*$/u.test(ruler)) return { message, line }
  // Python prints the source line with its indentation replaced by four spaces and aligns the caret to that text.
  const original = sourceLine(input.source, line)
  return { message, line, column: original.length - original.trimStart().length + ruler.indexOf('^') - 4 + 1 }
}

const PARSERS: Readonly<Record<RenderKind, Parser>> = {
  'mermaid': parseMermaid,
  'graphviz': parseGraphviz,
  'd2': parseD2,
  'vega-lite': parseJsonError,
  'wavedrom': parseWavedrom,
  'svg': parseSvg,
  'html': () => undefined,
  'latex': parseLatex,
  'pdf-page': () => undefined,
  'excalidraw': parseJsonError,
  'matplotlib': parsePython,
  'plotly': parsePython,
}

/**
 * Recover the diagnostic a renderer printed for a rejected source.
 * @param kind - source language that selects the parser.
 * @param input - collected renderer output and the source it read.
 * @returns the diagnostic with a location when the renderer named one, or `undefined` when its output holds no recognizable diagnostic.
 */
export function parseRenderDiagnostic(kind: RenderKind, input: DiagnosticInput): RenderDiagnostic | undefined {
  return PARSERS[kind](input)
}

/**
 * Bound a source line for display next to an error.
 * @param source - full source text.
 * @param line - 1-based line.
 * @returns the line without trailing whitespace, cut at 200 characters, or `undefined` when it is blank or out of range.
 */
export function excerptOfLine(source: string, line: number): string | undefined {
  const text = sourceLine(source, line).trimEnd()
  if (text.trim() === '') return undefined
  return text.length > 200 ? `${text.slice(0, 199)}…` : text
}
