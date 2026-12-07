/** G1 gate: 200-fact recall audit with labelled truth and human invalidation exclusion. */
import { describe, expect, it } from 'vitest'
import type { FactId } from '@moonweaveai/cantilune-experimental-memory'
import { alice, day, mount, owner, write } from './support.ts'

interface AuditSample {
  readonly statement: string
  readonly entities: string[]
  readonly queryText: string
  readonly queryEntity?: string
}

/** Generate 200 distinct facts across projects, people, systems, and operations with labelled queries. */
function generate200AuditSamples(): readonly AuditSample[] {
  const domains = [
    { prefix: 'Infrastructure', entities: ['Kubernetes', 'Terraform', 'Postgres', 'Redis', 'Nginx'] },
    { prefix: 'Security', entities: ['OAuth', 'Kerberos', 'Vault', 'CertManager', 'Firewall'] },
    { prefix: 'Frontend', entities: ['React', 'Vite', 'TypeScript', 'Tailwind', 'Playwright'] },
    { prefix: 'Backend', entities: ['Cordis', 'Fastify', 'GraphQL', 'gRPC', 'RabbitMQ'] },
    { prefix: 'Analytics', entities: ['ClickHouse', 'Kafka', 'Spark', 'Grafana', 'Prometheus'] },
    { prefix: 'Operations', entities: ['Ansible', 'Docker', 'ArgoCD', 'Datadog', 'Sentry'] },
    { prefix: 'Compliance', entities: ['SOC2', 'GDPR', 'HIPAA', 'ISO27001', 'PCI-DSS'] },
    { prefix: 'Product', entities: ['Roadmap', 'Milestone', 'FeatureFlag', 'Telemetry', 'CustomerFeedback'] },
  ]

  const actions = [
    'configured with automated failover and daily backups',
    'upgraded to release candidate version after validation',
    'deployed across multiple availability zones for high availability',
    'restricted by network security policy and audit logging',
    'migrated to encrypted storage volumes with rotated keys',
  ]

  const samples: AuditSample[] = []
  let index = 0

  for (const domain of domains) {
    for (const entity of domain.entities) {
      for (let i = 0; i < actions.length; i++) {
        index++
        const action = actions[i]!
        const statement = `${entity} in ${domain.prefix} is ${action} (#${index})`
        // Query text targets salient tokens from the statement; entity query matches the entity name.
        const queryText = `${entity} ${action.split(' ').slice(0, 3).join(' ')}`
        samples.push({
          statement,
          entities: [entity],
          queryText,
          queryEntity: entity,
        })
      }
    }
  }

  return samples
}

describe('200-fact recall audit (G1 gate)', () => {
  it('achieves at least 85% accuracy across 200 labelled truth queries', async () => {
    const { memory, clock } = await mount({ candidateLimit: 200 })
    clock.set(day(30))
    const samples = generate200AuditSamples()
    expect(samples).toHaveLength(200)

    const storedIds: FactId[] = []
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i]!
      const id = await memory.remember(write(sample.statement, {
        entities: sample.entities,
        validFrom: day(1 + (i % 20)),
      }))
      storedIds.push(id)
    }

    let correctRecalls = 0
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i]!
      const expectedId = storedIds[i]!

      const results = await memory.recall({
        resident: alice,
        text: sample.queryText,
        limit: 5,
        ...(sample.queryEntity ? { entities: [sample.queryEntity] } : {}),
      })

      const recalledIds = results.map(item => item.id)
      if (recalledIds.includes(expectedId)) {
        correctRecalls++
      }
    }

    const accuracy = correctRecalls / samples.length
    expect(accuracy).toBeGreaterThanOrEqual(0.85)
    await memory.consolidate(alice, { from: day(1), to: day(31) })
    let after = 0
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i]!
      const results = await memory.recall({ resident: alice, text: sample.queryText,
        entities: sample.entities, limit: 5 })
      if (results.some(item => item.id === storedIds[i])) after++
    }
    expect(after / samples.length).toBeGreaterThanOrEqual(accuracy)
  }, 30000)

  it('excludes a fact marked wrong from later recall at current time while remaining readable at earlier times', async () => {
    const { memory, clock } = await mount()
    clock.set(day(10))

    const id = await memory.remember(write('Service gateway port is set to 8080', {
      entities: ['Gateway'],
      validFrom: day(1),
    }))

    // Before invalidation: recalled at current time (day 10).
    const beforeInvalidation = await memory.recall({
      resident: alice,
      text: 'gateway port',
      entities: ['Gateway'],
      limit: 5,
    })
    expect(beforeInvalidation.map(item => item.id)).toContain(id)

    // Human marks fact as wrong on day 10.
    await memory.invalidate(id, day(10), 'marked wrong by operator during audit', owner)

    // After invalidation: excluded at current time (day 10 or later).
    const afterInvalidation = await memory.recall({
      resident: alice,
      text: 'gateway port',
      entities: ['Gateway'],
      limit: 5,
    })
    expect(afterInvalidation.map(item => item.id)).not.toContain(id)

    // Excluded at day 12.
    const laterTime = await memory.recall({
      resident: alice,
      text: 'gateway port',
      entities: ['Gateway'],
      asOf: day(12), recordedBy: day(28),
      limit: 5,
    })
    expect(laterTime.map(item => item.id)).not.toContain(id)

    // Readable at earlier time (day 5, when it was valid).
    const pastRecall = await memory.recall({
      resident: alice,
      text: 'gateway port',
      entities: ['Gateway'],
      asOf: day(5), recordedBy: day(28),
      limit: 5,
    })
    expect(pastRecall.map(item => item.id)).toContain(id)
    const pastItem = pastRecall.find(item => item.id === id)
    expect(pastItem?.invalidAt).toEqual(day(10))
  })
})

it('preserves labelled recall while consolidation resolves metadata conflicts, folds duplicates, and decays unused rows', async () => {
  const { memory, clock } = await mount({ decayAfterDays: 2 })
  clock.set(day(1))
  const stale = await memory.remember(write('Gateway port is 8080', { entities: ['Gateway'], entity: 'Gateway', predicate: 'port' }))
  const duplicate = await memory.remember(write('Backups run nightly', { entities: ['Backup'] }))
  const unused = await memory.remember(write('Legacy archive is offline', { entities: ['Archive'] }))
  clock.set(day(2))
  await memory.remember(write('Backups run nightly', { entities: ['Backup'], validFrom: day(2) }))
  const current = await memory.remember(write('Gateway port is 9090', {
    entities: ['Gateway'], entity: 'Gateway', predicate: 'port', validFrom: day(2),
  }))
  clock.set(day(10))
  const queries = [
    { text: 'Gateway port', entities: ['Gateway'], expected: current },
    { text: 'Backups nightly', entities: ['Backup'], expected: duplicate },
    { text: 'Legacy archive', entities: ['Archive'], expected: unused },
  ]
  const report = await memory.consolidate(alice, { from: day(1), to: day(10) })
  // The 9090 write already ended the 8080 fact at its own validFrom, so consolidation finds no conflict left.
  expect(report).toMatchObject({ merged: 1, invalidated: [], decayed: 3 })
  for (const { expected, ...query } of queries) {
    const recalled = await memory.recall({ resident: alice, ...query, limit: 5 })
    expect(recalled.map(fact => fact.id)).toContain(expected)
    expect(recalled.map(fact => fact.id)).not.toContain(stale)
  }
  expect((await memory.recall({ resident: alice, text: 'Gateway port', asOf: day(1), recordedBy: day(28), limit: 5 })).map(fact => fact.id)).toContain(stale)
})
