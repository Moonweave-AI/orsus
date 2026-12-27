/**
 * Finds `:has()` selectors whose cost grows with the page. Blink re-checks a `:has()` anchor on every DOM change
 * below it; an anchor or a styled element that any element can match turns that check into a style pass over the
 * whole document.
 */

/** Why one complex selector is rejected. */
export type HasFault = 'broad-anchor' | 'broad-subject'

/**
 * Split at separators outside parentheses, brackets, and strings.
 * @param text - selector text.
 * @param separator - matches one separator character.
 * @returns the trimmed, non-empty pieces.
 */
function splitTop(text: string, separator: RegExp): string[] {
  const pieces: string[] = []
  let depth = 0
  let quote = ''
  let current = ''
  for (const char of text) {
    if (quote !== '') { if (char === quote) quote = '' }
    else if (char === '"' || char === "'") quote = char
    else if (char === '(' || char === '[') depth += 1
    else if (char === ')' || char === ']') depth -= 1
    else if (depth === 0 && separator.test(char)) { pieces.push(current); current = ''; continue }
    current += char
  }
  pieces.push(current)
  return pieces.map(piece => piece.trim()).filter(piece => piece !== '')
}

/**
 * Selector lists of every style rule, including rules nested in conditional at-rules.
 * @param css - stylesheet text.
 * @returns one complex selector per entry, with CSS Modules `:global()` wrappers removed.
 */
export function complexSelectors(css: string): string[] {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
  return [...bare.matchAll(/([^{}]+)\{/g)]
    .map(([, prelude = '']) => prelude.slice(prelude.lastIndexOf(';') + 1).replace(/\s+/g, ' ').trim())
    .filter(prelude => prelude !== '' && !prelude.startsWith('@'))
    .flatMap(prelude => splitTop(unwrapGlobal(prelude), /,/))
}

/** Replace `:global(x)` with `x`, matching the closing parenthesis. */
function unwrapGlobal(selector: string): string {
  let out = selector
  for (let start = out.indexOf(':global('); start !== -1; start = out.indexOf(':global(')) {
    let depth = 0
    let end = start + ':global'.length
    for (; end < out.length; end += 1) {
      if (out[end] === '(') depth += 1
      else if (out[end] === ')' && --depth === 0) break
    }
    out = out.slice(0, start) + out.slice(start + ':global('.length, end) + out.slice(end + 1)
  }
  return out
}

/** Compounds of a complex selector, without pseudo-elements. */
function compounds(selector: string): string[] {
  return splitTop(selector.replace(/::[\w-]+(\([^)]*\))?/g, ''), /[\s>+~]/)
}

/** Arguments of each functional pseudo-class at the top level of a compound. */
function pseudoArguments(compound: string): { name: string; argument: string }[] {
  const found: { name: string; argument: string }[] = []
  let depth = 0
  for (let index = 0; index < compound.length; index += 1) {
    const char = compound[index]
    if (char === '[') depth += 1
    else if (char === ']') depth -= 1
    const match = depth === 0 && char === ':' ? /^:([\w-]+)\(/.exec(compound.slice(index)) : null
    if (!match) continue
    const open = index + match[0].length - 1
    let level = 0
    let end = open
    for (; end < compound.length; end += 1) {
      if (compound[end] === '(') level += 1
      else if (compound[end] === ')' && --level === 0) break
    }
    found.push({ name: match[1] ?? '', argument: compound.slice(open + 1, end) })
    index = end
  }
  return found
}

/**
 * Whether only elements carrying a named class or id can match the compound: it names one itself, or every branch
 * of one of its `:is()`/`:where()` lists ends in a compound that does.
 */
function named(compound: string): boolean {
  let own = compound
  for (let previous = ''; previous !== own;) {
    previous = own
    own = own.replace(/\([^()]*\)|\[[^\]]*\]/g, '')
  }
  if (/[.#][A-Za-z_-]/.test(own)) return true
  return pseudoArguments(compound).some(({ name, argument }) => (name === 'is' || name === 'where')
    && splitTop(argument, /,/).every(branch => named(compounds(branch).at(-1) ?? '')))
}

/** Whether a `:not()` list in the compound reaches `:has()` through a branch whose own subject is unnamed. */
function negatesBroadly(compound: string): boolean {
  return pseudoArguments(compound).some(({ name, argument }) => {
    const branches = splitTop(argument, /,/)
    if (name === 'not' && branches.some((branch) => {
      const parts = compounds(branch)
      return branch.includes(':has(') && parts.length > 1 && !named(parts.at(-1) ?? '')
    })) return true
    return name !== 'has' && branches.some(branch => compounds(branch).some(negatesBroadly))
  })
}

/**
 * Judge one complex selector.
 * @param selector - selector without `:global()` wrappers.
 * @returns the reasons it is rejected; empty when it has no `:has()` or only narrow ones.
 */
export function hasFaults(selector: string): HasFault[] {
  if (!selector.includes(':has(')) return []
  const parts = compounds(selector)
  const faults: HasFault[] = []
  if (parts.some(part => part.includes(':has(') && (!named(part) || negatesBroadly(part)))) faults.push('broad-anchor')
  if (!named(parts.at(-1) ?? '')) faults.push('broad-subject')
  return faults
}
