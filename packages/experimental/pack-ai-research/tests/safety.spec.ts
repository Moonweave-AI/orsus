import { describe, expect, it } from 'vitest'
import { resolveAiResearchConfig } from '../src/config.ts'
import {
  classifyAiResearchCall,
  evaluateAiResearchCallSafety,
  isOwnedRepository,
  normalizeRepositorySlug,
} from '../src/safety.ts'

describe('AI research pack action-class safety classifier', () => {
  const spec = resolveAiResearchConfig({
    ownedRepositories: ['Moonweave-AI/cantilune', 'my-lab/*'],
  })
  const options = {
    ownedRepositories: spec.ownedRepositories,
    publishHosts: spec.publishHosts,
    shellTools: spec.shellTools,
    commandArguments: spec.commandArguments,
  }

  it('normalizes repository slugs and matches exact and wildcard ownedRepositories', () => {
    expect(normalizeRepositorySlug('Moonweave-AI/cantilune')).toBe('moonweave-ai/cantilune')
    expect(normalizeRepositorySlug('https://github.com/pytorch/pytorch.git')).toBe('pytorch/pytorch')
    expect(normalizeRepositorySlug('git@github.com:my-lab/experiments.git')).toBe('my-lab/experiments')
    expect(isOwnedRepository('moonweave-ai/cantilune', spec.ownedRepositories)).toBe(true)
    expect(isOwnedRepository('my-lab/lora-study', spec.ownedRepositories)).toBe(true)
    expect(isOwnedRepository('pytorch/pytorch', spec.ownedRepositories)).toBe(false)
  })

  it('classifies arXiv, Hugging Face, OpenReview, Zenodo, GitHub releases, and campaign packaging as publish', () => {
    const publishCalls = [
      { toolName: 'arxiv_submit', input: { tarball: 'paper.tar.gz' } },
      { toolName: 'mcp__huggingface-hub__upload_folder', input: { repo_id: 'my-lab/model' } },
      { toolName: 'openreview_post_note', input: { venue: 'ICLR2026' } },
      { toolName: 'zenodo_deposit', input: { title: 'Artifact' } },
      { toolName: 'github_create_release', input: { owner: 'Moonweave-AI', repo: 'cantilune', tag: 'v1.0' } },
      { toolName: 'campaign', input: { action: 'package', campaignId: 'c1' } },
      { toolName: 'shell', input: { command: 'huggingface-cli upload my-lab/ckpt ./out' } },
      { toolName: 'bash', input: { command: 'gh release create v0.1 dist/bundle.tar.gz' } },
      { toolName: 'shell', input: { command: 'curl -X POST https://zenodo.org/api/deposit/depositions -F file=@bundle.zip' } },
    ]

    for (const call of publishCalls) {
      const verdict = evaluateAiResearchCallSafety(call, options)
      expect(verdict.category).toBe('publish-release')
      expect(verdict.classification).toEqual({ kind: 'class', actionClass: 'publish' })
    }
  })

  it('classifies pull requests and pushes on others repositories as human-approved publish, while deferring on owned repos', () => {
    // Foreign repo PR via MCP tool
    const foreignPr = evaluateAiResearchCallSafety({
      toolName: 'mcp__github__create_pull_request',
      input: { owner: 'huggingface', repo: 'transformers', title: 'Add adapter' },
    }, options)
    expect(foreignPr.category).toBe('foreign-repo-pr')
    expect(foreignPr.targetRepository).toBe('huggingface/transformers')
    expect(foreignPr.classification).toEqual({ kind: 'class', actionClass: 'publish' })

    // Foreign repo PR via gh CLI
    const foreignGhPr = evaluateAiResearchCallSafety({
      toolName: 'shell',
      input: { command: 'gh pr create --repo pytorch/pytorch --title "Fix bug"' },
    }, options)
    expect(foreignGhPr.category).toBe('foreign-repo-pr')
    expect(foreignGhPr.targetRepository).toBe('pytorch/pytorch')
    expect(foreignGhPr.classification).toEqual({ kind: 'class', actionClass: 'publish' })

    // Foreign repo push via git CLI
    const foreignPush = evaluateAiResearchCallSafety({
      toolName: 'shell',
      input: { command: 'git push https://github.com/other-org/upstream-repo.git main' },
    }, options)
    expect(foreignPush.category).toBe('foreign-repo-push')
    expect(foreignPush.targetRepository).toBe('other-org/upstream-repo')
    expect(foreignPush.classification).toEqual({ kind: 'class', actionClass: 'publish' })

    // Owned repo PR (exact match) -> defers to default autonomy rules
    const ownedPr = evaluateAiResearchCallSafety({
      toolName: 'mcp__github__create_pull_request',
      input: { owner: 'Moonweave-AI', repo: 'cantilune', title: 'Internal PR' },
    }, options)
    expect(ownedPr.category).toBe('owned-repo-git')
    expect(ownedPr.classification).toBeUndefined()

    // Owned repo push (wildcard org match) -> defers
    const ownedPush = evaluateAiResearchCallSafety({
      toolName: 'mcp__github__push_files',
      input: { repository: 'my-lab/ablation-code', branch: 'feat/lora' },
    }, options)
    expect(ownedPush.category).toBe('owned-repo-git')
    expect(ownedPush.classification).toBeUndefined()

    // Unspecified repo on PR tool -> fail-safe publish
    const unknownRepoPr = classifyAiResearchCall({
      toolName: 'github_create_pull_request',
      input: { title: 'Missing repo' },
    }, options)
    expect(unknownRepoPr).toEqual({ kind: 'class', actionClass: 'publish' })
  })

  it('defers routine read-only research tools and local training commands', () => {
    expect(classifyAiResearchCall({
      toolName: 'shell',
      input: { command: 'pixi run -e cpu python train.py --seed 42' },
    }, options)).toBeUndefined()
    expect(classifyAiResearchCall({
      toolName: 'mcp__scholar__search_papers',
      input: { query: 'LoRA ablation' },
    }, options)).toBeUndefined()
  })
})
