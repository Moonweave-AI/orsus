/**
 * Read the line-delimited JSON stream of CLIs that print Claude Code's `stream-json` messages
 * (Amp does) and turn it into worker events.
 *
 * @module @moonweaveai/orsus-subagent/harness-stream-json
 */

import type { HarnessRunEvent } from './harness-types.ts'

type Unaddressed<E> = E extends unknown ? Omit<E, 'runId' | 'harnessId' | 'timestamp'> : never
/** A worker event before the run that produced it is named. */
export type HarnessStreamEvent = Unaddressed<HarnessRunEvent>

const MAX_DETAIL = 8_000

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null ? value as Readonly<Record<string, unknown>> : undefined
}

function detail(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  const text = typeof value === 'string'
    ? value
    : Array.isArray(value)
      ? value.map(part => record(part)?.['text']).filter(part => typeof part === 'string').join('\n')
      : JSON.stringify(value, null, 2)
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}\n…` : text
}

/**
 * Read the line-delimited JSON events a CLI agent prints.
 * @param emit - receives each event in stream order.
 * @returns the reader: `push` takes output chunks, `end` flushes, `text` is the final answer.
 */
export function createStreamJsonReader(emit: (event: HarnessStreamEvent) => void): {
  push(chunk: string): void
  end(): void
  text(): string
} {
  let pending = ''
  let answer = ''
  let final: string | undefined
  const names = new Map<string, string>()
  const read = (line: string): void => {
    const trimmed = line.replace(/^\uFEFF/u, '').trim()
    if (trimmed === '') return
    let message: Readonly<Record<string, unknown>> | undefined
    try {
      message = record(JSON.parse(trimmed))
    } catch (_notJson) {
      // Installers and warnings print plain lines into the same stream.
      return
    }
    if (message === undefined) return
    if (typeof message['session_id'] === 'string' && message['type'] === 'system') {
      emit({ kind: 'session', cliSessionId: message['session_id'], ...typeof message['model'] === 'string' ? { model: message['model'] } : {} })
      return
    }
    if (message['type'] === 'result') {
      if (typeof message['result'] === 'string') final = message['result']
      return
    }
    const content = record(message['message'])?.['content']
    if (!Array.isArray(content)) return
    for (const part of content) {
      const block = record(part)
      if (block === undefined) continue
      if (block['type'] === 'text' && typeof block['text'] === 'string' && message['type'] === 'assistant') {
        answer += block['text']
        emit({ kind: 'output-chunk', text: block['text'] })
      } else if (block['type'] === 'thinking' && typeof block['thinking'] === 'string') {
        emit({ kind: 'thinking', text: block['thinking'] })
      } else if (block['type'] === 'tool_use' && typeof block['id'] === 'string') {
        const toolName = typeof block['name'] === 'string' ? block['name'] : 'tool'
        names.set(block['id'], toolName)
        const input = detail(block['input'])
        emit({ kind: 'tool-call', toolName, callId: block['id'], status: 'started', ...input === undefined ? {} : { input } })
      } else if (block['type'] === 'tool_result' && typeof block['tool_use_id'] === 'string') {
        const output = detail(block['content'])
        emit({
          kind: 'tool-call', toolName: names.get(block['tool_use_id']) ?? 'tool', callId: block['tool_use_id'],
          status: block['is_error'] === true ? 'failed' : 'completed', ...output === undefined ? {} : { output },
        })
      }
    }
  }
  return {
    push(chunk) {
      pending += chunk
      const lines = pending.split('\n')
      pending = lines.pop() as string
      for (const line of lines) read(line)
    },
    end() {
      read(pending)
      pending = ''
    },
    text: () => (final ?? answer).trim(),
  }
}
