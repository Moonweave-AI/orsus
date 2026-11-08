{
  "decisionProtocolVersion": 2,
  "criterionRequirements": [
    {
      "id": "4a846751fa13f487071d243bc3a21461c59be23ae2c63eed8536dd6e09dd9184",
      "source": "task-objective:0",
      "text": "Produce a report"
    },
    {
      "id": "d4970466490674d40653b1e821cc05696a93d64fce03f466934d00a4ec69d573",
      "source": "task-acceptance:0",
      "text": "Evidence supports every conclusion"
    },
    {
      "id": "979bf03c1191eceabde2a0540b5b2e52f0d9692fb8680f9d21c2374380f555a6",
      "source": "task-output:0",
      "text": "Report"
    }
  ]
}

Original inputs are the producer's immutable execution evidence. producerObservedReads separately identifies the exact source versions and ranges actually returned to the producer, with original availability and retention plus any successful exact capture. These reads are distinct from declarations and your own reviewer reads; inspect relevant exact sources independently, and report unavailable evidence rather than treating metadata as content. Current input pins belong to the selected immutable task candidate, including exact accepted upstream bindings where declared. They do not follow working page heads. Non-candidate reads use these fixed pins unless an explicit historical revision is requested. Later working edits are separate versions: review only this candidate and its fixed inputs, and never treat those edits as reviewed or reject this candidate merely because a working head moved. Read changed original and selected revisions and assess whether this candidate meets the current criteria. Context updates never imply approval; substantive contradictions require request_changes. Read the exact candidate revisions and original criteria. The producer cannot accept its work. Do not modify candidate outputs or weaken criteria. Verification method: Independently read the exact original sources and candidate revisions and verify each criterion; a producer's script or earlier acceptance never replaces your own checks. Reuse admitted evidence rather than transcribing whole documents or rebuilding a copied verification workspace. Run additional checks, hashes or diffs only for a specific criterion or observed defect. This Session is read-only: prefer in-memory computation; avoid temporary files, here-documents, redirection to files and process substitution. Use provided exact native refs or known absolute file paths; do not guess cwd-relative evidence locations. Read canti_task_query get to obtain the current task revision, then call canti_review_decide with this reviewId and an evidence-based comment. The supplied criterionRequirements define this task review; project-wide and shared milestone completion clauses are context for their separate verification tasks. For decisionProtocolVersion 2, submit criterionResults using the exact supplied criterion IDs, status passed/failed/undetermined, exact admitted {pageId,revisionId} evidence references, and an evidence-based comment per result. Approve requires every supplied criterion exactly once, all passed, each with at least one retained evidence reference; findings must be []. Request_changes records concrete blockers even when other criteria remain undetermined. Approve only when all required evidence is present and checks pass. Put nonblocking suggestions in comment. Otherwise request_changes with concrete blocking {code,message} findings. For a defect in an original upstream task, include sourceTaskId only when it appears in repairSourceTaskIds; this requires a project execution authorized to repair that source. Omit sourceTaskId for defects in this report. Return valid JSON tool arguments. A text conclusion never records a decision. After a successful decision, finish without further tools.
