# Cantilune UI v3 — complete flow catalog

Every journey a user can take, mapped to today's code. The v3 lab implements each flow as a clickable path over an in-memory store, so create → list → open → revise → history → archive/delete → restore actually works. Source of the mapping: `research/inventory.md` (read it for file paths).

Status legend per step: **live** = Remote and UI exist today (v3 restyles/re-lays-out); **ui-gap** = Remote/service exists, no UI (v3 designs the UI, landing adds a client caller); **be-gap** = no backend (v3 designs it and labels it "needs backend" in the inspector; never shown as if shipped).

Every screen in the lab carries an inspector record: owning package, slot/panel id, component files to change or add, Remote methods, locale namespace, status.

## Cross-cutting states (every list/detail/form screen must show them)
loading (skeleton rows, never a lone spinner) · empty first-run (one sentence + one primary action) · empty filtered (clear filters) · error + retry (inline notice, keeps last data) · offline/reconnecting (ConnectionIndicator) · forbidden (member lacks role: explain + who can grant) · Host lacks optional method (control hidden or disabled with reason) · revision conflict (show theirs/mine, reload) · quota/limit · optimistic create with undo toast · destructive confirm (RiskConfirmation for irreversible; undo toast for reversible) · long list (virtualized, sticky group headers).

## A. Entry and identity
| ID | Flow | Steps | Status / Remotes |
|---|---|---|---|
| A1 | First launch (desktop) | welcome window: brand + three choices (sign in · create account · use own API key) → provider & model (key path) → main window → in-app onboarding: welcome → credit → purpose → process → done → Home | live: desktop `WelcomePage`, `DesktopOnboarding`; `account.*` |
| A2 | Create account | email + password (strength, show/hide) or Google/GitHub/Apple → browser hand-off with copy-link fallback → return page (success auto-closes; expired/denied/timeout states) → profile name/avatar | live: `account.register`, `startOAuth`, `startSignIn`, `cancelSignIn`, `updateLocalProfile` |
| A3 | Sign in | same surface, sign-in tab; wrong password, locked/rate-limited, offline, cancel | live: `signInWithPassword` |
| A4 | Forgot password | email → "check your inbox" → set new password | be-gap (no Remote) |
| A5 | Session expiry / sign out | expiry banner → re-auth sheet without losing work; sign-out confirm → welcome | live: `signOut`, `watch` |
| A6 | Account & usage | profile, balance, usage board, bonus notice | live: `getProfile`, `getBalance`, `usageReport`, `ackBonusNotified` |
| A7 | Space member sign-in (remote Host) | Space login (name+password or SAML) vs loopback local-owner auto-bind (no gate) | live: `login`, `loginSaml`, `spaceMemberSearch/localOwner` |

## B. Space
| ID | Flow | Steps | Status |
|---|---|---|---|
| B1 | Create Space | sidebar + → name & icon/accent → purpose → confirm → done: next steps (invite, link folder, hire agent, settings) | live: `space.createSpace`, `SpaceCreationWizard` |
| B2 | Switch / browse Spaces | sidebar Space tree, Space switcher, recent | live: `listSpaces`, `snapshot` |
| B3 | Space settings | rename · accent · linked folders (attach/detach/sync) · archive · (delete) | rename/archive ui-gap (`renameSpace`, `setArchived`); mounts live; delete be-gap |
| B4 | Members | list → invite (name, temp password, role) → change role → rename → reset password → remove; invitee first sign-in | invite/role/remove live; `resetPassword` ui-gap |
| B5 | Pages & docs | new page → edit blocks → comment/resolve → share/audience → revision history → restore revision → trash → restore/sweep | live: `createPage`, `editBlocks`, `addComment`, `pageRevisions`, `trashPage`, `untrashPage`; hard delete ui-gap |
| B6 | Databases & views | define database → add property → saved views (table/board/calendar/timeline/gallery/chart) → form submit | live except `addProperty` ui-gap |

## C. Projects and tasks
| ID | Flow | Steps | Status |
|---|---|---|---|
| C1 | Create project | Projects & tasks → New project (name, goal, owner, members, optional folder) → project overview | live: `saveProject`, `applyProject` |
| C2 | Project overview & revise | health, progress, milestones, people/roles edit (autosave) → map / timeline / graph views → activity | live: `readProject`, `graphOverview/Expand/Inspect`; archive be-gap |
| C3 | Quick capture | Home capture / ⌘K "new task" → title → lands in Inbox project → triage later | live: `uiSpaceNewTask` |
| C4 | Create & assign task | task composer: title, description, project, assignee (human or agent), due, priority → peek | live: `saveTask` |
| C5 | Plan & run | open task → agent drafts plan → accept/drop items → run → live progress → outputs | live: `savePlan`, `acceptPlanItem`, `dropPlanItem`, `startRun`, `taskOutputHistory` |
| C6 | Review & accept | run finished → review evidence/diff → accept or request changes → done; reopen; cancel | live: `acceptRun`, `rejectPreview`, `requestNativeReview`, `transitionTask`, `reopenTask`, `cancelTask` |
| C7 | Task views | list (grouped) · board (drag status) · timeline · workload · calendar | live (`client-ui-space-views`) |

