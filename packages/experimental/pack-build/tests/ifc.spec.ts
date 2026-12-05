import { describe, expect, it } from 'vitest'
import { Config, resolveConfig } from '../src/config.ts'
import { editIfcProperty } from '../src/ifc/edit.ts'
import { parseIfc, serializeIfcValue } from '../src/ifc/parser.ts'
import { queryIfcEntities } from '../src/ifc/query.ts'
import { validateIfcSchema } from '../src/ifc/validate.ts'

const LIMITS = {
  maxIfcChars: resolveConfig(Config({})).maxIfcChars,
  maxIfcEntities: resolveConfig(Config({})).maxIfcEntities,
}

const SAMPLE_IFC4 = `/* Sample architectural IFC4 model */
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('office.ifc','2026-12-05T00:00:00',('Alice'),('Studio'),'IfcOpenShell','PackBuild','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',#5,'Office ''A''',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#5=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,1733356800);
#10=IFCWALLSTANDARDCASE('1Wall00000000000000001',#5,'Corridor Partition','Fire wall',$,$,$,$);
#11=IFCSLAB('1Slab00000000000000001',#5,'Level 1 Slab',$,$,$,$,$,.FLOOR.);
#20=IFCDOOR('1Door00000000000000001',#5,'Exit Door 101',$,$,$,$,$,2100.,760.);
#21=IFCWINDOW('1Win000000000000000001',#5,'North Window',$,$,$,$,$,1500.,1200.);
#30=IFCSPACE('1Space0000000000000001',#5,'Corridor 1',$,$,$,$,'Main Egress Corridor',.ELEMENT.,.INTERNAL.,$);
#40=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);
#41=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.F.),$);
#42=IFCPROPERTYSET('1Pset00000000000000001',#5,'Pset_WallCommon',$,(#40,#41));
#43=IFCRELDEFINESBYPROPERTIES('1Rel000000000000000001',#5,$,$,(#10),#42);
ENDSEC;
END-ISO-10303-21;
`

