---
kind: upgrade-guide
description: "The default daily limits of automation runs and agent activations are much higher."
---

# Set your own daily run limits

English | [中文](guide.zh.md)

## Change

The duty plugin's defaults rose: `automationRunsPerDay` from 100 to 1440 runs per agent and day, and `globalDailyActivationCap` from 400 to 2000 activations per day. Today's counts now survive a restart, because they are read from the duty ledger. Deployments that relied on the defaults to bound model cost can spend much more.

## Migration

1. To keep the earlier bounds, set in the `cordis.yml` entry or overlay of `@moonweaveai/orsus-experimental-duty`: `automationRunsPerDay: 100` and `globalDailyActivationCap: 400`.
2. Restart Orsus.
3. Verify on an automation's page, which shows today's use and the limit of its agent.
