/**
 * Splits a shell command into its parts and each part into words, with respect for quotes.
 * @module @moonweaveai/orsus-experimental-autonomy/shell-split
 */

/** One command between two separators. */
export interface ShellPart {
  readonly raw: string
  /** Whether its output is the input of the next part. */
  readonly pipedToNext: boolean
  /** Whether the next part runs only after this one succeeded. */
  readonly conditional: boolean
  /** The `( … )` groups that hold it, outermost first; a group keeps its directory changes to itself. */
  readonly groups: readonly number[]
}

/** Quote and escape state carried from one shell character to the next. */
interface ShellQuoting {
  inSingle: boolean
  inDouble: boolean
  escaped: boolean
}

/** What one shell character does to the quoting; `plain` leaves it unchanged and is interpreted by the caller. */
type ShellCharRole = 'escaped' | 'backslash' | 'quote' | 'plain'

function advanceShellQuoting(quoting: ShellQuoting, ch: string): ShellCharRole {
  if (quoting.escaped) {
    quoting.escaped = false
    return 'escaped'
  }
  if (ch === '\\' && !quoting.inSingle) {
    quoting.escaped = true
    return 'backslash'
  }
  if (ch === '\'' && !quoting.inDouble) {
    quoting.inSingle = !quoting.inSingle
    return 'quote'
  }
  if (ch === '"' && !quoting.inSingle) {
    quoting.inDouble = !quoting.inDouble
    return 'quote'
  }
  return 'plain'
}

/** Scan an arithmetic expansion body `$((...))` for genuine nested `$(...)` or backtick command substitutions. */
function extractNestedCommandSubstitutions(body: string, subshells: string[]): void {
  const quoting: ShellQuoting = { inSingle: false, inDouble: false, escaped: false }
  for (let i = 0; i < body.length; i += 1) {
    const ch = body.charAt(i)
    const next = body[i + 1]
    if (advanceShellQuoting(quoting, ch) !== 'plain') continue
    if (!quoting.inSingle && ch === '$' && next === '(') {
      if (body[i + 2] === '(') {
        const nestedArith = extractBalancedParens(body, i + 2)
        if (nestedArith !== undefined) {
          extractNestedCommandSubstitutions(nestedArith.body.slice(1, -1), subshells)
          i = nestedArith.endIndex
          continue
        }
      }
      const extracted = extractBalancedParens(body, i + 2)
      if (extracted !== undefined) {
        if (extracted.body.trim().length > 0) subshells.push(extracted.body.trim())
        i = extracted.endIndex
        continue
      }
    }
    if (!quoting.inSingle && ch === '`') {
      const extracted = extractBackticks(body, i + 1)
      if (extracted !== undefined) {
        if (extracted.body.trim().length > 0) subshells.push(extracted.body.trim())
        i = extracted.endIndex
      }
    }
  }
}

/**
 * Split a command at `&&`, `||`, `;`, `|`, `&`, and line ends, and collect the commands inside `$(...)`, backticks, and `<(...)`.
 * @param command - command text.
 * @returns the parts in order and the nested commands.
 */
export function splitShellCommand(command: string): {
  readonly segments: readonly ShellPart[]
  readonly subshells: readonly string[]
} {
  const segments: ShellPart[] = []
  const subshells: string[] = []
  let current = ''
  const quoting: ShellQuoting = { inSingle: false, inDouble: false, escaped: false }
  let groups: readonly number[] = []
  let opened = 0
  let groupsOfPart: readonly number[] = groups
  let groupBraceDepth = 0

  const flush = (pipedToNext: boolean, conditional = false): void => {
    const trimmed = current.trim()
    if (trimmed.length > 0) segments.push({ raw: trimmed, pipedToNext, conditional, groups: groupsOfPart })
    current = ''
    groupsOfPart = groups
  }

  for (let i = 0; i < command.length; i += 1) {
    const ch = command.charAt(i)
    const next = command[i + 1]

    if (advanceShellQuoting(quoting, ch) !== 'plain') {
      current += ch
      continue
    }

    // Extract $(...) command substitutions outside single quotes, skipping arithmetic expansion `$((...))`.
    if (!quoting.inSingle && ch === '$' && next === '(') {
      if (command[i + 2] === '(') {
        const arith = extractBalancedParens(command, i + 2)
        if (arith !== undefined) {
          extractNestedCommandSubstitutions(arith.body.slice(1, -1), subshells)
          current += `$(${arith.body})`
          i = arith.endIndex
          continue
        }
      }
      const extracted = extractBalancedParens(command, i + 2)
      if (extracted !== undefined) {
        if (extracted.body.trim().length > 0) subshells.push(extracted.body.trim())
        current += `$(${extracted.body})`
        i = extracted.endIndex
        continue
      }
    }

    // Extract <(...) and >(...) process substitutions outside quotes.
    if (!quoting.inSingle && !quoting.inDouble && (ch === '<' || ch === '>') && next === '(') {
      const extracted = extractBalancedParens(command, i + 2)
      if (extracted !== undefined) {
        if (extracted.body.trim().length > 0) subshells.push(extracted.body.trim())
        current += `${ch}(${extracted.body})`
        i = extracted.endIndex
        continue
      }
    }

    // Extract backtick command substitutions outside single quotes.
    if (!quoting.inSingle && ch === '`') {
      const extracted = extractBackticks(command, i + 1)
      if (extracted !== undefined) {
        if (extracted.body.trim().length > 0) subshells.push(extracted.body.trim())
        current += `\`${extracted.body}\``
        i = extracted.endIndex
        continue
      }
    }

    // A comment runs to the end of the line; a quote inside it must not hide the lines below.
    if (!quoting.inSingle && !quoting.inDouble && ch === '#' && /^$|[\s;&|(]/u.test(command.charAt(i - 1))) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i += 1
      continue
    }

    // Strip bare grouping parentheses `(...)` and compound command braces `{ ...; }` outside quotes.
    if (!quoting.inSingle && !quoting.inDouble) {
      if (ch === '(' && current.trim().length === 0) {
        opened += 1
        groups = [...groups, opened]
        groupsOfPart = groups
        continue
      }
      if (ch === ')' && groups.length > 0) {
        groups = groups.slice(0, -1)
        if (current.trim().length === 0) groupsOfPart = groups
        continue
      }
      if (ch === '{' && current.trim().length === 0 && (next === undefined || /[\s;(]/u.test(next))) {
        groupBraceDepth += 1
        continue
      }
      if (ch === '}' && groupBraceDepth > 0 && (current.trim().length === 0 || /[\s;)]/u.test(command.charAt(i - 1)))) {
        groupBraceDepth -= 1
        continue
      }
      if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
        flush(false, ch === '&')
        i += 1
        continue
      }
      if (ch === '|' && next === '&') {
        flush(true)
        i += 1
        continue
      }
      if (ch === '|') {
        flush(true)
        continue
      }
      if (ch === ';' || ch === '\n') {
        flush(false)
        continue
      }
      if (ch === '&' && !/[<>]/u.test(command.charAt(i - 1)) && next !== '>') {
        flush(false)
        continue
      }
    }

    current += ch
  }
  flush(false)
  return { segments, subshells }
}

