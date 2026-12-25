---
kind: upgrade-guide
description: "Secrets in command arguments are hidden in requests that wait for approval."
---

# Approvals hide secrets in command arguments

English | [中文](guide.zh.md)

## Change

A request waiting for approval hid secret, header and environment values, but showed secrets passed in an MCP configuration's `args`. Values after secret flags, `KEY=value` secrets, recognised tokens and address passwords in `args` and command lines are now shown as hidden. Connector lists, pages and exported MCP JSON hide them too, and saving a configuration that still contains the hidden placeholder is refused. The stored configuration and the started process keep the real values.

## Migration

Before importing exported MCP JSON, replace each hidden placeholder with the real value.
