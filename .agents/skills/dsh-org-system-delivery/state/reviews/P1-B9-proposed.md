# Proposed P1-B9 design amendment

The model tools need the caller's resident identity. The P1-B9 manifest depends on P1-B2, which validates charter changes. The current resident service has no Session-to-resident lookup. P1-B3 supplies the durable thread binding. Use a lookup owned by the resident package that resolves the tool's calling Session against that binding. Add P1-B3 as a dependency. Refuse calls from unbound Sessions, including ordinary forks, and from archived residents. Both tools operate on the resolved resident without accepting a resident id as input.

The `charter_revisions` table currently keys applied revisions by resident id and revision number. Two drafts can propose the same next revision, and either can race with an applied revision. The draft reason also needs a durable home for the future inbox item. Give each draft a separate key `draft:<draftId>` backed by a branded `CharterProposalId`. A draft stores its resident, base revision, full candidate charter at the proposed next revision, reason, authenticated proposer, and creation time. An agent proposer carries its resident and Session ids. The draft writes no approval and never advances the resident's active revision. A draft cannot satisfy the integrity check for an applied revision.

Migrate the `resident` domain atomically from version 1 to 2, adding `state: 'applied'` to every existing revision and retaining each key, charter, approval, and timestamp. A refused migration preserves version 1. New applied revisions continue to use their numbered keys.

Validate draft charter content against the charter schema and reference and autonomy rules. Check the base revision when writing the draft. No approval is required to write a draft. In P2, the inbox item refers to the stored draft id. Approval may apply a draft only against its recorded base revision and through the existing charter amendment validation. If the charter has advanced, keep the draft as history and ask the proposer to submit a new one.

P1-B9 remains parked pending the identity dependency and approval of the draft record design.
