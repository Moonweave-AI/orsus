---
kind: upgrade-guide
description: "Each Docker agent computer's internal network now takes a small subnet from a configurable private range."
---

# Agent computer networks use their own subnet range

English | [中文](guide.zh.md)

## Change

- The `docker` environment provider gives every new internal network a `/28` subnet of `10.213.0.0/16` instead of a block from the Engine's default address pools. Existing networks keep their subnets.
- New settings of `@moonweaveai/orsus-experimental-environment-docker`: `networkSubnetRange`, `networkSubnetPrefix`, and `networkSubnetAttempts`.
- A full range fails environment creation with `ENVIRONMENT_CAPACITY`.
- `EngineClient.createInternalNetwork` takes the subnet as its third argument, before the abort signal.

## Migration

1. If your Host, VPN, or another tool uses addresses in `10.213.0.0/16`, set `networkSubnetRange` to an unused private range.
2. Code that calls `createInternalNetwork` passes an IPv4 subnet in CIDR notation.
3. To confirm, create an agent computer and inspect its network with `docker network inspect`.
