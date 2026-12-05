---
name: building-compliance-check
description: Run configurable rule-based building compliance checks on IFC models (egress door clear width, corridor clearance, ceiling height, and fire-rating completeness) using build_check_compliance. Use when screening BIM revisions for code-compliance defects.
---

# Rule-based building compliance check

## Workflow

1. **Check model integrity first.** Validate the `.ifc` file with `build_ifc_query` (`action: "validate"`) so unit declarations (`IFCSIUNIT`) and property relationships (`IFCRELDEFINESBYPROPERTIES`) are sound before running rules.
2. **Confirm jurisdiction thresholds.** Review the active configured thresholds (`minEgressDoorClearWidthMm`, `minCorridorClearWidthMm`, `minCeilingHeightMm`, `requireFireRating`, `fireRatedWallKeywords`) and supply explicit millimeter overrides when the project follows a specific local code.
3. **Execute `build_check_compliance`.** Inspect every finding's `ruleId`, `entityId`, `globalId`, `observed`, and `required` values.
4. **Remediate or document findings.** When asked to fix defects, edit the offending door widths, space dimensions, or `FireRating` properties via `build_ifc_query` (`action: "edit"`), then re-run `build_check_compliance` to verify `passed: true`.

## Safety boundary

Automated rule checks are advisory screening aids only. Never stamp, seal, or certify real construction or permit designs; final code compliance sign-off belongs to a licensed Professional Engineer (PE) or Registered Architect (RA).
