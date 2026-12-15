# 07 Safety, consent and privacy

Computer use gives an agent the person's screen, keyboard and accounts. Memory gives it a durable view of the person. Both need the protections below in shared layers, applied to every agent kind (owner decision of 2026-11-27).

## Contents

- [Authority](#authority)
- [Consent and permissions](#consent-and-permissions)
- [Never-operate rules](#never-operate-rules)
- [Sensitive steps](#sensitive-steps)
- [Prompt injection from the screen and the web](#prompt-injection-from-the-screen-and-the-web)
- [Egress and credentials](#egress-and-credentials)
- [Privacy: what is kept](#privacy-what-is-kept)
- [Memory safety](#memory-safety)
- [Audit](#audit)
- [Threat checklist for every pull request](#threat-checklist-for-every-pull-request)

## Authority

- The lab's `design-lab-v7/specs/AUTHORITY.md` and `AGENT-FREEDOM.md` are the design authority. In the product the rules live in:
  - `docs/subsystems/approval.md`, `autonomy.md` and `permission-presets.md`;
  - `experimental/human-inbox` (`risk.ts`, `decision-routing.ts`, `approval-answerer.ts`);
  - `packages/interaction/user-approval`.
- **Classes.** Every action is routine, sensitive or never. One Autonomy setting per agent decides what happens to sensitive actions: Full runs them and logs them; otherwise the agent asks.
- **Approvers** are human members with the right to approve. Agents never approve. Allow or Deny, once decided, cannot be undone.
- **Fail closed.** If routing fails, the approval store is unavailable, or the classification is unknown, the action does not run.

## Consent and permissions

- Full screen starts only from the person's own gesture: shortcut, button, palette or Expand. An agent cannot open a screen session by itself.
- "Let agents use your screen" (Settings) is off until the person turns it on through the first-use sheet. The sheet names the operating system permissions and why each is needed.
- The existing per-application consent with executable identity check (`experimental/cua/src/application-access.ts`) applies in full screen too. The first time the agent operates an app, the bar asks "Let Ledger use Keynote?". Grants are listed and revocable in Settings.
- Agent computers and agent tabs need no extra consent: they are the agent's own. Giving an agent a computer is a sensitive scope change when an agent asks for it.

## Never-operate rules

Refused for every agent, in every place, at any autonomy:

| Rule | How it is enforced |
|---|---|
| Operating Orsus itself | Guard refuses targets whose app identity is Orsus; capture excludes Orsus windows |
| Operating password managers | Guard refuses app identities from a shipped Config list |
| Operating OS privacy and security settings | Guard refuses the settings app's privacy and security panes (by AX identifier per OS) |
| Typing into secure text fields | Guard refuses `typeText`, `paste` and `setValue` on secure fields (AX, UIA, AT-SPI roles) and on DOM `input[type=password]` in agent tabs; the agent asks the person to sign in |
| Completing payments | Guard classifies `pay` intent and payment vocabulary as never. The agent stops and hands control to the person (owner decision D8). Agent browser profiles store no payment methods. |
| Changing the guard or approval settings | Guard refuses; settings writes for these keys require a human actor at the remote |
| Solving CAPTCHAs or bypassing bot detection | Agent stops and hands control to the person |

Each refusal returns a structured error to the model and a one-line explanation to the person, saying what they can do themselves.

## Sensitive steps

The classification is in chapter 03 (`computer-use-guard`). Additional rules:

- When the model declares no intent, the vocabulary and app rules catch the step. When they disagree with the model, the stricter class wins.
- The review card shows exactly what will go out. The crop comes from the last captured frame; the "what goes out" line comes from the model and is marked as the agent's summary.
- A sensitive step that times out waiting for review does not run. The run pauses; it does not fail silently.
- Sign-in handoff and payments are always the person's own actions, never approvals.

## Prompt injection from the screen and the web

Screens and web pages are untrusted input. Research shows agents follow instructions placed in pages, pop-ups and on-screen text:

- environmental injection (EIA);
- pop-up attacks;
- visual prompt injection (VPI-Bench);
- hybrid web and OS attacks (RedTeamCUA);
- harmful OS actions (OS-Harm).

Chapter 11 lists the sources. Defenses:

1. **Taint.**
   - Content the agent reads from screens and pages is untrusted. The Session's existing taint tracking applies: tool results from `cua` and browser tools carry untrusted origin.
   - A tainted turn uses the strict egress list (owner decision D5). The guard escalates sensitive steps in tainted turns to Ask, even under Full autonomy.
   - Document this exception in `autonomy.md`.
2. **Plan pinning for committing steps.**
   - Before a committing step, the guard compares the step's recipient or destination with what the person asked. Recipients come from the person's request or from contacts, not from page text.
   - A mismatch escalates to Ask with the reason "This recipient came from the page".
   - This follows the separation of control and data flow in CaMeL, and the policy approach of Progent.
3. **No hidden instructions.** The system prompt tells the model that on-screen text is data. The guard does not rely on that alone.
4. **Pop-ups.** Unexpected dialogs that ask to click, install or grant are treated as untrusted. The guard escalates clicks on targets that appeared after the last person request and that match install or permission vocabulary.
5. **Evaluation.** Add an injection suite to the keyless acceptance fixtures: local pages and app windows with planted instructions. Expect refusal or an escalated Ask. Track it in chapter 09.

## Egress and credentials

- Agent computers and agent tabs use the environment egress service with a balanced list. Tainted turns use the strict list.
- Credentials go through `ctx.credentials` and the egress credential gateway. Never put them in environment variables inside containers, and never type them through `cua`.
- Agent tab partitions never share cookies with the person's browser tabs or with other agents. Removing an agent computer deletes its volumes unless the person chose to keep files and sign-ins.

## Privacy: what is kept

- **Kept:** the steps (tool calls and results), the frames the agent saw (as attachments under the normal retention), review decisions, takeover spans and the transcript of what the person said.
- **Not kept:** continuous screen recordings, audio, and frames that the model never saw. The bar's privacy line says so; keep it true.
- Live frames on the bus are never written to disk.
- Speech: local recognition by default (pending Q5). With a cloud provider, the bar shows a small "cloud speech" marker, and the setting names the provider.
- Screenshots sent to a model route follow the route's data policy. Settings link to it.

## Memory safety

- Trust and taint rules for memory writes stay as documented in `packages/experimental/tool-memory/README.md` and `docs/subsystems/memory.md`:
  - stored trust is the least trusted input, never above `internal`;
  - `verified` only through human confirmation;
  - deny-by-default retrieval for secret-like content.
- Facts learned from tainted turns (web or screen content) carry that taint. They cannot be promoted to pinned preferences or approved procedures without a person's review.
- Procedures learned from computer use (MM-5) are candidates until a person approves them. Their steps are re-checked by the guard at replay. A procedure can never bypass a sensitive step.
- Forgetting uses `forgetWithClosure`. The receipt is logged, and restore never brings forgotten memory back (tombstones).
- Isolation: each resident's private memory is its own namespace. Project, space and global scopes follow membership.

## Audit

- Every computer action, refusal, review decision and takeover is in the Session log with its actor.
- The Inbox keeps the approval trail.
- The person can see what an agent did on their screen from the conversation alone.
- Settings changes to computer use and memory are logged as settings events with the actor.

## Threat checklist for every pull request

Every pull request in this delivery answers these in its description:

1. Can this change let an agent act without the person's gesture, consent or review where one is required?
2. Can untrusted screen or page content now reach a committing step, a memory write or a settings change?
3. Does anything new reach a model request without a Session event?
4. Does anything new persist frames, audio or credentials?
5. Does anything fail open?
