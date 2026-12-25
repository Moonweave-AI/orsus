/**
 * Registration of a skill file a package ships with itself.
 * @module @moonweaveai/orsus-skill/bundled-skill
 */

import type { SkillRegistration } from './index.ts'

/**
 * Read a bundled `SKILL.md` text into a model- and user-invocable registration with `source: 'bundled'`. The text
 * starts with a `---` front matter block whose one-line `name:` and `description:` fields are read without YAML
 * decoding; LF and CRLF line endings are accepted and the body is trimmed. A field or body may be empty; callers
 * that require content check it.
 * @param text - complete file text.
 * @returns the registration, or undefined when the text has no front matter block or the block lacks a `name` or
 * `description` line.
 */
export function bundledSkillFromText(text: string): SkillRegistration | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/u.exec(text)
  if (match === null) return undefined
  const frontMatter = match[1] as string
  const field = (key: string): string | undefined => new RegExp(`^${key}:\\s*(.+)$`, 'mu').exec(frontMatter)?.[1]?.trim()
  const name = field('name')
  const description = field('description')
  if (name === undefined || description === undefined) return undefined
  return {
    name,
    description,
    content: (match[2] as string).trim(),
    source: 'bundled',
    invocation: { modelInvocable: true, userInvocable: true },
  }
}
