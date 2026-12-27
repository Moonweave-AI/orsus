---
kind: upgrade-guide
description: "Pages no longer frame local or private addresses, and link previews can pass a VPN's stand-in addresses."
---

# Check embedded addresses in pages

English | [中文](guide.zh.md)

## Change

An embed block no longer frames `localhost`, names ending in `.local` or `.internal`, private IP addresses, or the address Orsus itself is served from. This includes a local development server.

Some VPNs answer every name with an address from 198.18.0.0/15. Link previews refused these before. Now a link that a person pastes or reloads is fetched; agent calls and automatic repair still need the VPN permission for this computer, which agent computers' network settings also use.

## Migration

1. Find pages that embed a local or private address and replace the embed with a link, or open the address in the Sidebar Browser.
2. Under such a VPN, allow the VPN in the network panel of an agent computer if agents should also preview links. Allowing it means Orsus cannot check whether a name leads into your own network.
3. Verify by pasting a public link into a page.