/** Read balanced parentheses starting immediately after `(` while respecting quotes. */
function extractBalancedParens(text: string, start: number): { readonly body: string; readonly endIndex: number } | undefined {
  let depth = 1
  const quoting: ShellQuoting = { inSingle: false, inDouble: false, escaped: false }
  for (let i = start; i < text.length; i += 1) {
    const ch = text.charAt(i)
    if (advanceShellQuoting(quoting, ch) !== 'plain') continue
    if (!quoting.inSingle && !quoting.inDouble) {
      if (ch === '(') depth += 1
      else if (ch === ')') {
        depth -= 1
        if (depth === 0) return { body: text.slice(start, i), endIndex: i }
      }
    }
  }
  return undefined
}

/** Read the text up to the closing backtick, without its escapes. */
function extractBackticks(text: string, start: number): { readonly body: string; readonly endIndex: number } | undefined {
  let body = ''
  for (let i = start; i < text.length; i += 1) {
    const ch = text.charAt(i)
    if (ch === '`') return { body, endIndex: i }
    if (ch === '\\') i += 1
    body += text.charAt(i)
  }
  return undefined
}

/** Words and redirections of one part of a command. */
export interface ShellWords {
  readonly tokens: readonly string[]
  /** Files that the part writes with `>`. */
  readonly outputRedirects: readonly string[]
  /** Files that the part reads with `<`. */
  readonly inputRedirects: readonly string[]
  /** Text given with `<<<`. */
  readonly hereStrings: readonly string[]
}

/**
 * Split one part of a command into words and redirections.
 * @param segment - part of a command, as {@link splitShellCommand} returns it.
 * @returns the words without quotes and the redirected files.
 */
export function tokenizeShellSegment(segment: string): ShellWords {
  const tokens: string[] = []
  const words = { tokens, outputRedirects: [] as string[], inputRedirects: [] as string[], hereStrings: [] as string[] }
  const quoting: ShellQuoting = { inSingle: false, inDouble: false, escaped: false }
  let current = ''
  let quoted = false
  let target = tokens

  const push = (): void => {
    if (current.length > 0 || quoted) {
      target.push(current)
      target = tokens
    }
    current = ''
    quoted = false
  }

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment.charAt(i)
    const next = segment[i + 1]
    const role = advanceShellQuoting(quoting, ch)
    if (role !== 'plain') {
      if (role === 'escaped') current += ch
      if (role === 'quote') quoted = true
      continue
    }
    if (quoting.inSingle || quoting.inDouble) {
      current += ch
      continue
    }
    if (/\s/u.test(ch)) {
      push()
      continue
    }
    // `$(...)` is one word, and so is the command inside `<(...)` and `>(...)`.
    if ((ch === '$' || ch === '<' || ch === '>') && next === '(') {
      const extracted = extractBalancedParens(segment, i + 2)
      if (extracted !== undefined) {
        current += segment.slice(i, extracted.endIndex + 1)
        i = extracted.endIndex
        continue
      }
    }
    if (ch === '>') {
      // A number or `&` before the arrow names the stream.
      if (/^(?:\d+|&)$/u.test(current)) current = ''
      else push()
      if (next === '&') {
        const stream = /^&(?:\d+-?|-)(?=\s|$)/u.exec(segment.slice(i + 1))
        if (stream !== null) {
          i += stream[0].length
          continue
        }
        i += 1
      } else if (next === '>' || next === '|') {
        i += 1
      }
      target = words.outputRedirects
      continue
    }
    if (ch === '<') {
      if (/^\d+$/u.test(current)) current = ''
      else push()
      const arrows = /^<{0,3}/u.exec(segment.slice(i))?.[0].length ?? 1
      i += arrows - 1
      if (segment[i + 1] === '&' || segment[i + 1] === '>') i += 1
      // The word after `<<` ends a here-document and names no file.
      target = arrows === 3 ? words.hereStrings : arrows === 2 ? [] : segment[i] === '>' ? words.outputRedirects : words.inputRedirects
      continue
    }
    current += ch
  }
  push()
  return words
}
