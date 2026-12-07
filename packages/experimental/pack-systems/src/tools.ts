/**
 * Model tools registered by the systems pack: `systems_review_iac_plan` and `systems_analyze_traces`.
 * @module @moonweaveai/cantilune-experimental-pack-systems/tools
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-evidence'
import { defineTool, type ToolDefinition, type ToolExecution } from '@moonweaveai/cantilune-tools'
import { IAC_REVIEW_TOOL, TRACE_ANALYZE_TOOL } from './safety/classifier.ts'
import type { SystemsPackService } from './service.ts'

async function maybeRecordEvidence(
  ctx: Context,
  service: SystemsPackService,
  exec: ToolExecution,
  recordEvidence: boolean | undefined,
  sourceLocator: string,
  sourceHash: string,
  claims: Parameters<SystemsPackService['recordEvidence']>[0]['claims'],
): Promise<readonly string[]> {
  if (recordEvidence !== true || claims.length === 0) return []
  const evidence = ctx.get('evidence')
  const session = exec.agent?.session
  if (evidence === undefined || session === undefined) return []
  const seq = Math.max(0, Number(session.seq) - 1)
  return service.recordEvidence({
    evidence,
    claims,
    sourceLocator,
    sourceHash,
    session: session.id,
    seq,
  })
}

/**
 * Build the `systems_review_iac_plan` model tool.
 * @param ctx - Host Cordis context used to optionally reach `ctx.evidence`.
 * @param service - systems pack service owning IaC review logic.
 * @returns tool definition ready for `ctx.tools.register()`.
 */
export function createIacPlanReviewTool(ctx: Context, service: SystemsPackService): ToolDefinition {
  return defineTool({
    name: IAC_REVIEW_TOOL,
    description: [
      'Review an OpenTofu or Terraform JSON execution plan (`tofu show -json` / `terraform show -json`).',
      'Detects destructive replacements and deletions, wide-open ingress rules (0.0.0.0/0, ::/0), IAM wildcards,',
      'missing encryption, and missing required tags. Returns structured findings, pass/fail summary, and evidence claim drafts.',
    ].join(' '),
    parameters: {
      planJson: {
        type: 'string',
        required: true,
        description: 'Raw JSON output of `tofu show -json <plan>` or `terraform show -json <plan>`.',
      },
      sourceLocator: {
        type: 'string',
        description: 'Optional workspace-relative path of the plan file (defaults to `/workspace/tfplan.json`) used when recording evidence.',
      },
      recordEvidence: {
        type: 'boolean',
        description: 'When true and `ctx.evidence` is mounted, records findings as verified claims linked to the plan hash.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          planHash: { type: 'string', required: true },
          passed: { type: 'boolean', required: true },
          totalChanges: { type: 'integer', required: true },
          critical: { type: 'integer', required: true },
          high: { type: 'integer', required: true },
          medium: { type: 'integer', required: true },
          low: { type: 'integer', required: true },
          truncated: { type: 'boolean', required: true },
          findingCount: { type: 'integer', required: true },
          findings: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                rule: { type: 'string', required: true },
                severity: { type: 'string', required: true },
                address: { type: 'string', required: true },
                resourceType: { type: 'string', required: true },
                summary: { type: 'string', required: true },
                detail: { type: 'string', required: true },
                remediation: { type: 'string', required: true },
              },
            },
          },
          recordedClaimIds: { type: 'array', items: { type: 'string' }, required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({
        passed: value.passed,
        critical: value.critical,
        high: value.high,
        findingCount: value.findingCount,
      }),
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const review = service.reviewIacPlan(args.planJson)
      const locator = args.sourceLocator?.trim() || '/workspace/tfplan.json'
      const recordedClaimIds = await maybeRecordEvidence(
        ctx,
        service,
        exec,
        args.recordEvidence,
        locator,
        review.planHash,
        review.evidenceClaims,
      )
      return {
        planHash: review.planHash,
        passed: review.summary.passed,
        totalChanges: review.summary.totalChanges,
        critical: review.summary.critical,
        high: review.summary.high,
        medium: review.summary.medium,
        low: review.summary.low,
        truncated: review.truncated,
        findingCount: review.findings.length,
        findings: review.findings.map(item => ({
          id: item.id,
          rule: item.rule,
          severity: item.severity,
          address: item.address,
          resourceType: item.resourceType,
          summary: item.summary,
          detail: item.detail,
          remediation: item.remediation,
        })),
        recordedClaimIds: [...recordedClaimIds],
      }
    },
    presentCall: () => ({ card: 'generic', kind: 'other', title: 'Review IaC execution plan' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'IaC plan reviewed' },
  })
}

