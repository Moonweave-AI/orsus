import { describe, expect, it } from 'vitest'
import { Config, resolveConfig } from '../src/config.ts'
import { reviewIacPlan } from '../src/iac/analyzer.ts'

const defaultConfig = resolveConfig(Config({}))

describe('IaC plan analyzer', () => {
  it('flags destructive replacements, deletions, wide-open ingress, IAM wildcards, missing encryption, and missing tags', () => {
    const plan = JSON.stringify({
      format_version: '1.2',
      terraform_version: '1.9.0',
      resource_changes: [
        {
          address: 'aws_db_instance.primary',
          type: 'aws_db_instance',
          name: 'primary',
          change: {
            actions: ['delete', 'create'],
            replace_paths: [['engine_version']],
            after: { storage_encrypted: false, tags: { owner: 'data' } },
          },
        },
        {
          address: 'aws_instance.worker',
          type: 'aws_instance',
          name: 'worker',
          change: { actions: ['delete'], after: null },
        },
        {
          address: 'aws_security_group.web',
          type: 'aws_security_group',
          name: 'web',
          change: {
            actions: ['create'],
            after: {
              ingress: [{ from_port: 22, to_port: 22, cidr_blocks: ['0.0.0.0/0'] }],
              tags: { owner: 'platform', env: 'prod' },
            },
          },
        },
        {
          address: 'aws_iam_policy.admin',
          type: 'aws_iam_policy',
          name: 'admin',
          change: {
            actions: ['create'],
            after: {
              policy: JSON.stringify({
                Version: '2012-10-17',
                Statement: [{ Effect: 'Allow', Action: '*', Resource: '*' }],
              }),
            },
          },
        },
      ],
    })

    const result = reviewIacPlan(plan, defaultConfig)
    expect(result.summary.passed).toBe(false)
    expect(result.summary.replaces).toBe(1)
    expect(result.summary.deletes).toBe(1)
    expect(result.summary.creates).toBe(2)

    const rules = new Set(result.findings.map(item => item.rule))
    expect(rules.has('iac/destructive-replace')).toBe(true)
    expect(rules.has('iac/resource-delete')).toBe(true)
    expect(rules.has('iac/wide-open-ingress')).toBe(true)
    expect(rules.has('iac/iam-wildcard')).toBe(true)
    expect(rules.has('iac/missing-encryption')).toBe(true)
    expect(rules.has('iac/missing-tags')).toBe(true)

    expect(result.evidenceClaims.length).toBe(result.findings.length)
    expect(result.evidenceClaims[0]?.verifier).toBe('pack-systems/iac-plan-reviewer')
    expect(result.evidenceClaims[0]?.sourceHash).toBe(result.planHash)
  })

  it('passes a compliant plan and recognizes companion S3 SSE resources and allowed public ports', () => {
    const config = resolveConfig(Config({ wideOpenAllowedPorts: [443] }))
    const plan = JSON.stringify({
      format_version: '1.2',
      resource_changes: [
        {
          address: 'aws_security_group.edge',
          type: 'aws_security_group',
          name: 'edge',
          change: {
            actions: ['create'],
            after: {
              ingress: [{ from_port: 443, to_port: 443, cidr_blocks: ['0.0.0.0/0'] }],
              tags: { owner: 'edge', env: 'prod' },
            },
          },
        },
        {
          address: 'aws_s3_bucket.artifacts',
          type: 'aws_s3_bucket',
          name: 'artifacts',
          change: {
            actions: ['create'],
            after: { bucket: 'cantilune-artifacts', tags: { owner: 'edge', env: 'prod' } },
          },
        },
        {
          address: 'aws_s3_bucket_server_side_encryption_configuration.artifacts',
          type: 'aws_s3_bucket_server_side_encryption_configuration',
          name: 'artifacts',
          change: {
            actions: ['create'],
            after: { bucket: 'cantilune-artifacts' },
          },
        },
      ],
    })

    const result = reviewIacPlan(plan, config)
    expect(result.summary.passed).toBe(true)
    expect(result.summary.critical).toBe(0)
    expect(result.summary.high).toBe(0)
    expect(result.findings.some(item => item.rule === 'iac/wide-open-ingress' && item.severity === 'medium')).toBe(true)
    expect(result.findings.some(item => item.rule === 'iac/missing-encryption')).toBe(false)
  })

  it('checks GCP, Azure, and Kubernetes RBAC resources', () => {
    const plan = JSON.stringify({
      resource_changes: [
        {
          address: 'google_compute_firewall.allow_all',
          type: 'google_compute_firewall',
          name: 'allow_all',
          change: {
            actions: ['create'],
            after: { source_ranges: ['0.0.0.0/0'], allow: [{ protocol: 'tcp', ports: ['5432'] }], labels: { owner: 'net', env: 'prod' } },
          },
        },
        {
          address: 'google_project_iam_member.public_owner',
          type: 'google_project_iam_member',
          name: 'public_owner',
          change: { actions: ['create'], after: { role: 'roles/owner', member: 'allUsers' } },
        },
        {
          address: 'azurerm_network_security_rule.rdp',
          type: 'azurerm_network_security_rule',
          name: 'rdp',
          change: {
            actions: ['create'],
            after: { direction: 'Inbound', access: 'Allow', source_address_prefix: '*', destination_port_range: '3389' },
          },
        },
        {
          address: 'kubernetes_cluster_role.super',
          type: 'kubernetes_cluster_role',
          name: 'super',
          change: {
            actions: ['create'],
            after: { rule: [{ verbs: ['*'], resources: ['*'] }] },
          },
        },
      ],
    })

    const result = reviewIacPlan(plan, defaultConfig)
    expect(result.summary.passed).toBe(false)
    expect(result.findings.filter(item => item.rule === 'iac/wide-open-ingress').length).toBe(2)
    expect(result.findings.filter(item => item.rule === 'iac/iam-wildcard').length).toBe(2)
  })

  it('rejects oversized or malformed plans with structured error codes', () => {
    const tiny = resolveConfig(Config({ maxPlanBytes: 20 }))
    expect(() => reviewIacPlan('{"resource_changes":[]}', tiny)).toThrow(expect.objectContaining({ code: 'IAC_PLAN_TOO_LARGE' }))
    expect(() => reviewIacPlan('not-json', defaultConfig)).toThrow(expect.objectContaining({ code: 'IAC_PLAN_INVALID' }))
    expect(() => reviewIacPlan('{"resource_changes":"bad"}', defaultConfig)).toThrow(expect.objectContaining({ code: 'IAC_PLAN_INVALID' }))

    const lowCap = resolveConfig(Config({ maxPlanResources: 1 }))
    const twoResources = JSON.stringify({
      resource_changes: [
        { address: 'null_resource.a', type: 'null_resource', name: 'a', change: { actions: ['create'] } },
        { address: 'null_resource.b', type: 'null_resource', name: 'b', change: { actions: ['create'] } },
      ],
    })
    expect(() => reviewIacPlan(twoResources, lowCap)).toThrow(expect.objectContaining({ code: 'IAC_PLAN_TOO_LARGE' }))
  })
})
