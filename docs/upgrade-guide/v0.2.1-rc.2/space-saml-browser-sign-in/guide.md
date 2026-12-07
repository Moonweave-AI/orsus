---
kind: upgrade-guide
description: "Space enterprise sign-in moves from the raw SAML assertion Remote to a browser-initiated SAML exchange."
---

# Space SAML uses browser sign-in

English | [中文](guide.zh.md)

## Change

`space/loginSaml` previously accepted an assertion supplied directly by a Remote caller. Space enterprise sign-in now starts in the Web member sign-in dialog and verifies the IdP response against that browser's request. Existing `samlMetadataUrl` settings stay in each Space.

## Migration

1. Delete direct calls to the `space/loginSaml` Remote. Mount `@moonweaveai/cantilune-experimental-space-peer-auth` alongside the Space UI on the Web Host and set `saml.publicBaseUrl` to the deployed Web base URL.
2. Configure the IdP's entity ID for Cantilune, POST callback, and signing settings as described in [Enterprise browser sign-in](../../../../packages/experimental/space-peer-auth/README.md#enterprise-browser-sign-in).
3. In the Space member sign-in dialog, select enterprise SSO, complete the IdP challenge, and confirm that the Space shows the expected member.
