---
kind: upgrade-guide
description: "Viewers can ask to edit a Session or a file, and a public link can take comments from visitors without an account."
---

# Edit requests for Sessions and files, and comments on public links

English | [中文](guide.zh.md)

## Change

- A guest can ask to edit a Session or a file. Owners and admins decide in the Inbox or on the Space members page. Requests for pages now reach the Inbox too.
- A public link has an **Allow comments** switch. It is off for existing links and for new ones. When it is on, the public page accepts `POST` and its content security policy allows a form that posts to the same origin.
- `publicComments` is a new setting of `@moonweaveai/orsus-experimental-space-peer-auth` with the visitor comment limits.
- The Space store gains the `public_comments` table, and access requests gain a `kind`. Data written before reads as before; an older build does not read the new records.
- The Inbox activity verbs gain `accessRequested`, `accessApproved` and `accessDeclined`.
- `@moonweaveai/orsus-space`: `PublicDocumentLinks.publish` takes a `comments` argument; `accessRequests` rows and decisions cover Sessions and files.

## Migration

1. No action is needed to keep links read-only.
2. A reverse proxy in front of the public page must pass `POST` and the original `Host` header before you turn comments on.
