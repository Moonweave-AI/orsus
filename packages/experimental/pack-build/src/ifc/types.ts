/**
 * Data structures for parsed ISO 10303-21 (STEP / IFC-SPF) documents, queries, edits, and schema validation.
 * @module @moonweaveai/cantilune-experimental-pack-build/ifc/types
 */

/**
 * Discriminated STEP/IFC-SPF attribute value AST. Switch on `kind`; the union is closed, so end switches with
 * `assertNever`.
 */
export type IfcValue =
  | { readonly kind: 'null' }
  | { readonly kind: 'derived' }
  | { readonly kind: 'ref'; readonly id: number }
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'number'; readonly value: number; readonly raw: string }
  | { readonly kind: 'enum'; readonly value: string }
  | { readonly kind: 'list'; readonly items: readonly IfcValue[] }
  | { readonly kind: 'typed'; readonly typeName: string; readonly value: IfcValue }

/** Parsed ISO 10303-21 `HEADER` metadata. */
export interface IfcHeader {
  /** Values from `FILE_DESCRIPTION((...), implLevel)`. */
  readonly descriptions: readonly string[]
  /** Implementation level from `FILE_DESCRIPTION`, such as `'2;1'`. */
  readonly implementationLevel: string | undefined
  /** File name from `FILE_NAME(...)`. */
  readonly fileName: string | undefined
  /** Timestamp from `FILE_NAME(...)`. */
  readonly timestamp: string | undefined
  /** Schema identifiers listed in `FILE_SCHEMA((...))`, uppercased (for example `['IFC4']`). */
  readonly schemas: readonly string[]
  /** Raw parsed header statements keyed by uppercase statement name. */
  readonly rawStatements: ReadonlyArray<{ readonly type: string; readonly args: readonly IfcValue[] }>
}

/** One parsed `#id=IFCTYPE(...);` entity from the `DATA` section. */
export interface IfcEntity {
  /** Positive integer STEP instance id (`#id`). */
  readonly id: number
  /** Uppercase IFC entity type name (for example `'IFCWALL'`, `'IFCDOOR'`). */
  readonly type: string
  /** Parsed positional attribute values. */
  readonly args: readonly IfcValue[]
  /** Exact raw statement substring in the original IFC text, used for non-destructive edits. */
  readonly raw: string
  /** Start UTF-16 offset of this statement in the source document. */
  readonly start: number
  /** Exclusive end UTF-16 offset of this statement (including trailing `;`) in the source document. */
  readonly end: number
}

/** Supported length unit inferred from `IFCSIUNIT` length declarations. */
export type IfcLengthUnit = 'mm' | 'cm' | 'm'

/** Parsed ISO 10303-21 IFC-SPF document. */
export interface IfcDocument {
  /** Original raw IFC-SPF text. */
  readonly raw: string
  /** Parsed `HEADER` section. */
  readonly header: IfcHeader
  /** Primary schema identifier from `FILE_SCHEMA`, or `undefined` if absent. */
  readonly schema: string | undefined
  /** Entities in source order. */
  readonly entities: readonly IfcEntity[]
  /** Lookup map from entity `#id` to the first entity declaring that id. */
  readonly byId: ReadonlyMap<number, IfcEntity>
  /** Duplicate entity `#id`s encountered during parsing, in order of appearance. */
  readonly duplicateIds: readonly number[]
  /** Length unit inferred from `IFCSIUNIT`, defaulting to `'mm'` when none is declared. */
  readonly lengthUnit: IfcLengthUnit
  /** Offset of the `ENDSEC;` closing the `DATA` section, used when appending new entities. */
  readonly dataEndOffset: number
}

/** Property value extracted from an attached `IFCPROPERTYSET` / `IFCPROPERTYSINGLEVALUE`. */
export interface IfcExtractedProperty {
  /** Property set name (for example `'Pset_WallCommon'`). */
  readonly propertySet: string
  /** Single-value property name (for example `'FireRating'`). */
  readonly name: string
  /** Normalized scalar or string representation of the nominal value. */
  readonly value: string | number | boolean | null
  /** Optional IFC typed wrapper name (for example `'IFCLABEL'`, `'IFCPOSITIVELENGTHMEASURE'`). */
  readonly valueType: string | undefined
  /** Entity `#id` of the `IFCPROPERTYSINGLEVALUE`. */
  readonly propertyEntityId: number
  /** Entity `#id` of the owning `IFCPROPERTYSET`. */
  readonly propertySetEntityId: number
}

/** Filter parameters for {@link queryIfcEntities}. */
export interface IfcQueryFilter {
  /** Entity type names to match (case-insensitive, for example `['IFCDOOR', 'IFCWALL']`). */
  readonly types?: readonly string[] | undefined
  /** Exact STEP `#id` to match. */
  readonly entityId?: number | undefined
  /** Exact IFC `GlobalId` (attribute 0) to match. */
  readonly globalId?: string | undefined
  /** Case-insensitive substring matched against entity `Name` or `LongName`. */
  readonly nameContains?: string | undefined
  /** Require an attached property with this name (case-insensitive). */
  readonly propertyName?: string | undefined
  /** Optional expected value for `propertyName` (case-insensitive string match). */
  readonly propertyValue?: string | undefined
  /** Maximum results returned; clamped to `config.maxQueryResults`. */
  readonly limit?: number | undefined
}

