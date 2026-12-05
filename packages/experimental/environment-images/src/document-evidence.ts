/**
 * Evidence hook: records every document that the `parse_document` tool parsed.
 * @module @moonweaveai/dsh-experimental-environment-images/document-evidence
 */

import type { Context } from '@moonweaveai/cordis'
import type { ToolExecutionResult } from '@moonweaveai/dsh-tools'
import { parseParsedDocument, recordParsedDocument, type DocumentParsingSettings } from './document-parsing.ts'

function resultText(result: Readonly<ToolExecutionResult>): string | undefined {
  type Block = Readonly<ToolExecutionResult>['content'][number]
  const block = result.content.find((candidate): candidate is Extract<Block, { type: 'text' }> => candidate.type === 'text')
  return block?.text
}

function failureName(error: unknown): string {
  return error instanceof Error ? error.name : 'failure'
}

/**
 * Mount the hook: once `ctx.evidence` exists, each successful result of the parse tool becomes a `file` source with the
 * SHA-256 of the parsed bytes. A result that does not validate or a ledger refusal is logged with the failure name only,
 * never the path or the tool content, and does not affect the tool call, which has already finished.
 * @param ctx - plugin context.
 * @param settings - resolved tool name.
 */
export function mountDocumentEvidence(ctx: Context, settings: DocumentParsingSettings): void {
  void ctx.inject(['evidence'], (scope) => {
    scope.effect(() => scope.on('tools/result', (exec, result) => {
      if (exec.name !== settings.toolName || result.isError) return
      const text = resultText(result)
      void (async () => {
        try {
          if (text === undefined) throw new TypeError('the parse result has no text content')
          await recordParsedDocument(scope.evidence, parseParsedDocument(text))
        } catch (error) {
          // The tool call has finished, so a refusal cannot reach the model; the log is the only report.
          scope.logger.warn('A parsed document was not recorded as evidence.', { tool: exec.name, failure: failureName(error) })
        }
      })()
    }), 'environment-images.document-evidence')
  })
}
