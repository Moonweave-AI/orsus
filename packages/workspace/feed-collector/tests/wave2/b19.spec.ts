import { describe, expect, it } from 'vitest'
import { publicRoutes } from '../../src/platform-batches/wave2/b19.ts'

const remote = publicRoutes.find(route => route.sourceName === 'Wellfound' && route.flow === 'F1')!
const trending = publicRoutes.find(route => route.sourceName === 'Wellfound' && route.flow === 'F4')!
const role = publicRoutes.find(route => route.sourceName === 'Wellfound' && route.flow === 'F5')!

function page(data: unknown): string {
  return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`
}

const search = {
  props: { pageProps: { apolloState: { data: {
    ROOT_QUERY: { talent: { 'seoLandingPageJobSearchResults({"page":1,"remote":true})': { startups: [
      { __ref: 'StartupResult:9' },
      { __ref: 'StartupResult:missing' },
      { name: 'bare' },
    ] } } },
    'StartupResult:9': { highlightedJobListings: [
      { __ref: 'JobListingSearchResult:3' },
      { __ref: 'JobListingSearchResult:4' },
      { __ref: 'JobListingSearchResult:3' },
      { name: 'skip' },
    ] },
    'StartupResult:missing': { name: 'No jobs' },
    'JobListingSearchResult:3': { id: '3', title: ' Remote ', slug: 'remote-role', liveStartAt: 1_793_838_264 },
    'JobListingSearchResult:4': { id: '4', title: ' ', slug: 'blank' },
  } } } },
}

const ranked = {
  props: { pageProps: { apolloState: { data: {
    ROOT_QUERY: { talent: { seoLandingPageFeaturedJobs: { trending: [
      { __ref: 'JobListing:1' },
      { __ref: 'JobListing:2' },
      { __ref: 'JobListing:5' },
      { name: 'skip' },
      { __ref: 'JobListing:1' },
    ] } } },
    'JobListing:1': { id: '1', title: ' Engineer ', slug: 'engineer' },
    'JobListing:2': { id: 'nope', title: 'Bad', slug: 'bad' },
    'JobListing:5': { id: '5', title: 'Caps', slug: 'Bad-Slug' },
  } } } },
}

describe('wave 2 group b19', () => {
  it('parses Wellfound remote and role search jobs and drops incomplete rows', () => {
    const publishedAt = new Date(1_793_838_264_000).toISOString()
    expect(remote.parse!(page(search))).toEqual([
      { id: '3', title: 'Remote', url: 'https://wellfound.com/jobs/3-remote-role', publishedAt },
    ])
    expect(role.parse).toBe(remote.parse)
    expect(() => remote.parse!('<html></html>')).toThrow('Invalid Wellfound job search')
    expect(() => remote.parse!(page({ props: {} }))).toThrow('Invalid Wellfound job search')
    expect(() => remote.parse!('<script id="__NEXT_DATA__">{</script>')).toThrow('Invalid Wellfound job search')
    expect(() => remote.parse!(page({ props: { pageProps: { apolloState: { data: { ROOT_QUERY: { talent: {} } } } } } }))).toThrow('Invalid Wellfound job search')
    expect(() => remote.parse!('<script id="__NEXT_DATA__">[]</script>')).toThrow('Invalid Wellfound job search')
    expect(() => remote.parse!('<script id="__NEXT_DATA__">"hi"</script>')).toThrow('Invalid Wellfound job search')
    expect(() => remote.parse!(page({ props: { pageProps: { apolloState: { data: { ROOT_QUERY: { talent: { seoLandingPageJobSearchResults: { startups: [] } } } } } } } }))).toThrow('Invalid Wellfound job search')
  })

  it('parses Wellfound trending jobs and drops a row without a numeric id', () => {
    expect(trending.parse!(page(ranked))).toEqual([
      { id: '1', title: 'Engineer', url: 'https://wellfound.com/jobs/1-engineer' },
    ])
    expect(() => trending.parse!(page({ props: { pageProps: { apolloState: { data: { ROOT_QUERY: {} } } } } }))).toThrow('Invalid Wellfound trending jobs')
    expect(() => trending.parse!(page({ props: { pageProps: { apolloState: { data: {
      ROOT_QUERY: { talent: { seoLandingPageFeaturedJobs: { trending: [{ __ref: 'JobListing:2' }] } } },
      'JobListing:2': { id: '2', title: 'Missing slug' },
    } } } } }))).toThrow('Invalid Wellfound trending jobs')
  })
})
