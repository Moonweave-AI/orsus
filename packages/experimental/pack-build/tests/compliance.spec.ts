import { describe, expect, it } from 'vitest'
import { Config, resolveConfig } from '../src/config.ts'
import { ADVISORY_DISCLAIMER, checkBuildingCompliance } from '../src/compliance/checker.ts'
import { parseIfc } from '../src/ifc/parser.ts'

const CONFIG = resolveConfig(Config({}))
const LIMITS = { maxIfcChars: CONFIG.maxIfcChars, maxIfcEntities: CONFIG.maxIfcEntities }

const COMPLIANT_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('compliant.ifc','2026-12-05T00:00:00',('Arch'),('Firm'),'IfcOpenShell','PackBuild','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000010',$,'Clinic',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCWALLSTANDARDCASE('1Wall00000000000000010',$,'Corridor Fire Wall',$,$,$,$,$);
#11=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('2HR'),$);
#12=IFCPROPERTYSET('1Pset00000000000000010',$,'Pset_WallCommon',$,(#11));
#13=IFCRELDEFINESBYPROPERTIES('1Rel000000000000000010',$,$,$,(#10),#12);
#20=IFCDOOR('1Door00000000000000010',$,'Main Exit Door',$,$,$,$,$,2130.,915.);
#21=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('90 min'),$);
#22=IFCPROPERTYSET('1Pset00000000000000011',$,'Pset_DoorCommon',$,(#21));
#23=IFCRELDEFINESBYPROPERTIES('1Rel000000000000000011',$,$,$,(#20),#22);
#30=IFCSPACE('1Space0000000000000010',$,'Corridor West',$,$,$,$,'Main Egress Corridor',.ELEMENT.,.INTERNAL.,$);
#31=IFCPROPERTYSINGLEVALUE('CorridorWidth',$,IFCPOSITIVELENGTHMEASURE(1500.),$);
#32=IFCPROPERTYSINGLEVALUE('CeilingHeight',$,IFCPOSITIVELENGTHMEASURE(2700.),$);
#33=IFCPROPERTYSET('1Pset00000000000000012',$,'Pset_SpaceCommon',$,(#31,#32));
#34=IFCRELDEFINESBYPROPERTIES('1Rel000000000000000012',$,$,$,(#30),#33);
ENDSEC;
END-ISO-10303-21;
`

const DEFECTIVE_METERS_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('defects.ifc','2026-12-05T00:00:00',('Arch'),('Firm'),'IfcOpenShell','PackBuild','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000011',$,'Tower',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCWALLSTANDARDCASE('1Wall00000000000000011',$,'Stair Shaft Wall',$,$,$,$,$);
#20=IFCDOOR('1Door00000000000000011',$,'Entry Door',$,$,$,$,$,2.1,0.72);
#30=IFCSPACE('1Space0000000000000011',$,'North Corridor',$,$,$,$,'Corridor',.ELEMENT.,.INTERNAL.,$);
#31=IFCPROPERTYSINGLEVALUE('CorridorWidth',$,IFCPOSITIVELENGTHMEASURE(0.95),$);
#32=IFCPROPERTYSINGLEVALUE('CeilingHeight',$,IFCPOSITIVELENGTHMEASURE(2.10),$);
#33=IFCPROPERTYSET('1Pset00000000000000013',$,'Pset_SpaceCommon',$,(#31,#32));
#34=IFCRELDEFINESBYPROPERTIES('1Rel000000000000000013',$,$,$,(#30),#33);
ENDSEC;
END-ISO-10303-21;
`

describe('rule-based building compliance checker', () => {
  it('passes a compliant millimeter IFC model and attaches the non-certification disclaimer', () => {
    const report = checkBuildingCompliance(parseIfc(COMPLIANT_IFC, LIMITS), CONFIG)
    expect(report.passed).toBe(true)
    expect(report.findings).toEqual([])
    expect(report.lengthUnit).toBe('mm')
    expect(report.checkedCounts).toEqual({ doors: 1, corridors: 1, spaces: 1, fireRatedElements: 2 })
    expect(report.disclaimer).toBe(ADVISORY_DISCLAIMER)
  })

  it('converts meter IFC units to mm and flags narrow doors, narrow corridors, low ceilings, and missing fire ratings', () => {
    const report = checkBuildingCompliance(parseIfc(DEFECTIVE_METERS_IFC, LIMITS), CONFIG)
    expect(report.passed).toBe(false)
    expect(report.lengthUnit).toBe('m')
    const rules = report.findings.map(f => f.ruleId)
    expect(rules).toContain('egress-door-clear-width')
    expect(rules).toContain('corridor-clear-width')
    expect(rules).toContain('ceiling-height')
    expect(rules).toContain('fire-rating-completeness')

    const doorFinding = report.findings.find(f => f.ruleId === 'egress-door-clear-width')
    expect(doorFinding?.observed).toBe(720)
    expect(doorFinding?.required).toBe(815)
  })

  it('honors per-call threshold overrides and rejects invalid threshold overrides loudly', () => {
    const doc = parseIfc(DEFECTIVE_METERS_IFC, LIMITS)
    const relaxed = checkBuildingCompliance(doc, CONFIG, {
      minEgressDoorClearWidthMm: 700,
      minCorridorClearWidthMm: 900,
      minCeilingHeightMm: 2000,
      requireFireRating: false,
    })
    expect(relaxed.passed).toBe(true)

    expect(() => checkBuildingCompliance(doc, CONFIG, { minEgressDoorClearWidthMm: 0 }))
      .toThrow(expect.objectContaining({ code: 'BUILD_COMPLIANCE_INVALID' }))
    expect(() => checkBuildingCompliance(doc, CONFIG, { fireRatedWallKeywords: ['   '] }))
      .toThrow(expect.objectContaining({ code: 'BUILD_COMPLIANCE_INVALID' }))
  })
})
