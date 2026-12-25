/** Reading install specs and classifying pnpm failures: pure, table-driven. */

import { describe, expect, it } from 'vitest'
import {
  classifyInstallFailure, InvalidInstallSpecError, parseInstallSpec, parseInternetSource,
} from '@moonweaveai/orsus-plugin-manager'

describe('parseInstallSpec', () => {
  it('reads registry names with an optional range, scoped or not', () => {
    expect(parseInstallSpec(' orsus-better-sidebar ')).toEqual({ kind: 'registry', spec: 'orsus-better-sidebar', name: 'orsus-better-sidebar' })
    expect(parseInstallSpec('@acme/orsus-tool@^1.2')).toEqual({ kind: 'registry', spec: '@acme/orsus-tool@^1.2', name: '@acme/orsus-tool', range: '^1.2' })
    expect(parseInstallSpec('pkg@latest')).toEqual({ kind: 'registry', spec: 'pkg@latest', name: 'pkg', range: 'latest' })
  })

  it('reads absolute paths, with or without a file: or link: prefix, and tarballs on disk', () => {
    expect(parseInstallSpec('/plugins/orsus-x')).toEqual({ kind: 'path', spec: '/plugins/orsus-x', path: '/plugins/orsus-x' })
    expect(parseInstallSpec('file:/plugins/orsus-x')).toEqual({ kind: 'path', spec: 'file:/plugins/orsus-x', path: '/plugins/orsus-x' })
    expect(parseInstallSpec('link:/plugins/orsus-x')).toEqual({ kind: 'path', spec: 'link:/plugins/orsus-x', path: '/plugins/orsus-x' })
    expect(parseInstallSpec('/packs/orsus-x-1.0.0.tgz')).toEqual({ kind: 'tarball', spec: '/packs/orsus-x-1.0.0.tgz', path: '/packs/orsus-x-1.0.0.tgz' })
  })

  it('reads git hosts and tarball URLs, naming the host the spec itself is fetched from', () => {
    const hosts: Record<string, string> = {
      'github:someone/orsus-plugin': 'github.com', 'gitlab:a/b#main': 'gitlab.com', 'bitbucket:a/b': 'bitbucket.org', 'gist:0123abcd': 'gist.github.com',
      'git+ssh://git@github.com/a/b.git': 'github.com', 'git://host/a/b': 'host', 'git@github.com:a/b.git': 'github.com',
      'https://github.com/a/b': 'github.com', 'https://github.com/a/b.git#v1': 'github.com', 'git+https://Git.Example.com:8443/a/b.git': 'git.example.com:8443',
    }
    for (const [spec, host] of Object.entries(hosts)) {
      expect(parseInstallSpec(spec)).toEqual({ kind: 'git', spec, host })
    }
    expect(parseInstallSpec('https://cdn.example.com/x/y/z/orsus-x-1.0.0.tgz')).toEqual({ kind: 'tarball', spec: 'https://cdn.example.com/x/y/z/orsus-x-1.0.0.tgz', host: 'cdn.example.com' })
    expect(parseInstallSpec('https://github.com/acme/skills/tree/main/skills/my-skill')).toEqual({
      kind: 'git',
      spec: 'https://github.com/acme/skills/tree/main/skills/my-skill',
      host: 'github.com',
      ref: 'main',
      subpath: 'skills/my-skill',
    })
  })

  it('refuses what neither the registry nor pnpm would take, naming why', () => {
    const refusal = (spec: string): string => {
      try {
        parseInstallSpec(spec)
      } catch (error) {
        expect(error).toBeInstanceOf(InvalidInstallSpecError)
        const failure = error as InvalidInstallSpecError
        expect(failure.spec).toBe(spec.trim())
        expect(failure.message).toBe(`plugin-manager: ${failure.reason}: ${spec.trim()}`)
        return failure.reason
      }
      throw new Error(`${spec} was accepted`)
    }
    expect(refusal('   ')).toBe('the package spec must not be empty')
    expect(refusal('./orsus-x')).toBe('a local path must be absolute')
    expect(refusal('../orsus-x')).toBe('a local path must be absolute')
    expect(refusal('file:./orsus-x')).toBe('a local path must be absolute')
    expect(refusal('https://example.com/not-a-package')).toBe('a URL must point at a git repository or a tarball')
    expect(refusal('Orsus-Upper')).toBe('not a package name the registry accepts')
    expect(refusal('.hidden')).toBe('not a package name the registry accepts')
    expect(refusal('has space')).toBe('not a package name the registry accepts')
    expect(refusal('a'.repeat(215))).toBe('not a package name the registry accepts')
    expect(refusal('pkg@')).toBe('a version after @ must not be empty')
  })
})

