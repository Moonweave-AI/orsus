import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createEmbeddedMemoryStorage, EmbeddedMemoryError } from '@moonweaveai/orsus-experimental-memory-embedded'
import { ConflictError, MemoryPgError } from '@moonweaveai/orsus-experimental-memory-pg'
import { classifyEvalFailure, evalFailure } from './eval-failure.ts'

test('terminal reconciliation labels preserve static schema paths', () => {
  assert.deepEqual(evalFailure('retain', 'reconciliation', 'invalid_operation', '$/decisions/*/op'), {
    phase: 'retain', category: 'reconciliation', reason: 'invalid_operation', schema_path: '$/decisions/*/op',
  })
  assert.deepEqual(evalFailure('retain', 'reconciliation', 'duplicate_mutation', '$/decisions/secret'), {
    phase: 'retain', category: 'reconciliation', reason: 'duplicate_mutation', schema_path: '$',
  })
})

test('unrecognized labels and provider text do not become diagnostics', () => {
  assert.deepEqual(evalFailure('source-name', 'model', 'private model message', undefined, 'credential'), {
    phase: 'setup', category: 'job', reason: 'unexpected_failure',
  })
  assert.deepEqual(evalFailure('reflect', 'model', 'VALIDATION_FAILED', 'private source', 'syntax'), {
    phase: 'reflect', category: 'model', reason: 'VALIDATION_FAILED', validation_layer: 'syntax', schema_path: '$',
  })
})

test('an invalid target keeps the current wildcard path without identifying the referenced row', () => {
  assert.deepEqual(evalFailure('retain', 'reconciliation', 'invalid_target', '$/decisions/*/target/ref'), {
    phase: 'retain', category: 'reconciliation', reason: 'invalid_target', schema_path: '$/decisions/*/target/ref',
  })
  for (const path of ['$/decisions/private/target/ref', '$/decisions/*/staged_target_ref']) {
    assert.deepEqual(evalFailure('retain', 'reconciliation', 'invalid_target', path), {
      phase: 'retain', category: 'reconciliation', reason: 'invalid_target', schema_path: '$',
    })
  }
})

test('a stale SQLite Retain checkpoint preserves its safe storage code', async () => {
  const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
  try {
    await assert.rejects(storage.saveRetainCheckpoint({
      tenant_id: 'diagnostic-test',
      namespace: 'user:diagnostic-test',
      session_id: 'test',
      seq_start: 1,
      seq_end: 1,
      passage_target_tokens: 100,
      passage_max_tokens: 200,
      completed_memcell_ids: null,
    }, { expected_scope_epoch: 1, observation_ids: [] }), (error: unknown) => {
      assert.ok(error instanceof EmbeddedMemoryError)
      assert.deepEqual(classifyEvalFailure(error, 'retain'), {
        phase: 'retain', category: 'storage', reason: 'SOURCE_REVOKED',
      })
      return true
    })
  } finally {
    storage.close()
  }
})

test('storage diagnostics preserve known codes and discard raw identifiers and foreign exceptions', () => {
  const message = 'private fact'
  const detail = { fact_id: 'private ref', failed_layer: 'schema', schema_path: '$/private/ref' }
  const embedded = new EmbeddedMemoryError('SLOT_CONFLICT', message, detail)
  assert.deepEqual(classifyEvalFailure(embedded, 'retain'), {
    phase: 'retain', category: 'storage', reason: 'SLOT_CONFLICT',
  })
  assert.deepEqual(classifyEvalFailure(new ConflictError(message, detail), 'retain'), {
    phase: 'retain', category: 'storage', reason: 'CONFLICT',
  })
  const foreign = Object.assign(new Error(message, { cause: embedded }), { name: 'EmbeddedMemoryError', code: 'SLOT_CONFLICT' })
  for (const error of [foreign, new MemoryPgError('private code', 409, message, detail)]) {
    assert.deepEqual(classifyEvalFailure(error, 'retain'), {
      phase: 'retain', category: 'job', reason: 'unexpected_failure',
    })
  }
})
