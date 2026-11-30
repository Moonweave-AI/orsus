/**
 * Conversion between the Host's Markdown body and the editor's blocks. Only the block types the editor edits are
 * recognized; any other line is a paragraph, so a body round trips without losing text.
 * @module @moonweaveai/dsh-experimental-client-ui-docs/markdown
 */

/** Block types the editor edits. */
export type BlockType = 'p' | 'h1' | 'h2' | 'h3' | 'bullet' | 'num' | 'todo' | 'quote' | 'callout' | 'toggle' | 'code' | 'divider'

/** One editor block. */
export interface Block {
  readonly id: string
  readonly type: BlockType
  readonly text: string
  readonly checked?: boolean | undefined
}

const PREFIX: Readonly<Record<'h1' | 'h2' | 'h3' | 'bullet' | 'quote', string>> = { h1: '# ', h2: '## ', h3: '### ', bullet: '- ', quote: '> ' }

let sequence = 0

/**
 * Create a block id that is unique in this page session.
 * @returns a new id.
 */
export function newBlockId(): string {
  sequence += 1
  return `b${Date.now().toString(36)}${sequence.toString(36)}`
}

/**
 * Parse Markdown into blocks. Fenced code is one block; a line starting with `#`, `-`, `* `, `1.`, `- [ ]`, `- [x]`,
 * `>` or `---` becomes the matching block; everything else is a paragraph. Blank lines separate nothing and are dropped.
 * @param markdown - body text.
 * @returns the blocks, with ids `b0`, `b1`, ... so the same text yields the same ids.
 */
export function parseBlocks(markdown: string): Block[] {
  const blocks: Block[] = []
  const lines = markdown.replaceAll('\r\n', '\n').split('\n')
  const push = (type: BlockType, text: string, checked?: boolean): void => {
    blocks.push({ id: `b${blocks.length}`, type, text, ...checked === undefined ? {} : { checked } })
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as string
    if (line.startsWith('```')) {
      const body: string[] = []
      for (index += 1; index < lines.length && !(lines[index] as string).startsWith('```'); index += 1) body.push(lines[index] as string)
      push('code', body.join('\n'))
      continue
    }
    const todo = /^[-*] \[([ xX])\] ?(.*)$/.exec(line)
    const heading = /^(#{1,3}) (.*)$/.exec(line)
    const bullet = /^[-*] (.*)$/.exec(line)
    const numbered = /^\d+\. (.*)$/.exec(line)
    const quote = /^> ?(.*)$/.exec(line)
    if (line.trim() === '') continue
    if (todo !== null) push('todo', todo[2] as string, todo[1] !== ' ')
    else if (/^(?:---|\*\*\*)$/.test(line.trim())) push('divider', '')
    else if (heading !== null) push(`h${(heading[1] as string).length}` as BlockType, heading[2] as string)
    else if (bullet !== null) push('bullet', bullet[1] as string)
    else if (numbered !== null) push('num', numbered[1] as string)
    else if (quote !== null) push('quote', quote[1] as string)
    else push('p', line)
  }
  return blocks
}

/**
 * Write blocks as Markdown. Callouts and toggles, which Markdown has no syntax for, are written as quotes and paragraphs.
 * @param blocks - editor blocks.
 * @returns body text ending in one newline, or the empty string for no blocks.
 */
export function serializeBlocks(blocks: readonly Block[]): string {
  let number = 0
  const lines = blocks.map((block) => {
    number = block.type === 'num' ? number + 1 : 0
    switch (block.type) {
      case 'todo': return `- [${block.checked === true ? 'x' : ' '}] ${block.text}`
      case 'num': return `${number}. ${block.text}`
      case 'code': return `\`\`\`\n${block.text}\n\`\`\``
      case 'divider': return '---'
      case 'callout': return `> ${block.text}`
      case 'p': case 'toggle': return block.text
      default: return `${PREFIX[block.type]}${block.text}`
    }
  })
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`
}
