/** Split the command a member typed into the program and its arguments. */

/**
 * Split a typed command into its program and arguments.
 * @param line - the typed command; quotes keep a path or argument with spaces together. Backslashes are kept, so
 * Windows paths stay as typed.
 * @returns the words without their quotes.
 */
export function commandWords(line: string): string[] {
  return [...line.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'])+/gu)]
    .map(match => match[0].replace(/"([^"]*)"|'([^']*)'/gu, (_quoted, double: string | undefined, single: string | undefined) => double ?? single ?? ''))
}