/** Structured summary of one queried IFC entity. */
export interface IfcEntitySummary {
  /** STEP instance `#id`. */
  readonly id: number
  /** Uppercase IFC entity type name. */
  readonly type: string
  /** IFC `GlobalId` (attribute 0) when present. */
  readonly globalId: string | undefined
  /** Entity `Name` (attribute 2) when present. */
  readonly name: string | undefined
  /** Entity `Description` (attribute 3) when present. */
  readonly description: string | undefined
  /** Overall height in document units for `IFCDOOR` / `IFCWINDOW`, when present. */
  readonly overallHeight: number | undefined
  /** Overall width in document units for `IFCDOOR` / `IFCWINDOW`, when present. */
  readonly overallWidth: number | undefined
  /** `LongName` (attribute 7) for spatial structure elements like `IFCSPACE`, when present. */
  readonly longName: string | undefined
  /** Attached properties resolved through `IFCRELDEFINESBYPROPERTIES` -> `IFCPROPERTYSET`. */
  readonly properties: readonly IfcExtractedProperty[]
}

/** Result of {@link queryIfcEntities}. */
export interface IfcQueryResult {
  /** Declared primary IFC schema, or `undefined`. */
  readonly schema: string | undefined
  /** Length unit inferred from `IFCSIUNIT`. */
  readonly lengthUnit: IfcLengthUnit
  /** Total entities in the document. */
  readonly totalEntities: number
  /** Number of entities matching the filter before `limit` truncation. */
  readonly matchedCount: number
  /** Entity counts by uppercase IFC type across the whole document. */
  readonly typeCounts: Readonly<Record<string, number>>
  /** Matched entity summaries (at most `limit`). */
  readonly entities: readonly IfcEntitySummary[]
}

/** Direct attribute names editable on IFC entities. */
export type IfcEditableAttribute = 'name' | 'description' | 'overallHeight' | 'overallWidth'

/** Non-destructive edit specification accepted by {@link editIfcProperty}. */
export type IfcEditSpec =
  | {
    readonly kind: 'property'
    /** Target entity STEP `#id`; supply either `entityId` or `globalId`. */
    readonly entityId?: number | undefined
    /** Target entity IFC `GlobalId`; supply either `entityId` or `globalId`. */
    readonly globalId?: string | undefined
    /** Property set name to update or create (for example `'Pset_WallCommon'`). */
    readonly propertySetName: string
    /** Property name inside the property set (for example `'FireRating'`). */
    readonly propertyName: string
    /** New scalar value for the property. */
    readonly value: string | number | boolean
    /** Optional explicit IFC simple type wrapper (for example `'IFCLABEL'`, `'IFCPOSITIVELENGTHMEASURE'`). */
    readonly ifcValueType?: string | undefined
  }
  | {
    readonly kind: 'attribute'
    /** Target entity STEP `#id`; supply either `entityId` or `globalId`. */
    readonly entityId?: number | undefined
    /** Target entity IFC `GlobalId`; supply either `entityId` or `globalId`. */
    readonly globalId?: string | undefined
    /** Attribute to update (`name`, `description`, `overallHeight`, or `overallWidth`). */
    readonly attribute: IfcEditableAttribute
    /** New string or numeric value matching the target attribute. */
    readonly value: string | number
  }

/** Result of a non-destructive IFC edit. */
export interface IfcEditResult {
  /** Emitted valid ISO 10303-21 IFC-SPF text. */
  readonly ifcText: string
  /** STEP `#id` of the targeted entity. */
  readonly targetEntityId: number
  /** Action performed (`'updated-property' | 'added-property' | 'added-pset' | 'updated-attribute'`). */
  readonly action: 'updated-property' | 'added-property' | 'added-pset' | 'updated-attribute'
  /** Entity `#id`s modified in place. */
  readonly modifiedEntityIds: readonly number[]
  /** Entity `#id`s newly appended to `DATA`. */
  readonly addedEntityIds: readonly number[]
}

/** Severity level of an IFC schema or integrity validation issue. */
export type IfcValidationSeverity = 'error' | 'warning'

/** One diagnostic emitted by {@link validateIfcSchema}. */
export interface IfcValidationIssue {
  /** `'error'` causes validation to fail; `'warning'` is informational. */
  readonly severity: IfcValidationSeverity
  /** Stable machine-readable diagnostic code. */
  readonly code:
    | 'MISSING_FILE_SCHEMA'
    | 'UNSUPPORTED_SCHEMA'
    | 'MISSING_FILE_DESCRIPTION'
    | 'MISSING_FILE_NAME'
    | 'DUPLICATE_ENTITY_ID'
    | 'BROKEN_ENTITY_REF'
    | 'MISSING_IFC_PROJECT'
    | 'DUPLICATE_GLOBAL_ID'
    | 'INVALID_ATTRIBUTE_ARITY'
  /** Related entity `#id`, when applicable. */
  readonly entityId?: number | undefined
  /** Broken referenced `#id`, when `code === 'BROKEN_ENTITY_REF'`. */
  readonly missingRefId?: number | undefined
  /** Actionable description of the issue. */
  readonly message: string
}

/** Result of {@link validateIfcSchema}. */
export interface IfcValidationReport {
  /** `true` when zero `'error'` issues were found. */
  readonly valid: boolean
  /** Declared primary IFC schema, or `undefined`. */
  readonly schema: string | undefined
  /** Total entity statements parsed in `DATA`. */
  readonly entityCount: number
  /** All error and warning diagnostics in deterministic order. */
  readonly issues: readonly IfcValidationIssue[]
}
