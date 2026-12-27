---
kind: upgrade-guide
description: "A saved SSH secret now works only for the profile and login it was typed for, and callers can no longer name a vault entry."
---

# Enter SSH secrets again after changing a login

English | [中文](guide.zh.md)

## Change

Before, an SSH profile or request could name any vault entry in `credentialRef`. Now Orsus names the entry itself and binds it to the profile, host, port, user, sign-in method and, for a passphrase, the key file. Changing one of them needs the secret again. A request that carries `credentialRef` is refused with `ssh-profiles/secret-reference-refused`, and profile views no longer contain it. An entry that Orsus wrote earlier for a single profile is bound automatically; a hand-named or shared entry is removed from the profile.

Profile views add `remembered`, `setup` and `limit`; `upsertProfile` accepts `remember`; an ad-hoc request accepts `secretOf` and `authMethod`; `testConnection` can return `hostKey` and accepts `trustFingerprint`.

## Migration

1. Remove `credentialRef` from every call to the `sshProfiles` Remote service. Send `secret` instead, with `remember: false` to keep it in memory only.
2. To reuse a saved secret in an ad-hoc request, send `secretOf` with the profile and the same server, login and key file.
3. Open each SSH profile and enter the password or passphrase where Orsus reports that none is saved.
4. Verify with `testConnection`.
