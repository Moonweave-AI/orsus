/**
 * Bounds what one program can expand to, before the language's parser or renderer touches it. Both inline every use of
 * a name, so a few lines that reuse names expand exponentially, and `@Each` multiplies its template while drawing.
 */

import { autoClose, parseExpression, split, tokenize, type ASTNode } from '@openuidev/lang-core'
import { LIMITS } from '../schema.ts'

/** A statement of the program may expand to this much and no more. */
const TOO_LARGE = LIMITS.expanded + 1
/** Longest chain of names and nested values followed; a deeper program is refused. */
const MAX_CHAIN = 400
/** Calls that multiply their arguments or bring in values not written in the program. The prompt teaches none. */
const REFUSED_CALLS: ReadonlySet<string> = new Set(['Each', 'Query', 'Mutation'])

/** Line comments removed the way the parser removes them, `//` and `#` outside strings, and the string left open. */
function withoutComments(source: string): { readonly text: string; readonly quote: string } {
  let quote = ''
  const text = source.split('\n').map((line) => {
    for (let at = 0; at < line.length; at += 1) {
      const char = line[at] as string
      if (quote !== '') {
        if (char === '\\') at += 1
        else if (char === quote) quote = ''
      } else if (char === '"' || char === "'") quote = char
      else if (char === '#' || (char === '/' && line[at + 1] === '/')) return line.slice(0, at).trimEnd()
    }
    return line
  }).join('\n')
  return { text, quote }
}

/**
 * Leave out the name a growing program ends with. Half of `statsSales` may already be another name, even the one being
 * defined, which would be judged a program that reaches itself.
 * @param code - source of one fence that is still growing.
 * @returns the source up to its last complete token.
 */
export function withoutOpenName(code: string): string {
  return withoutComments(code).quote === '' ? code.replace(/[A-Za-z_$][\w$]*$/u, '') : code
}

function children(node: ASTNode): readonly ASTNode[] {
  switch (node.k) {
    case 'Comp': return node.args
    case 'Arr': return node.els
    case 'Obj': return node.entries.map(([, value]) => value)
    case 'BinOp': return [node.left, node.right]
    case 'UnaryOp': return [node.operand]
    case 'Ternary': return [node.cond, node.then, node.else]
    case 'Member': return [node.obj]
    case 'Index': return [node.obj, node.index]
    case 'Assign': return [node.value]
    default: return []
  }
}

/**
 * Tell whether a program stays small however it is evaluated: no loop, query, mutation, or `$` variable, no name
 * that reaches itself, and no statement whose values, with every name written out, exceed {@link LIMITS.expanded}.
 * A string counts its length, so joined strings are bounded too.
 * @param code - source of one fence, complete or still growing.
 * @returns false when the block must be shown as code.
 */
export function expandsSafely(code: string): boolean {
  // The parser would read the inside of a Markdown fence instead of this text.
  if (/^[ \t]*```/m.test(code)) return false
  try {
    const statements = split(tokenize(autoClose(withoutComments(code.trim()).text.trim()).text))
    const definitions = new Map<string, ASTNode[]>()
    for (const statement of statements) {
      if (statement.id.startsWith('$')) return false
      const expressions = definitions.get(statement.id) ?? []
      expressions.push(parseExpression(statement.tokens))
      definitions.set(statement.id, expressions)
    }
    const sizes = new Map<string, number>()
    const open = new Set<string>()
    const sizeOfName = (name: string, chain: number): number => {
      const known = sizes.get(name)
      if (known !== undefined) return known
      if (open.has(name)) return TOO_LARGE
      open.add(name)
      // A name defined twice counts its largest definition.
      let size = 1
      for (const expression of definitions.get(name) ?? []) size = Math.max(size, sizeOf(expression, chain + 1))
      open.delete(name)
      sizes.set(name, size)
      return size
    }
    const sizeOf = (node: ASTNode, chain: number): number => {
      if (chain > MAX_CHAIN || node.k === 'StateRef' || (node.k === 'Comp' && REFUSED_CALLS.has(node.name))) return TOO_LARGE
      if (node.k === 'Ref' || node.k === 'RuntimeRef') return sizeOfName(node.n, chain)
      let size = node.k === 'Str' ? 1 + node.v.length : 1
      for (const child of children(node)) size = Math.min(TOO_LARGE, size + sizeOf(child, chain + 1))
      return size
    }
    for (const name of definitions.keys()) {
      if (sizeOfName(name, 0) > LIMITS.expanded) return false
    }
    return true
  } catch (failure) {
    void failure // RangeError from brackets nested past the stack: the program is refused like any oversized one.
    return false
  }
}