describe('IFC-SPF parser, query, non-destructive edit, and schema validator', () => {
  it('parses HEADER metadata, DATA entities, escaped strings, comments, and units', () => {
    const doc = parseIfc(SAMPLE_IFC4, LIMITS)
    expect(doc.schema).toBe('IFC4')
    expect(doc.header.fileName).toBe('office.ifc')
    expect(doc.header.implementationLevel).toBe('2;1')
    expect(doc.lengthUnit).toBe('mm')
    expect(doc.entities).toHaveLength(13)
    expect(doc.byId.get(1)?.args[2]).toEqual({ kind: 'string', value: "Office 'A'" })
    expect(doc.byId.get(20)?.type).toBe('IFCDOOR')
  })

  it('detects meter and centimeter SI units cleanly', () => {
    const meterIfc = SAMPLE_IFC4.replace('.MILLI.', '$')
    expect(parseIfc(meterIfc, LIMITS).lengthUnit).toBe('m')
    const cmIfc = SAMPLE_IFC4.replace('.MILLI.', '.CENTI.')
    expect(parseIfc(cmIfc, LIMITS).lengthUnit).toBe('cm')
  })

  it('queries walls, doors, spaces, and attached property sets with filters and limits', () => {
    const doc = parseIfc(SAMPLE_IFC4, LIMITS)
    const allDoors = queryIfcEntities(doc, { types: ['IFCDOOR'] }, 200)
    expect(allDoors.matchedCount).toBe(1)
    expect(allDoors.entities[0]).toMatchObject({
      id: 20,
      type: 'IFCDOOR',
      name: 'Exit Door 101',
      overallHeight: 2100,
      overallWidth: 760,
    })

    const ratedWalls = queryIfcEntities(doc, { propertyName: 'FireRating', propertyValue: '1hr' }, 200)
    expect(ratedWalls.matchedCount).toBe(1)
    expect(ratedWalls.entities[0]?.id).toBe(10)
    expect(ratedWalls.entities[0]?.properties).toHaveLength(2)

    const corridor = queryIfcEntities(doc, { nameContains: 'egress' }, 200)
    expect(corridor.entities[0]).toMatchObject({ id: 30, type: 'IFCSPACE', longName: 'Main Egress Corridor' })

    const capped = queryIfcEntities(doc, { limit: 2 }, 200)
    expect(capped.entities).toHaveLength(2)
    expect(capped.matchedCount).toBe(13)
  })

  it('edits existing properties, appends properties to existing psets, creates new psets, and updates attributes non-destructively', () => {
    // 1. Update existing property FireRating 1HR -> 2HR
    const updatedProp = editIfcProperty(SAMPLE_IFC4, {
      kind: 'property',
      entityId: 10,
      propertySetName: 'Pset_WallCommon',
      propertyName: 'FireRating',
      value: '2HR',
    }, LIMITS)
    expect(updatedProp.action).toBe('updated-property')
    expect(updatedProp.modifiedEntityIds).toEqual([40])
    expect(updatedProp.ifcText).toContain("#20=IFCDOOR('1Door00000000000000001',#5,'Exit Door 101',$,$,$,$,$,2100.,760.);")
    const afterUpdate = queryIfcEntities(parseIfc(updatedProp.ifcText, LIMITS), { entityId: 10 }, 200)
    expect(afterUpdate.entities[0]?.properties.find(p => p.name === 'FireRating')?.value).toBe('2HR')

    // 2. Append new property to existing Pset_WallCommon
    const addedProp = editIfcProperty(updatedProp.ifcText, {
      kind: 'property',
      globalId: '1Wall00000000000000001',
      propertySetName: 'Pset_WallCommon',
      propertyName: 'LoadBearing',
      value: true,
    }, LIMITS)
    expect(addedProp.action).toBe('added-property')
    expect(addedProp.addedEntityIds).toHaveLength(1)
    expect(validateIfcSchema(parseIfc(addedProp.ifcText, LIMITS)).valid).toBe(true)

    // 3. Create brand-new Pset on Door #20
    const addedPset = editIfcProperty(addedProp.ifcText, {
      kind: 'property',
      entityId: 20,
      propertySetName: 'Pset_DoorCommon',
      propertyName: 'ClearWidth',
      value: 880,
      ifcValueType: 'IFCPOSITIVELENGTHMEASURE',
    }, LIMITS)
    expect(addedPset.action).toBe('added-pset')
    expect(addedPset.addedEntityIds).toHaveLength(3)
    const doorQueried = queryIfcEntities(parseIfc(addedPset.ifcText, LIMITS), { entityId: 20 }, 200)
    expect(doorQueried.entities[0]?.properties.find(p => p.name === 'ClearWidth')?.value).toBe(880)

    // 4. Direct attribute edit on Door #20 overallWidth
    const attrEdited = editIfcProperty(addedPset.ifcText, {
      kind: 'attribute',
      entityId: 20,
      attribute: 'overallWidth',
      value: 920,
    }, LIMITS)
    expect(attrEdited.action).toBe('updated-attribute')
    expect(queryIfcEntities(parseIfc(attrEdited.ifcText, LIMITS), { entityId: 20 }, 200).entities[0]?.overallWidth).toBe(920)
    expect(validateIfcSchema(parseIfc(attrEdited.ifcText, LIMITS)).valid).toBe(true)
  })

  it('validates supported schemas and catches unsupported schemas, broken #refs, duplicate #ids, and bad arity', () => {
    expect(validateIfcSchema(parseIfc(SAMPLE_IFC4, LIMITS)).valid).toBe(true)
    expect(validateIfcSchema(parseIfc(SAMPLE_IFC4.replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC2X3'))"), LIMITS)).valid).toBe(true)
    expect(validateIfcSchema(parseIfc(SAMPLE_IFC4.replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC4X3_ADD2'))"), LIMITS)).valid).toBe(true)

    const unsupported = validateIfcSchema(parseIfc(SAMPLE_IFC4.replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC99'))"), LIMITS))
    expect(unsupported.valid).toBe(false)
    expect(unsupported.issues.map(i => i.code)).toContain('UNSUPPORTED_SCHEMA')

    const brokenRef = validateIfcSchema(parseIfc(SAMPLE_IFC4.replace('#2);', '#999);'), LIMITS))
    expect(brokenRef.valid).toBe(false)
    expect(brokenRef.issues.find(i => i.code === 'BROKEN_ENTITY_REF')).toMatchObject({
      entityId: 1,
      missingRefId: 999,
    })

    const dupIdIfc = SAMPLE_IFC4.replace('#21=IFCWINDOW', '#20=IFCWINDOW')
    const dupReport = validateIfcSchema(parseIfc(dupIdIfc, LIMITS))
    expect(dupReport.valid).toBe(false)
    expect(dupReport.issues.map(i => i.code)).toContain('DUPLICATE_ENTITY_ID')

    const shortDoor = SAMPLE_IFC4.replace('2100.,760.);', '2100.);')
    const arityReport = validateIfcSchema(parseIfc(shortDoor, LIMITS))
    expect(arityReport.valid).toBe(false)
    expect(arityReport.issues.map(i => i.code)).toContain('INVALID_ATTRIBUTE_ARITY')
  })

  it('rejects malformed IFC syntax, oversize inputs, and invalid edits loudly', () => {
    expect(() => parseIfc('', LIMITS)).toThrow(expect.objectContaining({ code: 'BUILD_IFC_PARSE' }))
    expect(() => parseIfc(SAMPLE_IFC4, { maxIfcChars: 10, maxIfcEntities: 100 })).toThrow(expect.objectContaining({ code: 'BUILD_IFC_PARSE' }))
    expect(() => parseIfc(SAMPLE_IFC4, { maxIfcChars: 10_000, maxIfcEntities: 2 })).toThrow(expect.objectContaining({ code: 'BUILD_IFC_PARSE' }))
    expect(() => editIfcProperty(SAMPLE_IFC4, { kind: 'attribute', entityId: 999, attribute: 'name', value: 'x' }, LIMITS))
      .toThrow(expect.objectContaining({ code: 'BUILD_IFC_INVALID_EDIT' }))
    expect(() => editIfcProperty(SAMPLE_IFC4, { kind: 'attribute', entityId: 10, attribute: 'overallWidth', value: 900 }, LIMITS))
      .toThrow(expect.objectContaining({ code: 'BUILD_IFC_INVALID_EDIT' }))
    expect(serializeIfcValue({ kind: 'typed', typeName: 'IFCLABEL', value: { kind: 'string', value: "A'B" } })).toBe("IFCLABEL('A''B')")
  })
})
