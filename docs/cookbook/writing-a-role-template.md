# Writing a role template

English | [中文](writing-a-role-template.zh.md)

A role template tells `RoleAssembler` how to create a resident for a role: the preset, persona text, skills, default duties, autonomy, budget, and evaluation set. The seed templates in `packages/experimental/workforce/src/assembly-templates.ts` are the reference.

## Choose where it goes

| Need | Seam | Example |
|---|---|---|
| A role the package already ships | Seed templates registered at start | `SEED_ROLE_TEMPLATES` |
| A new role or a revision | `ctx.roleTemplates.register` from a plugin | `RoleTemplateRegistry.register` |

## Write the template

1. Give it a stable `id`, a `name` that no other id uses (names compare after `normalizeRoleName`), and a `version`. A revision keeps the id and raises `version`; registering the same or a lower version throws `TemplateConflict`.
2. Set `presetId`, `persona` (non-blank text for the persona page), and `skills`.
3. Write `defaultDuties`, `defaultAutonomy`, and `defaultBudget` as the resident charter expects them, because the resident charter schema judges them. `defaultBudget.dailyCostLimitUsd` must be positive; the assembler derives the monthly cap (`assembly.monthlyDays`) and breaker threshold (`assembly.breakerDailyFraction`) from it.
4. Choose an `evaluationSet.roleClass` from `analyst`, `pm`, `engineer`, `reviewer`, and `librarian`, and list the evaluation `taskIds`.
5. Await `ctx.roleTemplates.register(template)` while the plugin starts, after `roleTemplates` is injected. It rejects with `TemplateInvalid` for an invalid template and `TemplateConflict` for a version or name conflict.

## Approval

Do not give a template authority to approve itself. Provisioning always needs a human approval: the owner's inbox decision, or the owner's decision on the item that assembly posts after an agent coordinator approved a temporary requisition. Rejection ends the requisition as `rejected`.

## Test it

Build the harness with `assemblySetup` from `packages/experimental/workforce/tests/assembly-harness.ts`, register the template, draft and approve a requisition for its role, and call `assemble`. Assert the provisioned charter, the role seat, the budget account, and the persona page request. Use `failOnce` to fail each step once and assert that `assemble` resumes without duplicates.

## Verify

1. Run `pnpm exec vitest run packages/experimental/workforce` and confirm the template tests pass.
2. Run `pnpm run test:coverage` for the workforce package and confirm per-file 100% coverage.
3. Run `pnpm run verify-translation-pairing --write docs/cookbook/writing-a-role-template.md` after editing either language.
