/** Maintain derived angular buckets in the same SQLite transaction as their source vectors. */

import type { DatabaseSync } from 'node:sqlite'
import { ANGULAR_INDEX_BAND_COUNT, ANGULAR_INDEX_SCHEMA, angularSignaturesFromBlob } from './angular-index.ts'
import { EmbeddedMemoryError } from './errors.ts'

interface VectorSource {
  readonly table: string
  readonly objectIdColumn: string
  readonly kind: 'passage' | 'memcell' | 'mental_model' | undefined
}

const passageVectorSource: VectorSource = { table: 'passage_embeddings', objectIdColumn: 'passage_id', kind: 'passage' }

const vectorSources: readonly VectorSource[] = [
  { table: 'embedding_records', objectIdColumn: 'object_id', kind: undefined },
  passageVectorSource,
  { table: 'memcell_embeddings', objectIdColumn: 'memcell_id', kind: 'memcell' },
  { table: 'mental_model_embeddings', objectIdColumn: 'model_id', kind: 'mental_model' },
]

const signatureFunction = 'orsus_angular_signatures_v1'

// Recognize canonical producer vectors independently of older vectors on the same passage.
function sourceEncodingSql(alias: string): string {
  return `substr(${alias}.model_fingerprint, 1, length('source-encoder:v1:')) = 'source-encoder:v1:'`
}

/**
 * Register the deterministic signing function on every writable storage connection.
 * @param db - connection used for vector writes and schema migration.
 */
export function registerAngularSignatures(db: DatabaseSync): void {
  db.function(signatureFunction, { deterministic: true }, (blob, dimensions, sourceTable) => {
    const declaredDimensions = typeof dimensions === 'number' ? dimensions : null
    const byteLength = blob instanceof Uint8Array ? blob.byteLength : null
    const details = { sourceTable, declaredDimensions, byteLength }
    if (!(blob instanceof Uint8Array) || declaredDimensions === null || !Number.isSafeInteger(declaredDimensions)
      || declaredDimensions < 1 || byteLength !== declaredDimensions * Float32Array.BYTES_PER_ELEMENT) {
      throw new EmbeddedMemoryError('EMBEDDING_SPACE_ERROR', 'Stored embedding bytes do not match the declared dimensions', details)
    }
    const signatures = angularSignaturesFromBlob(blob)
    if (signatures.length !== ANGULAR_INDEX_BAND_COUNT) {
      throw new EmbeddedMemoryError('EMBEDDING_SPACE_ERROR', 'Stored embedding contains a non-finite Float32 value', details)
    }
    return JSON.stringify(signatures)
  })
}

/**
 * Backfill the angular index and install synchronous write triggers from schema 10.
 * @param db - connection inside the adjacent migration transaction.
 */
export function migrateAngularIndex(db: DatabaseSync): void {
  db.exec(ANGULAR_INDEX_SCHEMA)
  db.exec(`
    CREATE INDEX embedding_records_fact_seek_idx
    ON embedding_records (tenant_id, embedding_space_id, namespace, object_kind, object_id, revision DESC, chunk_index)
  `)
  for (const source of vectorSources) installVectorSource(db, source, { backfill: true })
}

/**
 * Add source-only B-tree seeks for canonical Layer 0 spans, retaining all existing signatures.
 * @param db - SQLite storage inside source span migration after canonical passages are marked.
 */
export function separateSourceAngularPartitionInTx(db: DatabaseSync): void {
  db.exec(`
    ALTER TABLE angular_vector_index_v1 ADD COLUMN source_atom INTEGER NOT NULL DEFAULT 0 CHECK (source_atom IN (0, 1));
    UPDATE angular_vector_index_v1 AS v SET source_atom = 1
      FROM raw_passages p
      JOIN passage_embeddings e ON e.tenant_id = p.tenant_id AND e.namespace = p.namespace AND e.passage_id = p.passage_id
      WHERE p.source_atom = 1 AND v.vector_kind = 'passage' AND v.tenant_id = p.tenant_id
        AND v.namespace = p.namespace AND v.object_id = p.passage_id
        AND v.embedding_space_id = e.embedding_space_id AND ${sourceEncodingSql('e')};
    CREATE INDEX angular_vector_index_v1_source_passage
      ON angular_vector_index_v1 (tenant_id, namespace, embedding_space_id, band, signature, object_id, revision, chunk_index)
      WHERE source_atom = 1 AND vector_kind = 'passage';
    DROP TRIGGER IF EXISTS orsus_angular_v1_passage_embeddings_insert;
    DROP TRIGGER IF EXISTS orsus_angular_v1_passage_embeddings_update;
    DROP TRIGGER IF EXISTS orsus_angular_v1_passage_embeddings_delete;
  `)
  installVectorSource(db, passageVectorSource, { sourceAware: true })
  db.exec(`
    CREATE TRIGGER orsus_angular_v1_passage_source_classification
    AFTER UPDATE OF source_atom ON raw_passages
    WHEN OLD.source_atom <> NEW.source_atom
    BEGIN
      UPDATE angular_vector_index_v1 SET source_atom = NEW.source_atom AND EXISTS (
        SELECT 1 FROM passage_embeddings e WHERE e.tenant_id = NEW.tenant_id AND e.namespace = NEW.namespace
          AND e.passage_id = NEW.passage_id AND e.embedding_space_id = angular_vector_index_v1.embedding_space_id
          AND ${sourceEncodingSql('e')}
      ) WHERE tenant_id = NEW.tenant_id AND namespace = NEW.namespace AND vector_kind = 'passage'
        AND object_id = NEW.passage_id AND revision = 1 AND chunk_index = 0;
    END;
  `)
}

