---
kind: upgrade-guide
description: "Generic saved platform passwords no longer count as authenticated feed connections."
---

# Sign in through the platform provider

English | [中文](guide.zh.md)

## Change

The generic Feed account-and-password form previously stored credentials without verifying them and could report a connected account. Feed now requires provider-specific verification, including verified browser identity, issuer authorization, native account verification or a verified mailbox connection. For sources with separate sign-in pages, the Feed panel opens and checks the selected flow’s page. A session accepted for another flow does not mark the selected flow as signed in. Existing generic credentials remain saved for explicit cleanup and do not authorize private collection, native search, or retained item reads.

The `connectPlatformAccount(source, account, password)` remote method remains available, returns `unavailable` for valid input, and saves nothing. `platformConnections()` returns legacy saved names solely for cleanup. `disconnectPlatformAccount(source)` removes the corresponding legacy credentials.

## Migration

1. In Feed, select the source and flow, then use **Sign in with browser**, its platform authorization option, verified native sign-in, or supported mailbox connection. Complete sign-in on the official platform page when offered.
2. If Feed shows unverified saved credentials, choose **Remove saved credentials** to delete the old generic username and password. Removing them leaves verified provider connections intact.
3. Update remote clients to use the provider-specific authorization methods instead of `connectPlatformAccount`. Do not treat `platformConnections()` entries as authentication evidence.
4. Confirm that the provider accepts a private feed read. A saved browser session alone does not establish that the platform still accepts the account.
