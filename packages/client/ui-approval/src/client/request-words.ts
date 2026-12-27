/** Title and visible text of a request from an Orsus tool whose approval text states the action itself. */

/**
 * Tools of Orsus whose approval text starts with one line written by Orsus that names the action. The text of any other
 * tool can hold words of the agent, so it never becomes the title of a request.
 */
const SELF_DESCRIBING_TOOLS: ReadonlySet<string> = new Set(['automation_create', 'connector_call', 'review_comment', 'review_submit', 'review_merge'])

/** What the card shows of a request before its details are opened. */
export interface RequestWords {
  /** The action, without the server address. */
  readonly title: string
  /** What is sent, line by line. */
  readonly sent: string
  /** A warning another guard added, or an empty string. */
  readonly warning: string
}

/**
 * Split the approval text of a self-describing tool into title, sent content and warning. The operation name, the server
 * address and the exact input stay in the details, which show the whole text.
 * @param toolName - name of the tool that asks.
 * @param text - approval text in the reader's language.
 * @returns the parts, or undefined when the tool does not name its own action.
 */
export function requestWords(toolName: string, text: string): RequestWords | undefined {
  if (!SELF_DESCRIBING_TOOLS.has(toolName)) return undefined
  const [first = '', ...rest] = text.split('\n')
  const title = first.replace(/(?: at |，服务器 )https?:\/\/\S+$/u, '').replace(/[.。]$/u, '').trim()
  if (title === '') return undefined
  // The sent content may hold such a line too, so the last one counts; JSON after it has no line that starts like this.
  const operation = rest.findLastIndex(line => /^(?:Operation: |操作：)/u.test(line))
  if (operation === -1) return { title, sent: rest.join('\n').trim(), warning: '' }
  const added = rest.indexOf('', operation)
  return {
    title,
    sent: rest.slice(0, operation).join('\n').trim(),
    warning: added === -1 ? '' : rest.slice(added).join('\n').trim(),
  }
}
