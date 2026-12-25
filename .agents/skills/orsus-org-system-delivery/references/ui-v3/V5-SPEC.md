# Orsus UI v5 — declutter and align with native Orsus agent mode (binding; overrides V4 where they differ)

Owner feedback on v4 (verbatim intent):
1. Far too many buttons and boxes — "everywhere you look there are frames", uncomfortable to look at.
2. Not aligned with agent mode: in a group (channel) conversation, each agent's reply should look like the conversation window's agent turn, not like a chat-app bubble. Agent creation and similar agent processes must likewise go through the agent/conversation mode.
3. Settings are opened from the avatar (account menu) — the most native Orsus way — not from a nav item or an invented page. Stop "randomly re-arranging" native Orsus patterns.

## A. Native Orsus patterns to follow (do not invent alternatives)
Read the native code in the owner checkout `<owner checkout>` (read-only; branch `moonweave/agent-harness`) and today's screenshots `current/64-账号菜单.png`, `current/28-设置.png`, `current/40-会话.png`.
- Sidebar (native `packages/client/ui-sidebar`): brand row; `sidebar.command` search/command row (⌘K); panel navigation; lower pane = the work tree (`sidebar.workspaces`: Spaces, then local workspaces with their Sessions nested, with search / filter / new-session icons on the "工作 / Work" header); bottom `sidebar.settings` seat = the account launcher (avatar + name). There is NO Settings item in the navigation.
- Account menu (native `ui-settings-account` `AccountMenu`): clicking the avatar row opens a small menu above it: Settings (⌘,), Feedback, Sign out. Before sign-in the row shows "More" with an ellipsis.
- Settings (native `ui-settings-general` `SettingsRoot`): opens in the main column (also ⌘,) with a left section list and a content column, a top-right "Open config file" action and a close (×). Sections in native order: Account & usage, Appearance, Autonomy, Privacy, General, Models, Built-in plugins, Agent presets, Shortcuts. Account & usage = avatar, name, id, usage stats strip, token activity heatmap, sign out.
- Conversation (native `ui-conversation`, `ui-chat`, `ui-tool`, `ui-approval`, `ui-user-questions`, `ui-plan`, `ui-subagent`): assistant turns render with the identity row (`conversation.chat.assistant.identity`), markdown, process/tool rows (DisclosureRow-style, collapsed by default), deliverables; approvals TAKE OVER THE COMPOSER (ApprovalPanel), questions use QuestionComposer, plan review uses PlanReviewPanel; subagent/child transcripts open as read-only conversations with lineage in the header (`SubagentHeaderLineage`, `SubagentReadOnlyComposer`).
- Agent authoring is native Creator mode (`ui-agent-preset`: "the Creator entry starts a Creator-mode task"); scheduled tasks are created in conversation via the `schedule_create` tool card (`ScheduleCreateCard`).

## B. Agent-mode alignment (redesign these flows on the conversation components)
- Channels / group chat: a channel is a multi-participant conversation. Human messages = conversation user messages. Each agent reply = a full conversation assistant turn (identity row with the agent's avatar and name, markdown, collapsed tool/process rows, deliverables, "open run" to view that agent's session as a child transcript with lineage). The composer is the conversation InputBar with an @-target picker (which agent to address). An agent needing approval in a channel shows the ApprovalPanel in that channel's composer. No chat bubbles, no bus cards styled as chat cards.
- Agent creation (E4 hire): "New agent" starts a Creator-mode conversation (a session with the org assembler preset). Flow inside the conversation: user describes the need → assistant asks clarifying questions (QuestionComposer) → assistant drafts the charter/requisition (PlanReviewPanel with role, circle, duties, autonomy, budget, probation) → owner approves via ApprovalPanel (scope + budget) → assembly progress as tool rows → final deliverable card "<agent> joined on probation" linking to the profile. The form remains only as "Edit details" inside the plan review. Inbox requisition items open this same conversation.
- Same principle for: offboarding (conversation with handoff plan review + approval), charter edits (draft in conversation → approval), automation creation (conversation → ScheduleCreateCard / rule card → enable), task runs (Run opens the agent session; the task peek shows a compact live run strip linking to it), Ask (answer as an assistant turn). Agent profile "Message" opens a conversation with that agent.

## C. Declutter rules (apply everywhere)
1. No box around page sections. A page is canvas + content; sections are separated by spacing (32–40px) and a section title. Cards are allowed only for (a) repeated objects in a grid (plugins, project gallery, board cards) and then as borderless tiles with a hover background, and (b) floating layers (menus, popovers, dialogs, sheets, toasts, the composer).
2. KPIs are a plain row: label (12px text-3) above number (24–30px), separated by space — no boxes, no borders. A sparkline may sit under the number.
3. Charts sit on the canvas with a title and legend; no frame, no background panel.
4. Lists are flat rows: no border per row, hover background only; a hairline only between groups. Group headers are text.
5. Buttons: at most ONE filled button per view (the primary action). Everything else is a ghost/text button or an icon button; row actions appear on hover/focus; rarely used actions go into a "…" menu. No outlined buttons in toolbars. No button rows of 3+ visible actions.
6. Filters and tabs: plain text tabs with an underline indicator; filter pills without borders (selected = tinted text + soft background); search = borderless input with a leading icon on the canvas.
7. Status: dot + text (no pill background) except "Needs you" and errors.
8. Sidebar: no boxed workspace card and no usage card (usage lives in Settings → Account & usage, and a one-line hint in the account menu); workspace switcher is a plain row; active nav item = soft background, no shadow.
9. Forms: fields with subtle sunken fill and no border; labels above; group with spacing and section titles, not boxes.
10. Detail pages: properties as a simple two-column label/value list in the side column, no card.
Keep the v4 palette, type scale, avatars, illustrations and chart kit; remove the chrome around them.
