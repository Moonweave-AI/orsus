import { readFileSync } from 'node:fs'
import type { RegistryConfig, RegistryTransport, TransportRequest } from '../src/index.ts'

export function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
}

/** Transport that answers recorded registry pages by `cursor` and records every request. */
export function recordedRegistry(pages: Readonly<Record<string, string>>, status = 200): {
  transport: RegistryTransport
  requests: TransportRequest[]
} {
  const requests: TransportRequest[] = []
  return {
    requests,
    transport: (request) => {
      requests.push(request)
      const cursor = new URL(request.url).searchParams.get('cursor') ?? ''
      return Promise.resolve({ status, body: pages[cursor] ?? '{"servers":[]}' })
    },
  }
}

/** Registry settings with the schema defaults for the fields a test does not vary. */
export function registryConfig(url: string, allow: string[]): RegistryConfig {
  return { url, allow, pageSize: 100, maxPages: 50, maxBytes: 4_194_304 }
}
