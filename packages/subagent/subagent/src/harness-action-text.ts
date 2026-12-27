/**
 * The words of an approval question about an external harness: which command, files, address, or tool it is
 * about, in English and Chinese.
 *
 * @module @moonweaveai/orsus-subagent/harness-action-text
 */

import { hideSecrets } from './harness-share.ts'
import type { HarnessAction, HarnessLocalizedText } from './harness-types.ts'

/** Longest command, path list, address, or tool input shown in one question. */
const SUBJECT_LIMIT = 300

const en = {
  command: '{harness} wants to run the command: {subject}',
  write: '{harness} wants to change these files: {subject}',
  read: '{harness} wants to read: {subject}',
  fetch: '{harness} wants to open the address: {subject}',
  other: '{harness} wants to use the tool "{tool}"',
  input: '{question} with {subject}',
  total: '{subject} ({count} in total)',
}

const zh: Readonly<Record<keyof typeof en, string>> = {
  command: '{harness} 请求运行命令：{subject}',
  write: '{harness} 请求修改这些文件：{subject}',
  read: '{harness} 请求读取：{subject}',
  fetch: '{harness} 请求访问网址：{subject}',
  other: '{harness} 请求使用工具“{tool}”',
  input: '{question}，参数：{subject}',
  total: '{subject}（共 {count} 个）',
}

const fill = (template: string, values: Readonly<Record<string, string>>): string =>
  template.replace(/\{(\w+)\}/gu, (_, key: string) => values[key] as string)

/** Secrets are masked before the cut, so a cut never leaves half of one readable. */
function shown(text: string): { readonly text: string; readonly cut: boolean } {
  const safe = hideSecrets(text)
  return safe.length > SUBJECT_LIMIT ? { text: `${safe.slice(0, SUBJECT_LIMIT)}…`, cut: true } : { text: safe, cut: false }
}

/** The harness's own arguments as one line; nothing when it sent none or they have no JSON form. */
function inputLine(input: unknown): string | undefined {
  try {
    const json = JSON.stringify(input) as string | undefined
    return json === undefined || json === '{}' ? undefined : shown(json).text
  } catch (_error: unknown) {
    // A cycle or a bigint has no JSON form; the question then names the tool alone.
    return undefined
  }
}

/**
 * Say what an external harness is about to do.
 * @param harnessId - harness that asks.
 * @param toolName - tool name the harness used, named when the action itself has no subject.
 * @param action - what the adapter read from the harness's protocol.
 * @returns the question in English and Chinese, with secrets masked and long subjects cut.
 */
export function describeHarnessAction(harnessId: string, toolName: string, action: HarnessAction): HarnessLocalizedText & {
  readonly zh: string
} {
  const say = (words: Readonly<Record<keyof typeof en, string>>): string => {
    const named = (key: 'command' | 'write' | 'read' | 'fetch', subject: string): string =>
      fill(words[key], { harness: harnessId, subject })
    switch (action.kind) {
      case 'command':
        return named('command', shown(action.command).text)
      case 'fetch':
        return named('fetch', shown(action.url).text)
      case 'write':
      case 'read': {
        const paths = shown(action.paths.join(', '))
        return named(action.kind, paths.cut ? fill(words.total, { subject: paths.text, count: String(action.paths.length) }) : paths.text)
      }
      case 'other': {
        const question = fill(words.other, { harness: harnessId, tool: shown(toolName).text })
        const subject = inputLine(action.input)
        return subject === undefined ? question : fill(words.input, { question, subject })
      }
    }
  }
  return { en: say(en), zh: say(zh) }
}
