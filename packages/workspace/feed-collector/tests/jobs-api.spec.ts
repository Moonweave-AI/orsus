import { expect, it } from 'vitest'
import { jobApiRoutes } from '../src/routes/jobs-api.ts'

it('parses Remote OK jobs and skips metadata and incomplete entries', () => {
  const route = jobApiRoutes.find(route => route.sourceName === 'Remote OK')!
  expect(route.parse!(JSON.stringify([{ legal: 'terms' }, { id: '42', position: ' Engineer ', url: 'https://remoteok.com/remote-jobs/42', date: '2026-01-01' }, { id: '43' }]))).toEqual([
    { id: '42', title: 'Engineer', url: 'https://remoteok.com/remote-jobs/42', publishedAt: '2026-01-01' },
  ])
  expect(() => route.parse!('{}')).toThrow('Invalid Remote OK feed')
})