function installVectorSource(
  db: DatabaseSync,
  { table, objectIdColumn, kind }: VectorSource,
  options: { readonly backfill?: true; readonly sourceAware?: true },
): void {
  const sqlKind = (ref: string) => kind === undefined ? `${ref}.object_kind` : `'${kind}'`
  const revision = (ref: string) => kind === undefined ? `${ref}.revision` : '1'
  const chunkIndex = (ref: string) => kind === undefined ? `${ref}.chunk_index` : '0'
  const atom = (ref: string) => options.sourceAware === true
    ? `, EXISTS (SELECT 1 FROM raw_passages p WHERE p.tenant_id = ${ref}.tenant_id
        AND p.namespace = ${ref}.namespace AND p.passage_id = ${ref}.${objectIdColumn} AND p.source_atom = 1
        AND ${sourceEncodingSql(ref)})` : ''
  const insert = (ref: string, from: string) => `
    INSERT INTO angular_vector_index_v1 (
      tenant_id, namespace, embedding_space_id, vector_kind, band, signature, object_id, revision, chunk_index
      ${options.sourceAware === true ? ', source_atom' : ''}
    )
    SELECT ${ref}.tenant_id, ${ref}.namespace, ${ref}.embedding_space_id, ${sqlKind(ref)}, bands.key, bands.value,
           ${ref}.${objectIdColumn}, ${revision(ref)}, ${chunkIndex(ref)}${atom(ref)}
    FROM ${from}
  `
  const bands = (ref: string) => `json_each(${signatureFunction}(${ref}.vector_blob, ${ref}.dimensions, '${table}')) AS bands`
  const remove = (ref: string) => `
    DELETE FROM angular_vector_index_v1
    WHERE tenant_id = ${ref}.tenant_id AND vector_kind = ${sqlKind(ref)}
      AND object_id = ${ref}.${objectIdColumn} AND revision = ${revision(ref)} AND chunk_index = ${chunkIndex(ref)}
      AND embedding_space_id = ${ref}.embedding_space_id
  `
  const mutableColumns = ['tenant_id', 'namespace', 'embedding_space_id', objectIdColumn, 'dimensions', 'vector_blob']
  if (kind === undefined) mutableColumns.push('object_kind', 'revision', 'chunk_index')
  if (options.sourceAware === true) mutableColumns.push('model_fingerprint')
  const changes = mutableColumns.map(column => `OLD.${column} IS NOT NEW.${column}`).join(' OR ')
  // The source primary key determines the vector identity even if REPLACE moves it between namespaces.
  db.exec(`
    ${options.backfill === true ? `${insert('source', `${table} AS source CROSS JOIN ${bands('source')}`)};` : ''}
    CREATE TRIGGER orsus_angular_v1_${table}_insert
    AFTER INSERT ON ${table}
    BEGIN
      ${remove('NEW')};
      ${insert('NEW', bands('NEW'))};
    END;
    CREATE TRIGGER orsus_angular_v1_${table}_delete
    AFTER DELETE ON ${table}
    BEGIN
      ${remove('OLD')};
    END;
    CREATE TRIGGER orsus_angular_v1_${table}_update
    AFTER UPDATE OF ${mutableColumns.join(', ')} ON ${table}
    WHEN ${changes}
    BEGIN
      ${remove('OLD')};
      ${remove('NEW')};
      ${insert('NEW', bands('NEW'))};
    END;
  `)
}