describe('classifyInstallFailure', () => {
  it.each([401, 403, 404])('leaves Git HTTP %s responses out of connection recovery', (status) => {
    expect(classifyInstallFailure({ log: `fatal: unable to access 'https://github.com/acme/private.git/': The requested URL returned error: ${String(status)}` })).toBe('unknown')
  })

  it('names the run\'s end before reading its output, then the most specific code in the output', () => {
    expect(classifyInstallFailure({ log: 'ENOSPC', timedOut: true })).toBe('timeout')
    expect(classifyInstallFailure({ log: '', cause: Object.assign(new Error('spawn pnpm ENOENT'), { code: 'ENOENT' }) })).toBe('pnpm-missing')
    expect(classifyInstallFailure({ log: 'ERR_PNPM_IGNORED_BUILDS  Ignored build scripts: node-pty' })).toBe('build-blocked')
    expect(classifyInstallFailure({ log: 'npm error code E404\nnpm error 404 Not Found - GET https://registry/x' })).toBe('not-found')
    expect(classifyInstallFailure({ log: 'ERR_PNPM_NO_MATCHING_VERSION  No matching version found for x@9' })).toBe('no-matching-version')
    expect(classifyInstallFailure({ log: 'npm error code ETARGET' })).toBe('no-matching-version')
    expect(classifyInstallFailure({ log: 'ENOSPC: no space left on device, write' })).toBe('disk-full')
    expect(classifyInstallFailure({ log: 'EACCES: permission denied, mkdir' })).toBe('permission')
    expect(classifyInstallFailure({ log: 'ERR_PNPM_TARBALL_INTEGRITY  Got sha512-...' })).toBe('integrity')
    expect(classifyInstallFailure({ log: 'ERR_PNPM_META_FETCH_FAIL  GET https://registry/x: request to https://registry/x failed, reason: getaddrinfo ENOTFOUND registry' })).toBe('network')
    expect(classifyInstallFailure({ log: 'ECONNRESET' })).toBe('network')
    expect(classifyInstallFailure({ log: 'ERR_PNPM_FETCH_502  GET https://registry/x: Bad Gateway' })).toBe('network')
    expect(classifyInstallFailure({ log: 'fatal: unable to access https://github.com/a/b/: Could not resolve host' })).toBe('network')
    // An offline cache miss is no registry's failure, so it is not one another registry could change.
    expect(classifyInstallFailure({ log: 'ERR_PNPM_NO_OFFLINE_META  Failed to resolve x@1 in package mirror' })).toBe('unknown')
    expect(classifyInstallFailure({ log: 'npm error code FETCH_ERROR\nnpm error errno FETCH_ERROR' })).toBe('network')
    expect(classifyInstallFailure({ log: 'exited with 1', cause: new Error('no code') })).toBe('unknown')
    expect(classifyInstallFailure({ log: '' })).toBe('unknown')
  })
})

