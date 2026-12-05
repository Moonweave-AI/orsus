---
name: ifc-query-and-edit
description: Query, validate, and non-destructively edit ISO 10303-21 STEP/IFC-SPF (.ifc) building models using build_ifc_query and IfcOpenShell while preserving schema and #ref integrity. Use when inspecting or modifying BIM walls, slabs, doors, windows, spaces, or property sets.
---

# IFC query and non-destructive edit

## Workflow

1. **Validate before editing.** Run `build_ifc_query` with `action: "validate"` to confirm `FILE_SCHEMA` (`IFC2X3`, `IFC4`, `IFC4X3`), header completeness, entity id uniqueness, and zero broken `#ref` pointers.
2. **Query target elements.** Run `build_ifc_query` with `action: "query"` filtered by `types` (such as `IFCDOOR`, `IFCWALL`, `IFCWALLSTANDARDCASE`, `IFCSLAB`, `IFCWINDOW`, `IFCSPACE`), `globalId`, `nameContains`, or `propertyName` to inspect exact `#id`s, units (`mm`, `cm`, `m`), attributes, and `Pset_*` properties.
3. **Apply surgical edits.** Use `build_ifc_query` with `action: "edit"` (`editKind: "property"` or `editKind: "attribute"`) so untouched STEP entities remain verbatim and new `IFCPROPERTYSINGLEVALUE` / `IFCPROPERTYSET` / `IFCRELDEFINESBYPROPERTIES` entities receive fresh `#id`s. For complex geometry edits, run IfcOpenShell in the build environment and re-check with `build_ifc_query`.
4. **Re-validate after editing.** Confirm the emitted `.ifc` text passes `action: "validate"` with zero `BROKEN_ENTITY_REF` or `DUPLICATE_ENTITY_ID` errors and verify target values with a follow-up `query`.

## Safety boundary

Do not add or represent edits as a licensed PE or architectural stamp (`stamp-design` and `professional-seal` are unconditionally refused).