## D. Collaboration
| ID | Flow | Steps | Status |
|---|---|---|---|
| D1 | New conversation | hero (workspace, agent preset, model) → compose (attach, @file/@session, plan mode, permission) → stream → stop/queue | live: `session.create`, `prompt` |
| D2 | Tool calls, approvals, questions | tool rows expand → approval takes over composer (allow once/always/deny, detail) → agent question card → plan review | live: `ui-tool`, `ui-approval`, `ui-user-questions`, `ui-plan` |
| D3 | Deliverables & review | changed files → diff review tab → accept; presented files | live: `ui-deliverables` |
| D4 | Manage sessions | rename · pin · fork · archive/unarchive · search · (delete) | live; delete be-gap |
| D5 | Space chat | channel list → thread → post → message → task · reassign/freeze/escalate · (create channel) | live; channel create be-gap |
| D6 | Inbox triage | sections by kind → open item → approve/reject/done · later · reply · undo; keyboard j/k/a/r/e | live: `inbox/list`, `decide`, `setLater`, `reply` (optional) |
| D7 | Ask knowledge | ⌘K Ask → answer with sources → save as page / make task | live: `knowledgePage/*` |

## E. Organization and workforce
| ID | Flow | Steps | Status |
|---|---|---|---|
| E1 | Org chart | circles → roles → holders (human/agent), heartbeat, autonomy; detail drawer | live: `orgChart/getChart` |
| E2 | Create & edit circle | new circle (name, purpose, parent) → edit → (archive) | create live (optional); edit/archive be-gap |
| E3 | Roles & assignment | add role → assign holder → hand off → end assignment → vacancy | ui-gap (`createRole`, `assign`, `handoffAssignment`, `endAssignment` service only, no Remote) |
| E4 | Hire an agent | requisition (circle, role, standing/temporary, duties, budget, autonomy) → owner decision (Workforce or Inbox) → assembly progress → probation | live: `createRequisition`, `decideRequisition`; revise ui-gap |
| E5 | Probation & review | day grid, scorecard, hidden tests → decision due → pass / extend / improve / end | read-only live; transitions ui-gap (service only) |
| E6 | Resident profile | charter (draft → approval) · duties · autonomy matrix & caps · memory facts (correct) · threads · pause | live: `residentProfile/*`, `draftCharter`, `correctFact` |
| E7 | Offboarding | preview impact → reason → handoff of duties → proposal → owner decides → execution (resume on failure) → archived receipt | live: `previewOffboarding`, `startOffboarding`, `resumeOffboarding`, `decideProposal` |
| E8 | Rehire | archived list → propose rehire → decide | live: `proposeRehire` |

## F. Automation and goals
| ID | Flow | Steps | Status |
|---|---|---|---|
| F1 | Scheduled automation | New → sentence builder (when · what · who · approve?) → dry run → save → enable/pause → run history → edit (revision check) → delete + undo | live: `schedule.*`, `automationsPage/save,test,history,deleteRule` |
| F2 | Rule automation | trigger metric/event → conditions → actions → approval → test → save | live (rules provider) |
| F3 | Goals | north star (edit) → objective create → key results → check-in (manual KRs) → edit/delete | create/check-in live (optional); north-star/edit/delete ui-gap (service only) |
| F4 | Session goal | /goal → GoalBar → pause/resume/complete/clear | live: `goals.*` |

## G. Insight
| ID | Flow | Steps | Status |
|---|---|---|---|
| G1 | Signals | radar + story feed → filter/relevance → open story → save/make task; sources | stories live; source config be-gap |
| G2 | Dashboards | list → create → add/arrange cards → rewrite summary → share | live: `dashboardPage/*` |

## H. System
| ID | Flow | Steps | Status |
|---|---|---|---|
| H1 | Settings | general (theme, accent, density, font, language, default permission) · account · models (add provider, key, models) · built-in plugins (shell, agent loop, subagent, web search, tools) · agent presets · shortcuts (record, conflict) | live |
| H2 | Plugins | browse/search market → detail → install (source dialog → approval → progress) → enable/disable → configure → remove | live |
| H3 | Command palette | ⌘K → jump/create/search sessions/ask → keyboard | live |
| H4 | Right sidebar | files → preview (md/code/pdf/office/image) · terminal · browser · plan · diff review | live |
| H5 | Desktop chrome | update available → mandatory update → quit confirm → offline indicator | live |
