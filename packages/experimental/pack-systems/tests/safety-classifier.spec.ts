import { describe, expect, it } from 'vitest'
import { Config, resolveConfig } from '../src/config.ts'
import { classifySystemsCall, IAC_REVIEW_TOOL, TRACE_ANALYZE_TOOL } from '../src/safety/classifier.ts'

const config = resolveConfig(Config({}))

describe('systems pack action-class safety classifier', () => {
  it('classifies apply and deploy shell commands and tools as sensitive deploy', () => {
    for (const command of [
      'terraform apply -auto-approve tfplan.binary',
      'tofu apply tfplan.binary',
      'tofu destroy -target=module.staging',
      'kubectl apply -f deploy.yaml',
      'kubectl rollout restart deployment/api',
      'helm upgrade --install payments ./chart',
      'helm install metrics prometheus-community/kube-prometheus-stack',
      'terraform plan -out=p && terraform apply p',
    ]) {
      expect(classifySystemsCall({ toolName: 'bash', input: { command } }, config)).toEqual({
        kind: 'class',
        actionClass: 'deploy',
      })
    }
    expect(classifySystemsCall({ toolName: 'terraform_apply', input: {} }, config)).toEqual({
      kind: 'class',
      actionClass: 'deploy',
    })
  })

  it('classifies push commands and tools as sensitive publish', () => {
    for (const command of [
      'git push origin main',
      'git commit -m "chore" && git push',
      'docker push ghcr.io/org/app:v1',
      'helm push chart-1.0.0.tgz oci://registry.example.com/charts',
      'gh release create v1.2.0',
    ]) {
      expect(classifySystemsCall({ toolName: 'bash', input: { command } }, config)).toEqual({
        kind: 'class',
        actionClass: 'publish',
      })
    }
    expect(classifySystemsCall({ toolName: 'git_push', input: {} }, config)).toEqual({
      kind: 'class',
      actionClass: 'publish',
    })
  })

  it('classifies pack analysis tools as read unless recordEvidence is true', () => {
    expect(classifySystemsCall({ toolName: IAC_REVIEW_TOOL, input: { planJson: '{}' } }, config)).toEqual({
      kind: 'class',
      actionClass: 'read',
    })
    expect(classifySystemsCall({ toolName: IAC_REVIEW_TOOL, input: { planJson: '{}', recordEvidence: true } }, config)).toEqual({
      kind: 'class',
      actionClass: 'write-domain',
    })
    expect(classifySystemsCall({ toolName: TRACE_ANALYZE_TOOL, input: { traceJson: '{}' } }, config)).toEqual({
      kind: 'class',
      actionClass: 'read',
    })
  })

  it('defers read-only commands, local kind bring-up, and unrelated tools', () => {
    for (const command of [
      'terraform plan -out=tfplan.binary',
      'tofu validate',
      'tofu show -json tfplan.binary',
      'kubectl get pods -A',
      'helm template ./chart',
      'kind create cluster --name dev',
      'git status',
    ]) {
      expect(classifySystemsCall({ toolName: 'bash', input: { command } }, config)).toBeUndefined()
    }
    expect(classifySystemsCall({ toolName: 'read', input: { file_path: 'main.tf' } }, config)).toBeUndefined()
  })
})