describe('parseInternetSource', () => {
  it('parses GitHub shorthand, repo URLs, /tree/<branch>/<subpath>, and /blob/<branch>/<path>', () => {
    expect(parseInternetSource('acme/my-ext')).toEqual({
      kind: 'github',
      raw: 'acme/my-ext',
      host: 'github.com',
      owner: 'acme',
      repo: 'my-ext',
      cloneUrl: 'https://github.com/acme/my-ext.git',
    })
    expect(parseInternetSource('github:acme/skills/packs/code-review#v2')).toEqual({
      kind: 'github',
      raw: 'github:acme/skills/packs/code-review#v2',
      host: 'github.com',
      owner: 'acme',
      repo: 'skills',
      ref: 'v2',
      subpath: 'packs/code-review',
      cloneUrl: 'https://github.com/acme/skills.git',
    })
    expect(parseInternetSource('https://github.com/acme/skills/tree/main/skills/release-notes')).toEqual({
      kind: 'github',
      raw: 'https://github.com/acme/skills/tree/main/skills/release-notes',
      host: 'github.com',
      owner: 'acme',
      repo: 'skills',
      ref: 'main',
      subpath: 'skills/release-notes',
      cloneUrl: 'https://github.com/acme/skills.git',
    })
    expect(parseInternetSource('https://github.com/acme/skills/blob/dev/skills/demo/SKILL.md')).toEqual({
      kind: 'github',
      raw: 'https://github.com/acme/skills/blob/dev/skills/demo/SKILL.md',
      host: 'github.com',
      owner: 'acme',
      repo: 'skills',
      ref: 'dev',
      filePath: 'skills/demo/SKILL.md',
      cloneUrl: 'https://github.com/acme/skills.git',
      rawUrl: 'https://raw.githubusercontent.com/acme/skills/dev/skills/demo/SKILL.md',
    })
  })

  it('parses raw SKILL.md URLs, manifest URLs, and Streamable HTTP / SSE MCP URLs', () => {
    expect(parseInternetSource('https://raw.githubusercontent.com/acme/s/main/SKILL.md')).toEqual({
      kind: 'raw-url',
      raw: 'https://raw.githubusercontent.com/acme/s/main/SKILL.md',
      host: 'raw.githubusercontent.com',
      url: 'https://raw.githubusercontent.com/acme/s/main/SKILL.md',
      fileKind: 'skill-md',
    })
    expect(parseInternetSource('https://example.com/ext/.claude-plugin/plugin.json')).toEqual({
      kind: 'raw-url',
      raw: 'https://example.com/ext/.claude-plugin/plugin.json',
      host: 'example.com',
      url: 'https://example.com/ext/.claude-plugin/plugin.json',
      fileKind: 'claude-plugin',
    })
    expect(parseInternetSource('https://example.com/config/mcp.json')).toEqual({
      kind: 'raw-url',
      raw: 'https://example.com/config/mcp.json',
      host: 'example.com',
      url: 'https://example.com/config/mcp.json',
      fileKind: 'mcp-json',
    })
    expect(parseInternetSource('https://mcp.linear.app/mcp')).toEqual({
      kind: 'mcp-url',
      raw: 'https://mcp.linear.app/mcp',
      host: 'mcp.linear.app',
      url: 'https://mcp.linear.app/mcp',
    })
  })

  it('parses npx, uvx, pipx, pypi, npm specs, and pasted JSON manifests', () => {
    expect(parseInternetSource('npx -y @modelcontextprotocol/server-filesystem "/tmp/my dir"')).toEqual({
      kind: 'npx',
      raw: 'npx -y @modelcontextprotocol/server-filesystem "/tmp/my dir"',
      packageName: '@modelcontextprotocol/server-filesystem',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp/my dir'],
    })
    expect(parseInternetSource('uvx mcp-server-sqlite --db-path /tmp/data.db')).toEqual({
      kind: 'uvx',
      raw: 'uvx mcp-server-sqlite --db-path /tmp/data.db',
      packageName: 'mcp-server-sqlite',
      command: 'uvx',
      args: ['mcp-server-sqlite', '--db-path', '/tmp/data.db'],
    })
    expect(parseInternetSource('pypi:mcp-server-fetch')).toEqual({
      kind: 'uvx',
      raw: 'pypi:mcp-server-fetch',
      packageName: 'mcp-server-fetch',
      command: 'uvx',
      args: ['mcp-server-fetch'],
    })
    expect(parseInternetSource('@acme/orsus-ext@1.0.0')).toEqual({
      kind: 'npm',
      raw: '@acme/orsus-ext@1.0.0',
      spec: '@acme/orsus-ext@1.0.0',
      name: '@acme/orsus-ext',
      range: '1.0.0',
    })
    const mcpJson = '{"mcpServers":{"gh":{"command":"npx","args":["-y","@mcp/github"]}}}'
    expect(parseInternetSource(mcpJson)).toMatchObject({
      kind: 'json-manifest',
      manifestKind: 'mcp-servers',
    })
    const claudeJson = '{"name":"demo-pack","skills":["./skills/a"]}'
    expect(parseInternetSource(claudeJson)).toMatchObject({
      kind: 'json-manifest',
      manifestKind: 'claude-plugin',
    })
    const apJson = '{"$schema":"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json","name":"demo-pack"}'
    expect(parseInternetSource(apJson)).toMatchObject({
      kind: 'json-manifest',
      manifestKind: 'agent-plugin',
    })
    expect(parseInternetSource('https://example.com/pkg/plugin.json')).toEqual({
      kind: 'raw-url',
      raw: 'https://example.com/pkg/plugin.json',
      host: 'example.com',
      url: 'https://example.com/pkg/plugin.json',
      fileKind: 'agent-plugin',
    })
  })

  it('rejects empty or invalid JSON inputs clearly', () => {
    expect(() => parseInternetSource('   ')).toThrow(InvalidInstallSpecError)
    expect(() => parseInternetSource('{bad json')).toThrow(InvalidInstallSpecError)
  })
})
