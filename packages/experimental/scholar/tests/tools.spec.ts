import { describe, expect, it } from 'vitest'
import { createScholarTools } from '../src/tools.ts'
import type { ScholarService } from '../src/index.ts'

describe('the scholar model tools', () => {
  it('search and look up papers, passing a limit and cutoff only when the model gives them', async () => {
    const asked: unknown[] = []
    const service: Pick<ScholarService, 'search' | 'lookup'> = {
      search: (request) => {
        asked.push(request)
        return Promise.resolve({ papers: [] } as never)
      },
      lookup: (request) => {
        asked.push(request)
        return Promise.resolve({ paper: null } as never)
      },
    }
    const tools = createScholarTools(service as ScholarService)
    const run = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const tool = tools.find(candidate => candidate.name === name)!
      return JSON.stringify(await tool.execute(args, { signal: new AbortController().signal } as never))
    }
    expect(await run('scholar_search', { source: 'arxiv', query: 'agents' })).toContain('papers')
    await run('scholar_search', { source: 'arxiv', query: 'agents', limit: 2, publishedBefore: '2025-01-01' })
    await run('scholar_lookup', { source: 'arxiv', id: '2601.00001' })
    expect(asked.slice(0, 2)).toEqual([
      { source: 'arxiv', query: 'agents' },
      { source: 'arxiv', query: 'agents', limit: 2, publishedBefore: '2025-01-01' },
    ])
    expect(asked[2]).toMatchObject({ source: 'arxiv' })
  })
})
