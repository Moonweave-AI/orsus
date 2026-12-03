# Stage 2 decisions

The owner accepted decisions D1 to D13 of the plan on 2026-12-03 ([plan section 21](../references/plan.md#21-decisions-for-the-owner)). This file lists what the owner still has to answer or do; the Lead appends parked items here in plain language.

## Waiting for the owner

1. **D1 cap amounts.** Set the monthly cap and its sub-caps (recordings, the Stage 1 trial and drill, pack trials, nightly benchmarks) and the daily idle cap per resident. Until then no paid model, media or benchmark call runs. Recommendation: a monthly total with a fixed share per suite, and a per-resident idle cap of 20% of that resident's daily budget.
2. **D9 hosted image provider.** Name the provider the owner already pays for (OpenAI, Google, or BFL or fal). Until then `media-cloud` is built and tested with recorded responses only.
3. **D10 Figma Dev seats.** Say whether the owner has them. Until then the design pack uses Penpot only.
4. **D3 owner action.** Install Apple `container` on the owner's Mac (macOS 27.2, arm64) and say when it is done. Until then S1-5 and the macOS half of G-S1 stay parked; Linux CI work continues.

5. **Stage 1 decisions (S0-5).** Five Stage 1 items still need an answer. Each has a recommended answer; reply with "accept S0-5" or change any of them.
   - **14-day trial and recorded drill (Stage 1 gates G2 and G3).** Both spend money. Recommendation: run them together with the `pack-life` trial once the D1 caps exist, inside the "Stage 1 trial and drill" sub-cap. Until then G2 and G3 keep their simulated gate reports and stay marked as simulated.
   - **`bus_envelope` recording.** A first recording of this Session source needs a live API call. Recommendation: record it inside the D1 recording sub-cap; until then keep the unit tests and the persistence acknowledgement as the coverage.
   - **`client-ui-knowledge`.** v7 removed the other two removal candidates (`a2a`, `rituals`); this package still provides the palette question mode and the knowledge page controller. Recommendation: keep it experimental and review it again in the S9 promotion review.
   - **Browser frame-time budgets.** The Inbox and org chart frame-time budgets are measured but not enforced. Recommendation: set `ORG_VIEWS_ENFORCE_BUDGETS=1` after five runs on the CI benchmark runner, done by the Lead in S9 together with the Stage 2 benchmarks.
   - **Credential names never granted.** Today a sensitive credential name with no grant record is readable by every resident until its first grant. Stage 2 puts residents in their own environments behind the credential gateway (S1-10). Recommendation: change the default to deny, so a name with no grant record is unreadable by residents until a grant exists, and implement it in S1-10; this is a behavior change and gets an upgrade guide.

## Parked by the Lead

None yet.
