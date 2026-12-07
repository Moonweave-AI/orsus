/**
 * The ledger model tools: `ledger_import` adds documents to the bills ledger and `ledger_review` lists the open
 * findings and marks them handled.
 * @module @moonweaveai/cantilune-experimental-pack-life/ledger/tools
 */

import type { Context } from '@moonweaveai/cordis'
import { resolveWorkspaceActor, type WorkspaceActor } from '@moonweaveai/cantilune-experimental-workspace-domain'
import { defineTool, type ToolDefinition } from '@moonweaveai/cantilune-tools'
import { PackLifeError } from '../errors.ts'
import type { LedgerService } from './service.ts'
import { IMPORT_FORMATS, ledgerEntryId } from './types.ts'

/** Registered name of the import tool. */
export const LEDGER_IMPORT_TOOL = 'ledger_import'
/** Registered name of the review tool. */
export const LEDGER_REVIEW_TOOL = 'ledger_review'

const MAX_PROBLEMS = 10
const REF_PREFIX = 'ledger:'

/**
 * Split an agenda reference into the entry and the finding key.
 * @param ref - reference the ledger agenda item carries: `ledger:<entry>:<key>`.
 * @returns the entry id and finding key, or `undefined` when the text is not a ledger reference.
 */
export function parseFindingRef(ref: string): { readonly entry: string; readonly key: string } | undefined {
  if (!ref.startsWith(REF_PREFIX)) return undefined
  const rest = ref.slice(REF_PREFIX.length)
  const split = rest.indexOf(':')
  return split > 0 && split < rest.length - 1 ? { entry: rest.slice(0, split), key: rest.slice(split + 1) } : undefined
}

/**
 * Build the `ledger_import` tool.
 * @param ctx - Host context for resolving the calling resident's Space.
 * @param ledger - the ledger service.
 * @returns the tool definition.
 */
export function createImportTool(ctx: Context, ledger: Pick<LedgerService, 'importText'>): ToolDefinition {
  return defineTool({
    name: LEDGER_IMPORT_TOOL,
    description: [
      'Add a receipt, invoice, or statement to the Bills and Subscriptions database of your Space.',
      'format is bank-csv or card-csv for bank and card exports, alipay or wechat for Alipay and WeChat Pay bill exports, statement-text for statement text extracted from a PDF,',
      'receipt or invoice for an email body, or auto to detect alipay, wechat, statement-text, receipt, or invoice. A plain CSV needs bank-csv or card-csv.',
      'Only charges are stored; income, refunds, and failed payments are skipped. Entries already in the ledger are counted as duplicates.',
    ].join(' '),
    parameters: {
      text: { type: 'string', required: true, description: 'The document text. Pass an export or an extracted PDF as it is; do not summarize it.' },
      format: { type: 'string', enum: IMPORT_FORMATS, description: 'Document format; defaults to auto.' },
      currency: { type: 'string', description: 'ISO 4217 code for documents that name no currency; defaults to the configured currency.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          format: { type: 'string', required: true },
          imported: { type: 'integer', required: true },
          duplicates: { type: 'integer', required: true },
          skipped: { type: 'integer', required: true },
          problems: { type: 'array', items: { type: 'string' }, required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ format: value.format, imported: value.imported, duplicates: value.duplicates }),
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const result = await ledger.importText(args.text, args.format ?? 'auto', resolveWorkspaceActor(ctx, exec), args.currency)
      return { ...result, problems: result.problems.slice(0, MAX_PROBLEMS) }
    },
    presentCall: () => ({ card: 'generic', kind: 'other', title: 'Import into the bills ledger' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Bills ledger updated' },
  })
}

/**
 * Build the `ledger_review` tool.
 * @param ctx - Host context for resolving the calling resident's Space.
 * @param ledger - the ledger service.
 * @param todayOf - the local calendar day, `YYYY-MM-DD`, of an actor at a moment.
 * @returns the tool definition.
 */
export function createReviewTool(
  ctx: Context, ledger: Pick<LedgerService, 'findings' | 'acknowledge'>, todayOf: (actor: WorkspaceActor, now: Date) => string,
): ToolDefinition {
  return defineTool({
    name: LEDGER_REVIEW_TOOL,
    description: [
      'Review the bills ledger. action list returns the open findings: renewals, price increases, duplicate charges, trials about to convert, and due dates.',
      'action acknowledge marks one finding handled, after you told the owner or decided it needs no message; pass the ref of the agenda item or of the list entry.',
    ].join(' '),
    parameters: {
      action: { type: 'string', required: true, enum: ['list', 'acknowledge'] },
      ref: { type: 'string', description: 'acknowledge: the ref of the finding.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          findings: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                ref: { type: 'string', required: true },
                check: { type: 'string', required: true },
                summary: { type: 'string', required: true },
                dueAt: { type: 'string' },
              },
            },
          },
          acknowledged: { type: 'boolean' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ findings: value.findings.length }),
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const actor = resolveWorkspaceActor(ctx, exec)
      if (args.action === 'acknowledge') {
        const parsed = args.ref === undefined ? undefined : parseFindingRef(args.ref)
        if (parsed === undefined) throw new PackLifeError('acknowledge needs the ref of a finding, in the form ledger:<entry>:<key>.', 'LEDGER_INVALID_INPUT')
        return { findings: [], acknowledged: await ledger.acknowledge(actor, ledgerEntryId(parsed.entry), parsed.key) }
      }
      const found = await ledger.findings(actor, todayOf(actor, new Date()))
      return {
        findings: found.map(finding => ({
          ref: `${REF_PREFIX}${finding.ref}:${finding.key}`, check: finding.check, summary: finding.summary, dueAt: finding.dueAt,
        })),
      }
    },
    presentCall: args => ({ card: 'generic', kind: 'other', title: args.action === 'list' ? 'Review the bills ledger' : 'Acknowledge a ledger finding' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Bills ledger reviewed' },
  })
}
