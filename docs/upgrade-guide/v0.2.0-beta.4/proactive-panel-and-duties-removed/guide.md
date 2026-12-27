---
kind: upgrade-guide
description: "The activity button, the proactive-agent panel and the profile duties field are removed, and the Dreamer is off."
---

# Move proactive work to each agent's profile

English | [中文](guide.zh.md)

## Change

The top-right activity button and its proactive-agent panel are gone; who works now is on Home, and an agent's computer opens from the composer's device pill. The `duties` field and tab of person and agent profiles are removed: workspace actions no longer accept or return it. Stored values stay in the file but are not shown or written. The organization profile sets `dreamerAutoEnabled: false`, so no agent posts check-in cards unasked.

## Migration

1. Remove `duties` from programs that write profiles.
2. For work an agent does on its own, open its profile, switch on **Works on its own**, and set instructions, interval and daily limit.
3. To keep the Dreamer, set `dreamerAutoEnabled: true` for `@moonweaveai/orsus-experimental-heartbeat` in your overlay.
4. Verify with **Try now** on the profile.
