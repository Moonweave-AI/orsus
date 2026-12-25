---
kind: upgrade-guide
description: "Inbox, Docs and Projects put their actions in the page bar, several controls change accessible names, Conversation message actions appear on hover, and a new Agent stores the automatic look its dialog previewed."
---

# Page bars and control names follow one layout

English | [中文](guide.zh.md)

## Change

Pages share one top bar: the page name or breadcrumbs at the leading edge, page actions before the Assistant button. The changes affect users and automation that finds controls by accessible name.

- Inbox shows "Inbox" with the waiting count in the page bar, followed by Filter and sort, Mark all done or Mark all read, and More. The category pills below the tabs are removed; categories stay in the Filter and sort menu. An empty count reads "Nothing is waiting on you".
- A Docs page bar shows Comments, Share and "Page actions". Source and Outline are entries of the Page actions menu instead of bar buttons.
- Projects tabs no longer show item counts, and the Space name no longer prefixes page breadcrumbs.
- Summary appears only on the Conversation. On other pages the right-panel toggle appears only while the right sidebar is open.
- The Conversation status line names the branch seat "Working branch · {branch}" and the device seat "Work in · {device}"; neither shows a chevron.
- In dark themes, focus rings use the accent, menus are opaque, and message bubbles nearly match the canvas.
- In a Conversation, the transcript lines up with the input card, the header state is tinted text after its dot, and activity rows such as "Used 2 tools" have no border.
- On devices with hover, the time and copy actions of every message, including the latest reply, appear on hover or keyboard focus.
- The agent avatar beside a reply stays still and shows its state with the presence dot; agent motion stays on seats, rosters and the avatar picker.
- In windows 1024px and wider, closing the sidebar hides it. The 56px rail is removed, and the reopen button sits at the start of the page bar.
- On Desktop, a Conversation without a chosen mode shows work details as Detailed, as on Web, instead of Standard.
- A new Agent created with "Auto" stores the look its dialog previewed for the name. Agents created before keep their automatic look.

## Migration

1. Open Inbox categories from Filter and sort, and Source or Outline from a Docs page's Page actions menu.
2. Update automation and tests that query the removed category pills, the Docs "More" button, tab counts, or the previous branch and device seat names. Hover a message or focus it before clicking Copy.
3. To keep the earlier Desktop presentation, choose Standard under Work details in Settings → General.
4. To confirm, open Inbox and a Docs page, check that their actions sit in the top bar, then create an Agent with "Auto" and check that its avatar matches the dialog preview.
