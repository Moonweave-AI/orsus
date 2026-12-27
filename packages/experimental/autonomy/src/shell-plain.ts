/* oxlint-disable @stylistic/max-len -- each pattern lists one group of names on one line. */
/**
 * Reads a command line that uses only simple words, quotes, pipes, and redirections. Every other line goes to the reviewer,
 * so a shell feature that this reader does not know can never make a command look harmless.
 * @module @moonweaveai/orsus-experimental-autonomy/shell-plain
 */

/** Variables that every shell has and whose value says nothing secret. `TMPDIR` is often empty, which turns `$TMPDIR/x` into `/x`. */
const KNOWN_VARIABLE = /^(?:HOME|PWD|USER|USERNAME|LOGNAME|SHELL|LANG|CI|NODE_ENV|\?)$/u

/** Variables of Windows with the same property. */
const KNOWN_WINDOWS_VARIABLE = /^(?:null|true|false|pwd|home|profile|\?|lastexitcode|env:(?:userprofile|homepath|temp|tmp|username|computername|appdata|localappdata|programfiles|windir|systemroot|os|ci|node_env|path))$/iu

/** Settings of build and test tools that start no program. */
const HARMLESS_SETTING = /^(?:NODE_ENV|CI|DEBUG|VERBOSE|FORCE_COLOR|NO_COLOR|CLICOLOR|LANG|LC_[A-Z]+|TZ|PORT|LOG_LEVEL|RUST_LOG|RUST_BACKTRACE|PYTHONUNBUFFERED|PYTHONDONTWRITEBYTECODE|CGO_ENABLED|GOOS|GOARCH|TERM|COLUMNS|LINES|(?:VITE|NEXT_PUBLIC|TEST|E2E|TS_NODE)_\w+)$/u

