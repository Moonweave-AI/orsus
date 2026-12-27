---
kind: upgrade-guide
description: "The Desktop sidebar browser now saves downloads and can grant site permissions that it refused before."
---

# Review what websites may do in the sidebar browser

English | [中文](guide.zh.md)

## Change

Before, the Desktop sidebar browser cancelled every download and refused every permission request. Now downloads go to the system download folder, and camera, microphone, location, notification, clipboard and full-screen requests are put to the person. Other permissions are still refused. This browser is also the one agents drive.

## Migration

1. If your policy depended on downloads being blocked, restrict the download folder or destinations with operating-system or network controls; there is no setting to block downloads.
2. Answer each permission question for the site that asks.
3. Verify by downloading a test file and finding it in the download folder.
