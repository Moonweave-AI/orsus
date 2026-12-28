---
kind: upgrade-guide
description: "The size of recalled memory follows the model, `defaultTokenBudget` has no default any more, and the hourly model limit of memory doubles and can be changed in the settings."
---

# Check the size and the limit of memory

English | [中文](guide.zh.md)

## Change

Recalled memory was always at most 1,200 or 1,500 tokens. It now takes about 1% of the model's window, between 1,500 and 6,000 tokens. Memory settings offer automatic, small, medium, and large (`recallSize`). `defaultTokenBudget` of the memory tool plugin is optional; a value you set still wins.

Memory may now ask its models 1,200 times and use 10,000,000 tokens in an hour; before, it was 600 times and 5,000,000 tokens. Unchanged text is not summarised again, so most people use far less. Memory settings change the number or remove the limit (`modelCallsPerHour`, where `0` means no limit). A refresh that you start yourself is not held back by the limit.

Subagents, messages between agents, and scheduled runs now recall memory too.

## Migration

1. To keep the old size, set `defaultTokenBudget: 1500` on the memory tool plugin.
2. To keep the old limit, choose 600 calls per hour in Memory settings.
3. Open Memory settings after an hour of work and check the calls used in the last hour.