/** Words that start a control structure or run their text as a command. */
const KEYWORD = /^(?:if|then|else|elif|fi|for|foreach|while|until|do|done|case|esac|select|switch|function|filter|time|coproc|try|trap|param|class|workflow|call|begin|process|end|return|throw|using|eval|exec|alias|!|\[\[|\.\.\.)$/iu

/**
 * Whether a setting in front of a command, or after `export`, starts no program and points nowhere else.
 * @param name - name of the variable.
 * @param value - its value.
 * @returns true for settings such as `CI=1` and for a memory limit in `NODE_OPTIONS`.
 */
export function isHarmlessSetting(name: string, value: string): boolean {
  return HARMLESS_SETTING.test(name) || (name === 'NODE_OPTIONS' && /^--max[-_]old[-_]space[-_]size=\d+$/u.test(value))
}

/** What the reader takes next, tried in this order from the current place. */
interface Token {
  readonly kind: 'blank' | 'break' | 'comment' | 'joined' | 'document' | 'message' | 'quoted' | 'separator' | 'open' | 'close' | 'redirect' | 'variable' | 'assignment' | 'text'
  readonly pattern: RegExp
}

const POSIX_TOKENS: readonly Token[] = [
  { kind: 'joined', pattern: /\\\n/uy },
  { kind: 'break', pattern: /\n/uy },
  { kind: 'blank', pattern: /[ \t]+/uy },
  { kind: 'comment', pattern: /#[^\n]*/uy },
  { kind: 'document', pattern: /<<(-?)[ \t]*(?:'([A-Za-z_]\w*)'|"([A-Za-z_]\w*)"|([A-Za-z_]\w*))(?=[ \t]*(?:\n|>))/uy },
  // The usual way to hand over a long message: `"$(cat <<'EOF' … EOF )"`.
  // Bash 3.2 looks for the end of `$( … )` without regard to the here-document, so quotes in the text go to the reviewer.
  { kind: 'message', pattern: /"\$\(cat <<'([A-Za-z_]\w*)'\n((?:(?!\1)[^\n'"`$\\]*\n)*)\1\n[ \t]*\)"/uy },
  { kind: 'quoted', pattern: /'[^']*'|"(?:[^"\\$`]|\\[^\n]|\$\w+|\$\?|\$\{\w+\}|\$(?=["\s.,|]))*"/uy },
  { kind: 'separator', pattern: /&&|\|\||\|(?![|&])|;(?!;)|&(?=\s*$)/uy },
  { kind: 'open', pattern: /\((?!\()/uy },
  { kind: 'close', pattern: /\)/uy },
  { kind: 'redirect', pattern: /\d?>&[\d-]|&>(?=[ \t]*\/dev\/null[ \t]*(?:$|[\n;|&)]))|\d?>>?(?![>(&|!])|<(?![<(&>])/uy },
  { kind: 'variable', pattern: /\$\{(\w+)\}|\$(\w+|\?)/uy },
  { kind: 'text', pattern: /[\p{L}\p{N}_@%+=:,./*?[\]!^~-]+|\\[.*?()]|\{\}(?=\s|$)|(?<=[\w/.-])\{[\w./-]*(?:,[\w./-]*)+\}/uy },
]

const WINDOWS_TOKENS: readonly Token[] = [
  { kind: 'break', pattern: /\r?\n/uy },
  { kind: 'blank', pattern: /[ \t]+/uy },
  { kind: 'quoted', pattern: /'(?:[^']|'')*'|"(?:[^"`$]|""|\$(?:env:)?\w+|\$(?![\w({:?^$]))*"/uy },
  { kind: 'separator', pattern: /&&|\|\||\||;/uy },
  { kind: 'redirect', pattern: /\d?>&\d|[\d*]?>>?(?!&)/uy },
  { kind: 'assignment', pattern: /\$(env:)?(\w+)[ \t]*=(?!=)[ \t]*/iuy },
  { kind: 'variable', pattern: /\$()((?:env:)?\w+|\?)(?![:(.[])/iuy },
  { kind: 'text', pattern: /(?:[\p{L}\p{N}_:.,\\/*?+=~!-]|%(?=[A-Za-z_]\w*%)|(?<=%[A-Za-z_]\w*)%|(?<=\d)%|(?<=\w)@|@(?=[\w.-]+\/)|(?<=\S)#|(?<=\S)[[\]])+/uy },
]

/** Text of a line that this reader follows completely. */
interface Reader {
  readonly text: string
  readonly windows: boolean
  /** The line without comments and without the texts of here-documents. */
  line: string
  /** The word being read, as written. */
  word: string
  /** Whether the next word names a command. */
  starts: boolean
  /** Groups in parentheses that are still open. */
  groups: number
  /** Whether a group just ended, so that no word may follow. */
  ended: boolean
  /** End of the here-document that starts after this line. */
  document: { readonly end: string; readonly tabs: boolean; readonly literal: boolean } | undefined
  readonly literals: Set<string>
}

function knowsVariable(reader: Reader, name: string): boolean {
  return reader.windows ? KNOWN_WINDOWS_VARIABLE.test(name) || reader.literals.has(name.toLowerCase()) : KNOWN_VARIABLE.test(name)
}

/** Whether every variable in a text has a value that is known or says nothing. */
function knowsVariables(reader: Reader, text: string): boolean {
  if (text.startsWith('\'')) return true
  if (reader.windows && [...text.matchAll(/%(\w+)%/gu)].some(match => !knowsVariable(reader, `env:${match[1] ?? ''}`))) return false
  return [...text.replace(/\\./gu, '').matchAll(/\$\{?((?:env:)?\w+)/giu)].every(match => knowsVariable(reader, match[1] ?? ''))
}

/** Variables of PowerShell whose value a line cannot change, although it looks as if it did. */
const AUTOMATIC_VARIABLE = /^(?:home|host|pid|pwd|pshome|profile|true|false|null|error|args|input|matches|this|psitem|shellid|executioncontext|psversiontable|is\w+|ps\w+)$/iu

/** Close the current word; false when it starts something that only the shell can follow. */
function endWord(reader: Reader): boolean {
  const { word } = reader
  if (word === '') return true
  if (reader.ended) return false
  reader.word = ''
  // `~-/x` and `~name/x` are other places than the home folder.
  if (!reader.windows && /^~[^/]/u.test(word)) return false
  if (!reader.starts) return true
  const setting = /^([A-Za-z_]\w*)=([\s\S]*)$/u.exec(word)
  if (setting !== null && !reader.windows) return isHarmlessSetting(setting[1] ?? '', setting[2] ?? '')
  reader.starts = false
  if (reader.windows) return !KEYWORD.test(word) && !/^[[.]\s*$|^\[|^&/u.test(word)
  return !KEYWORD.test(word) && !/['"\\$*?{=]/u.test(word)
}

/** Skip the text of a here-document; false when its end or its variables are not certain. */
function skipDocument(reader: Reader, from: number): number | undefined {
  const { document, text } = reader
  if (document === undefined) return from
  reader.document = undefined
  let at = from
  while (at < text.length) {
    const stop = text.indexOf('\n', at)
    const written = text.slice(at, stop < 0 ? text.length : stop)
    if ((document.tabs ? written.replace(/^\t+/u, '') : written) === document.end) {
      return document.literal || !/[$`\\]/u.test(text.slice(from, at)) ? stop < 0 ? text.length : stop + 1 : undefined
    }
    if (stop < 0) return undefined
    at = stop + 1
  }
  return undefined
}

/** Whether every closing parenthesis of a text has an opening one before it. */
function isBalanced(text: string): boolean {
  let open = 0
  for (const mark of text) {
    if (mark === '(') open += 1
    else if (mark === ')') open -= 1
    if (open < 0) return false
  }
  return open === 0
}

/** Take one token; undefined when the line is not plain. */
function take(reader: Reader, { kind }: Token, match: RegExpExecArray, end: number): number | undefined {
  const [whole] = match
  switch (kind) {
    case 'joined': return end
    case 'comment': return reader.word === '' ? end : undefined
    case 'blank':
      if (!endWord(reader)) return undefined
      reader.line += ' '
      return end
    case 'break': {
      if (!endWord(reader)) return undefined
      reader.starts = true
      reader.ended = false
      reader.line += '\n'
      return skipDocument(reader, end)
    }
    case 'separator':
      if (!endWord(reader) || reader.document !== undefined) return undefined
      reader.starts = true
      reader.ended = false
      reader.line += whole
      return end
    case 'open':
      // Elsewhere a parenthesis starts a function, a pattern, or a list.
      if (!reader.starts || reader.word !== '' || reader.ended) return undefined
      reader.groups += 1
      reader.line += whole
      return end
    case 'close':
      if (!endWord(reader) || reader.groups === 0 || reader.document !== undefined) return undefined
      reader.groups -= 1
      reader.starts = false
      reader.ended = true
      reader.line += whole
      return end
    case 'redirect':
      if (!endWord(reader)) return undefined
      reader.line += whole
      return end
    case 'document': {
      const command = reader.line.slice(Math.max(...['\n', ';', '&', '|'].map(mark => reader.line.lastIndexOf(mark))) + 1)
      // Only `cat` and `tee` treat the text as data.
      if (reader.document !== undefined || reader.word !== '' || !/^\s*(?:cat|tee)\s/u.test(command)) return undefined
      reader.document = { end: match[2] ?? match[3] ?? match[4] ?? '', tabs: match[1] === '-', literal: match[4] === undefined }
      return end
    }
    case 'message':
      if (reader.starts || !isBalanced(match[2] ?? '')) return undefined
      reader.word += '"message"'
      reader.line += '"message"'
      return end
    case 'quoted':
      if (!knowsVariables(reader, whole)) return undefined
      break
    case 'variable':
      if (!knowsVariable(reader, match[1] ?? match[2] ?? '') && !knowsVariable(reader, match[2] ?? '')) return undefined
      break
    case 'assignment': {
      const literal = /^(?:'(?:[^']|'')*'|"[^"$`]*"|[\d.]+|\$(?:true|false|null))(?=\s*(?:;|\r?\n|$))/iu.exec(reader.text.slice(end, end + 2000))
      if (!reader.starts || reader.word !== '' || literal === null || (match[1] === undefined && AUTOMATIC_VARIABLE.test(match[2] ?? ''))) return undefined
      if (match[1] === undefined) reader.literals.add((match[2] ?? '').toLowerCase())
      else if (!isHarmlessSetting((match[2] ?? '').toUpperCase(), literal[0].replace(/^["']|["']$/gu, ''))) return undefined
      reader.line += `${whole}${literal[0]}`
      return end + literal[0].length
    }
    case 'text':
      if (reader.windows && (/::|^--%$/u.test(reader.word + whole) || !knowsVariables(reader, whole))) return undefined
      break
  }
  reader.word += whole
  reader.line += whole
  return end
}

/**
 * Read a command line that uses only simple words, quotes, pipes, and redirections.
 * @param text - command text.
 * @param windows - whether PowerShell or cmd.exe runs it.
 * @returns the line without comments and here-document texts, or undefined when it uses any other shell feature.
 */
export function readPlainLine(text: string, windows: boolean): string | undefined {
  const reader: Reader = {
    text: windows ? text.replace(/`\r?\n/gu, ' ') : text, windows, line: '', word: '', starts: true, groups: 0, ended: false, document: undefined, literals: new Set(),
  }
  // PowerShell takes every curly quote for a straight one.
  if (windows && /[\u2018-\u201F]/u.test(text)) return undefined
  const tokens = windows ? WINDOWS_TOKENS : POSIX_TOKENS
  let at = 0
  while (at < reader.text.length) {
    let next: number | undefined
    for (const token of tokens) {
      token.pattern.lastIndex = at
      const match = token.pattern.exec(reader.text)
      // A `#` inside a word is part of it.
      if (match === null || (token.kind === 'comment' && reader.word !== '')) continue
      next = take(reader, token, match, token.pattern.lastIndex)
      break
    }
    if (next === undefined || next <= at) return undefined
    at = next
  }
  return endWord(reader) && reader.groups === 0 && reader.document === undefined ? reader.line : undefined
}