/**
 * Build the `systems_analyze_traces` model tool.
 * @param ctx - Host Cordis context used to optionally reach `ctx.evidence`.
 * @param service - systems pack service owning OTel trace analysis logic.
 * @returns tool definition ready for `ctx.tools.register()`.
 */
export function createTraceAnalyzeTool(ctx: Context, service: SystemsPackService): ToolDefinition {
  return defineTool({
    name: TRACE_ANALYZE_TOOL,
    description: [
      'Analyze an OpenTelemetry OTLP JSON trace export (`resourceSpans[]`).',
      'Detects latency anomalies, error cascades, retry storms, and root-cause failing leaf spans,',
      'returning structured findings and optional evidence claims.',
    ].join(' '),
    parameters: {
      traceJson: {
        type: 'string',
        required: true,
        description: 'Raw OTLP JSON trace export text containing `resourceSpans`.',
      },
      sourceLocator: {
        type: 'string',
        description: 'Optional workspace-relative path of the trace export (defaults to `/workspace/traces.otlp.json`) used when recording evidence.',
      },
      recordEvidence: {
        type: 'boolean',
        description: 'When true and `ctx.evidence` is mounted, records findings as verified claims linked to the trace hash.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          traceHash: { type: 'string', required: true },
          spanCount: { type: 'integer', required: true },
          traceCount: { type: 'integer', required: true },
          errorSpanCount: { type: 'integer', required: true },
          services: { type: 'array', items: { type: 'string' }, required: true },
          anomalyCount: { type: 'integer', required: true },
          cascadeCount: { type: 'integer', required: true },
          retryStormCount: { type: 'integer', required: true },
          rootCauses: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                traceId: { type: 'string', required: true },
                spanId: { type: 'string', required: true },
                service: { type: 'string', required: true },
                operation: { type: 'string', required: true },
                blastRadius: { type: 'integer', required: true },
                errorMessage: { type: 'string' },
              },
            },
          },
          truncated: { type: 'boolean', required: true },
          findings: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                rule: { type: 'string', required: true },
                severity: { type: 'string', required: true },
                traceId: { type: 'string', required: true },
                spanId: { type: 'string', required: true },
                service: { type: 'string', required: true },
                operation: { type: 'string', required: true },
                summary: { type: 'string', required: true },
                detail: { type: 'string', required: true },
              },
            },
          },
          recordedClaimIds: { type: 'array', items: { type: 'string' }, required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({
        spanCount: value.spanCount,
        errorSpanCount: value.errorSpanCount,
        cascadeCount: value.cascadeCount,
        retryStormCount: value.retryStormCount,
      }),
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const report = service.analyzeTraces(args.traceJson)
      const locator = args.sourceLocator?.trim() || '/workspace/traces.otlp.json'
      const recordedClaimIds = await maybeRecordEvidence(
        ctx,
        service,
        exec,
        args.recordEvidence,
        locator,
        report.traceHash,
        report.evidenceClaims,
      )
      return {
        traceHash: report.traceHash,
        spanCount: report.spanCount,
        traceCount: report.traceCount,
        errorSpanCount: report.errorSpanCount,
        services: [...report.services],
        anomalyCount: report.anomalies.length,
        cascadeCount: report.cascades.length,
        retryStormCount: report.retryStorms.length,
        rootCauses: report.rootCauses.map(item => ({
          traceId: item.traceId,
          spanId: item.spanId,
          service: item.service,
          operation: item.operation,
          blastRadius: item.blastRadius,
          ...(item.errorMessage === undefined ? {} : { errorMessage: item.errorMessage }),
        })),
        truncated: report.truncated,
        findings: report.findings.map(item => ({
          id: item.id,
          rule: item.rule,
          severity: item.severity,
          traceId: item.traceId,
          spanId: item.spanId,
          service: item.service,
          operation: item.operation,
          summary: item.summary,
          detail: item.detail,
        })),
        recordedClaimIds: [...recordedClaimIds],
      }
    },
    presentCall: () => ({ card: 'generic', kind: 'other', title: 'Analyze OpenTelemetry traces' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Traces analyzed' },
  })
}
