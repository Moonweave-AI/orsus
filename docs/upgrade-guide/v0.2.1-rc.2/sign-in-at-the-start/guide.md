---
kind: upgrade-guide
description: "Orsus asks for a sign-in once at the start; pages inside the app offer none."
---

# Sign-in only at the start

English | [中文](guide.zh.md)

## Change

- Pages inside Orsus have no button that signs in to Orsus, switches the account, or switches the Space member. Orsus asks at the start, and again only after a sign-out or when a sign-in has ended.
- `ctx.uiSpaceMembers.openSignIn()` is replaced by `retry()`, which reads the Space and its member again and opens the sign-in of the start when there is still no member.
- `@moonweaveai/orsus-client-ui-primitives` exports `MemberPageNotice` and `memberPageRetry` instead of `MemberSignInGate` and `signInOpener`.

## Migration

1. Replace calls of `uiSpaceMembers.openSignIn()` with `uiSpaceMembers.retry()`.
2. Replace `MemberSignInGate` with `MemberPageNotice` and pass `onRetry` instead of `onSignIn`.
3. Remove sign-in buttons for Orsus from your own pages. Sign-ins to other services stay with the page that needs them.
