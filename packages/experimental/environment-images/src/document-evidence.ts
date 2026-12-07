/**
 * Commits document evidence before the parser tool reports success.
 * @module @moonweaveai/cantilune-experimental-environment-images/document-evidence
 */

import type { Context } from '@moonweaveai/cordis'
import type { SourceRecord } from '@moonweaveai/cantilune-experimental-evidence'
import type { ToolExecution, ToolExecutionResult } from '@moonweaveai/cantilune-tools'
import { parseParsedDocument, recordParsedDocument, resolveDocumentParsing, type DocumentParsingSettings } from './document-parsing.ts'

function resultText(result: Readonly<ToolExecutionResult>): string | undefined {
  type Block = Readonly<ToolExecutionResult>['content'][number]
  const block = result.content.find((candidate): candidate is Extract<Block, { type: 'text' }> => candidate.type === 'text')
  return block?.text
}

class DocumentEvidenceError extends Error {
  readonly code = 'DOCUMENT_EVIDENCE_FAILED'

  constructor(cause: unknown) {
    super('DOCUMENT_EVIDENCE_FAILED: The parsed document could not be recorded as evidence. Check the evidence ledger and retry.', { cause })
    this.name = 'DocumentEvidenceError'
  }
}

/**
 * Mount the evidence hook when the ledger and tool runtime are available. A successful parser dispatch must
 * commit its source before post-execute policy runs. Output files may already exist if the ledger refuses the write.
 * @param ctx - plugin context.
 * @param settings - resolved parser tool name.
 */
export function mountDocumentEvidence(ctx: Context, settings: DocumentParsingSettings): void {
  void ctx.inject(['evidence', 'tools'], (scope) => {
    const evidence = scope.evidence
    const parserExecutions = new WeakSet<ToolExecution>()
    scope.effect(() => scope.tools.guardBody((exec, tool) => {
      if (exec.name === settings.toolName && tool.mcpServer !== undefined
        && resolveDocumentParsing(tool.mcpServer).toolName === settings.toolName) {
        parserExecutions.add(exec)
      }
      return undefined
    }), 'environment-images.document-evidence-origin')
    scope.effect(() => {
      const pending = new Set<Promise<SourceRecord>>()
      let closing = false
      const unregister = scope.on('tools/execute', async (exec, next) => {
        if (exec.name !== settings.toolName) return next()
        const result = await next()
        const parserExecuted = parserExecutions.delete(exec)
        if (!parserExecuted || result.isError || exec.signal.aborted) return result
        try {
          if (closing) throw new Error('the document evidence hook is closing')
          const text = resultText(result)
          if (text === undefined) throw new TypeError('the parse result has no text content')
          const write = recordParsedDocument(evidence, parseParsedDocument(text))
          pending.add(write)
          try {
            await write
          } finally {
            pending.delete(write)
          }
        } catch (cause) {
          const error = new DocumentEvidenceError(cause)
          return {
            isError: true,
            content: [{ type: 'text', text: `Error: ${error.message}` }],
            error: { message: error.message, info: { name: error.name, code: error.code } },
          }
        }
        return result
      })
      return async () => {
        closing = true
        unregister()
        await Promise.allSettled(pending)
      }
    }, 'environment-images.document-evidence')
  })
}
