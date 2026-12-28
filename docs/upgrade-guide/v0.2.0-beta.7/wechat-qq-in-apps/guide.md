---
kind: upgrade-guide
description: "WeChat and QQ settings moved from the Plugins list to the WeChat and QQ app pages."
---

# Find the WeChat and QQ settings under Apps

English | [中文](guide.zh.md)

## Change

Before, the local messages bundle (`@moonweaveai/orsus-experimental-messages-profile`) was listed under Plugins > Plugins, and its page held the OneBot webhook address and secret. Now the list leaves that bundle out. You reach its settings from the WeChat or QQ app page, and the OneBot webhook settings are on the QQ app page. Saved message settings, connections and webhook secrets are unchanged, and so are the profile configuration keys.

## Migration

1. To turn local message reading on or off, or to import and export messages, open Plugins > Apps > WeChat (or QQ) and press Open settings. Old addresses of the bundle page still open it.
2. To create or replace the OneBot webhook secret, open Plugins > Apps > QQ. The address `/api/automations/onebot` is unchanged.
3. Verify that the settings page opens and shows the sources you configured before.
