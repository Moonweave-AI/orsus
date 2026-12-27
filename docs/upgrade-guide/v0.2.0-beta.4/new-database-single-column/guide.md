---
kind: upgrade-guide
description: "A new database has only a Name column, and so does a stored database that never saved columns."
---

# Define the columns your database needs

English | [中文](guide.zh.md)

## Change

Before, a database without stored columns showed six: `name`, `status`, `owner`, `date`, `area` and `risk`, with `name` locked. It now shows only `name`, unlocked. This applies to `createDoc` with `kind: "db"` and to an existing database whose columns were never saved. Saved columns and row values are unchanged.

## Migration

1. Programs that write `status`, `owner`, `date`, `area` or `risk` into a new database must first add those columns to its schema.
2. For an existing database that lost default columns, add them again in the database page.
3. Verify by creating a database and reading its schema.
