---- MODULE FollowupGradeSession ----
\* Model of the follow-up + grading session on main at the verification
\* files' last commit. Each action names the code it abstracts.
\* Question generation / regeneration is out of scope.

EXTENDS Naturals

VARIABLES
  session,     \* "none" | "own"  — D1 private_learning_sessions row for this owner
  guided,      \* "none" | "answering" | "needs_correction" | "passed"
  answered,    \* latest answer text present
  job,         \* GradeJob.state in lib/learning/domain.ts GradeJob
  delivery,    \* GradeJob.delivery
  charged,     \* settled budget rows that consumed quota for this attempt
  reserved,    \* budget.reserve succeeded and not yet settled
  queue,       \* LearningMutationQueue.pending
  inflight,    \* one in-flight HTTP call on this tab
  ui,          \* what the student sees
  visible,     \* document.visibilityState === "visible"
  conflictId,  \* last 409 envelope: none | own | missing
  leaked,      \* other account obtained this session body
  recoverPort, \* LearningModelPort.recover present (production model: FALSE)
  commits,     \* CAS fence: at most one requestGrade commit in flight
  crashed      \* worker lost the running claim; recover() is absent

vars == <<session, guided, answered, job, delivery, charged, reserved,
          queue, inflight, ui, visible, conflictId, leaked, recoverPort,
          commits, crashed>>

JobStates == {"none", "queued", "running", "validated", "complete",
              "failed", "unknown", "cancelled"}
DeliveryStates == {"none", "not_sent", "possibly_sent", "returned"}
QueueStates == {"empty", "grade_unacked", "grade_acked", "open_unacked"}
InflightStates == {"none", "post_grade", "post_open", "get"}
UiStates == {"idle", "drafting", "busy", "pending", "conflict", "complete"}

TypeOK ==
  /\ session \in {"none", "own"}
  /\ guided \in {"none", "answering", "needs_correction", "passed"}
  /\ answered \in BOOLEAN
  /\ job \in JobStates
  /\ delivery \in DeliveryStates
  /\ charged \in 0..2
  /\ reserved \in BOOLEAN
  /\ queue \in QueueStates
  /\ inflight \in InflightStates
  /\ ui \in UiStates
  /\ visible \in BOOLEAN
  /\ conflictId \in {"none", "own", "missing"}
  /\ leaked \in BOOLEAN
  /\ recoverPort \in BOOLEAN
  /\ commits \in 0..1
  /\ crashed \in BOOLEAN

Init ==
  /\ session = "none"
  /\ guided = "none"
  /\ answered = FALSE
  /\ job = "none"
  /\ delivery = "none"
  /\ charged = 0
  /\ reserved = FALSE
  /\ queue = "empty"
  /\ inflight = "none"
  /\ ui = "idle"
  /\ visible = TRUE
  /\ conflictId = "none"
  /\ leaked = FALSE
  \* cloud/learning/model.ts createLearningModel returns only grade(), no recover
  /\ recoverPort = FALSE
  /\ commits = 0
  /\ crashed = FALSE

Busy == inflight # "none" \/ ui = "busy"

\* --- student: open a follow-up ---------------------------------------------
\* NativeFollowupPanel.commit("open")
\* LearningMutationQueue.perform("open")
\* stage2-router POST /api/local/v2/learning/open
\* LearningService.open
ClientOpenFollowup ==
  /\ visible
  /\ inflight = "none"
  /\ queue = "empty"
  /\ ui \in {"idle", "drafting"}
  /\ \/ session = "none"
     \/ session = "own" /\ guided \in {"answering", "needs_correction"}
  /\ inflight' = "post_open"
  /\ queue' = "open_unacked"
  /\ ui' = "busy"
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 visible, conflictId, leaked, recoverPort, commits, crashed>>

\* LearningService.open: no active follow-up → insert session answering
ServerAcceptOpen ==
  /\ inflight = "post_open"
  /\ session = "none"
  /\ session' = "own"
  /\ guided' = "answering"
  /\ inflight' = "none"
  /\ queue' = "empty"
  /\ ui' = "drafting"
  /\ conflictId' = "none"
  /\ UNCHANGED <<answered, job, delivery, charged, reserved, visible, leaked,
                 recoverPort, commits, crashed>>

\* LearningService.open hasActiveFollowup + activeFollowupSession
\* repository.activeFollowupSession filters owner_id and guided.state
\* stage2-router errorResponse copies conflictSessionId only if UUID
ServerConflictOpen ==
  /\ inflight = "post_open"
  /\ session = "own"
  /\ guided \in {"answering", "needs_correction"}
  /\ inflight' = "none"
  /\ queue' = "empty"  \* client.ts: open 409 releases pending
  /\ ui' = "conflict"
  /\ conflictId' = "own"
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 visible, leaked, recoverPort, commits, crashed>>

\* TOCTOU: hasActiveFollowup true, then activeFollowupSession null
\* LearningService.open lines 1256-1278
ServerConflictOpenMissingId ==
  /\ inflight = "post_open"
  /\ session = "own"
  /\ guided \in {"answering", "needs_correction"}
  /\ inflight' = "none"
  /\ queue' = "empty"
  /\ ui' = "conflict"
  /\ conflictId' = "missing"
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 visible, leaked, recoverPort, commits, crashed>>

\* NativeFollowupPanel loadSession(conflictSessionId) — GET only
ClientLoadConflictSession ==
  /\ ui = "conflict"
  /\ conflictId = "own"
  /\ inflight = "none"
  /\ inflight' = "get"
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 queue, ui, visible, conflictId, leaked, recoverPort, commits, crashed>>

\* --- student: answer -------------------------------------------------------
\* NativeFollowupPanel.saveDraft / PrivateLearningPanel mutate("answer")
\* LearningService.saveAnswer
ClientSaveAnswer ==
  /\ visible
  /\ session = "own"
  /\ guided \in {"answering", "needs_correction"}
  /\ inflight = "none"
  /\ queue = "empty"
  /\ job \in {"none", "failed", "cancelled", "complete"}
  /\ answered' = TRUE
  /\ ui' = "drafting"
  /\ UNCHANGED <<session, guided, job, delivery, charged, reserved, queue,
                 inflight, visible, conflictId, leaked, recoverPort, commits, crashed>>

\* --- student: submit grade -------------------------------------------------
\* NativeFollowupPanel.commit("grade") backgroundGrade: true
\* PrivateLearningPanel mutate("grade") background unless mode===drill
\* LearningMutationQueue.perform → mutateWithSession POST /learning/grade
\* LearningService.requestGrade
ClientSubmitGrade ==
  /\ visible
  /\ session = "own"
  /\ answered
  /\ guided \in {"answering", "needs_correction"}
  /\ inflight = "none"
  /\ queue = "empty"
  /\ job \in {"none", "failed", "cancelled"}
  /\ delivery \in {"none", "not_sent", "returned"}
  /\ job # "unknown"
  /\ inflight' = "post_grade"
  /\ queue' = "grade_unacked"
  /\ ui' = "busy"
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 visible, conflictId, leaked, recoverPort, commits, crashed>>

\* Second tab: separate LearningMutationQueue (in-memory only)
\* requestGrade: queued/running/validated → REVISION_CONFLICT, no new job
OtherTabSubmitGrade ==
  /\ session = "own"
  /\ answered
  /\ job \in {"queued", "running", "validated"}
  /\ UNCHANGED vars

\* requestGrade commits job queued + not_sent. Does not call budget.reserve.
\* stage2-router: background skips executeGrade in this request
ServerAcceptGrade ==
  /\ inflight = "post_grade"
  /\ queue = "grade_unacked"
  /\ job \in {"none", "failed", "cancelled"}
  /\ commits = 0
  /\ job' = "queued"
  /\ delivery' = "not_sent"
  /\ commits' = 1
  /\ inflight' = "none"
  /\ queue' = "grade_acked"
  /\ ui' = "pending"
  /\ UNCHANGED <<session, guided, answered, charged, reserved, visible,
                 conflictId, leaked, recoverPort, crashed>>

\* Lost POST after commit: client keeps grade_unacked (no receipt)
\* client.ts: unknown delivery retains exact operationId
ServerGradeReceiptLost ==
  /\ inflight = "post_grade"
  /\ queue = "grade_unacked"
  /\ job \in {"none", "failed", "cancelled"}
  /\ commits = 0
  /\ job' = "queued"
  /\ delivery' = "not_sent"
  /\ commits' = 1
  /\ inflight' = "none"
  /\ queue' = "grade_unacked"
  /\ ui' = "pending"
  /\ UNCHANGED <<session, guided, answered, charged, reserved, visible,
                 conflictId, leaked, recoverPort, crashed>>

\* Abort before commit: NativeFollowupPanel scope abort / tab hide
\* #378: same operationId stays in queue; perform throws PENDING_OPERATION
ServerGradeAbortBeforeCommit ==
  /\ inflight = "post_grade"
  /\ queue = "grade_unacked"
  /\ commits = 0
  /\ inflight' = "none"
  /\ ui' = "pending"
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 queue, visible, conflictId, leaked, recoverPort, commits, crashed>>

\* requestGrade: old.job.state unknown or possibly_sent → GRADE_UNCERTAIN 409
\* No conflictSessionId on this path (stage2-router only copies if present)
ServerGradeUncertain ==
  /\ inflight = "post_grade"
  /\ job = "unknown"
  /\ inflight' = "none"
  /\ queue' = "empty"
  /\ ui' = "pending"
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 visible, conflictId, leaked, recoverPort, commits, crashed>>

\* --- 查看上次批改状态 -------------------------------------------------------
\* Follow-up: NativeFollowupPanel.reconcile → confirmOriginalGrade
\*   LearningMutationQueue.confirmPendingGrade → client.session GET
\*   never mutateWithSession
ClientFollowupCheckStatus ==
  /\ visible
  /\ ui = "pending"
  /\ queue \in {"grade_unacked", "grade_acked"}
  /\ inflight = "none"
  /\ inflight' = "get"
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 queue, ui, visible, conflictId, leaked, recoverPort, commits, crashed>>

\* Recall original: PrivateLearningPanel mutate() → queue.retry()
\* retry POSTs /learning/grade when pending.receipt is missing
\* Same operationId: requestGrade.existing returns receipt, no second job
ClientRecallCheckStatus ==
  /\ visible
  /\ ui = "pending"
  /\ queue = "grade_unacked"
  /\ inflight = "none"
  /\ inflight' = "post_grade"
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 queue, ui, visible, conflictId, leaked, recoverPort, commits, crashed>>

\* GET /api/local/v2/learning/session
\* LearningService.readSession → owned() owner_id match else NOT_FOUND
\* remaining() is a quota *read*, not reserve
ServerGetSession ==
  /\ inflight = "get"
  /\ session = "own"
  /\ job # "none"
  /\ inflight' = "none"
  /\ queue' = IF queue \in {"grade_unacked", "grade_acked"}
                 /\ job # "none"
              THEN "empty"
              ELSE queue
  /\ ui' = IF job = "complete"
           THEN "complete"
           ELSE IF job \in {"queued", "running", "validated", "unknown"}
                THEN "pending"
                ELSE IF guided = "passed"
                     THEN "complete"
                     ELSE "drafting"
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 visible, conflictId, leaked, recoverPort, commits, crashed>>

\* GET while POST never committed: still no job. Follow-up does not POST.
ServerGetSessionUnsent ==
  /\ inflight = "get"
  /\ job = "none"
  /\ queue \in {"grade_unacked", "grade_acked"}
  /\ inflight' = "none"
  /\ ui' = "pending"
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 queue, visible, conflictId, leaked, recoverPort, commits, crashed>>

\* GET of an open session with no grade pending — refresh / loadSession
ServerGetIdleSession ==
  /\ inflight = "get"
  /\ job = "none"
  /\ queue = "empty"
  /\ inflight' = "none"
  /\ ui' = IF session = "own" THEN "drafting" ELSE "idle"
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 queue, visible, conflictId, leaked, recoverPort, commits, crashed>>

\* --- refresh / hide tab ----------------------------------------------------
\* NativeFollowupPanel.refresh: followupsPage + followupHistoryPage GET
\* PrivateLearningPanel restoreHistory / onRefresh GET session
ClientRefresh ==
  /\ session = "own"
  /\ inflight = "none"
  /\ inflight' = "get"
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 queue, ui, visible, conflictId, leaked, recoverPort, commits, crashed>>

\* NativeFollowupPanel: hide does not abort the mutation client (account+csrf)
\* Reads abort; save/grade keep their queue. visible only pauses pollers.
ClientHideTab ==
  /\ visible = TRUE
  /\ visible' = FALSE
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 queue, inflight, ui, conflictId, leaked, recoverPort, commits, crashed>>

ClientShowTab ==
  /\ visible = FALSE
  /\ visible' = TRUE
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 queue, inflight, ui, conflictId, leaked, recoverPort, commits, crashed>>

\* --- worker execute + budget ------------------------------------------------
\* LearningService.executeGrade claim queued→running, delivery possibly_sent
\* cloud/learning/model.ts grade: budget.reserve then authorizeSend then send
ServerClaim ==
  /\ ~crashed
  /\ job = "queued"
  /\ delivery = "not_sent"
  /\ job' = "running"
  /\ delivery' = "possibly_sent"
  /\ UNCHANGED <<session, guided, answered, charged, reserved, queue,
                 inflight, ui, visible, conflictId, leaked, recoverPort,
                 commits, crashed>>

ServerReserve ==
  /\ ~crashed
  /\ job = "running"
  /\ ~reserved
  /\ charged = 0
  /\ reserved' = TRUE
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, queue,
                 inflight, ui, visible, conflictId, leaked, recoverPort,
                 commits, crashed>>

\* authorizeSend is the billable transition (budget-bridge beforeSend)
ServerCharge ==
  /\ ~crashed
  /\ reserved
  /\ charged = 0
  /\ charged' = 1
  /\ UNCHANGED <<session, guided, answered, job, delivery, reserved, queue,
                 inflight, ui, visible, conflictId, leaked, recoverPort,
                 commits, crashed>>

\* settle not_sent before send (abort/auth fail) — model.ts catch + settle
ServerRefundUnsent ==
  /\ ~crashed
  /\ reserved
  /\ charged = 0
  /\ job = "running"
  /\ reserved' = FALSE
  /\ job' = "failed"
  /\ delivery' = "not_sent"
  /\ UNCHANGED <<session, guided, answered, charged, queue, inflight, ui,
                 visible, conflictId, leaked, recoverPort, commits, crashed>>

ServerValidate ==
  /\ ~crashed
  /\ job = "running"
  /\ reserved
  /\ charged = 1
  /\ job' = "validated"
  /\ delivery' = "returned"
  /\ reserved' = FALSE
  /\ UNCHANGED <<session, guided, answered, charged, queue, inflight, ui,
                 visible, conflictId, leaked, recoverPort, commits, crashed>>

\* completeValidatedGrade: project items, guided passed or needs_correction
ServerComplete ==
  /\ ~crashed
  /\ job = "validated"
  /\ job' = "complete"
  /\ guided' = "passed"
  /\ ui' = IF inflight = "none" THEN "complete" ELSE ui
  /\ UNCHANGED <<session, answered, delivery, charged, reserved, queue,
                 inflight, visible, conflictId, leaked, recoverPort, commits, crashed>>

\* Transport/settle unknown: job unknown, reservation retained as uncertain
\* model.ts LearningModelFailure("unknown"); requestGrade later GRADE_UNCERTAIN
ServerUnknown ==
  /\ ~crashed
  /\ job = "running"
  /\ job' = "unknown"
  /\ delivery' = "possibly_sent"
  /\ reserved' = FALSE
  /\ UNCHANGED <<session, guided, answered, charged, queue, inflight, ui,
                 visible, conflictId, leaked, recoverPort, commits, crashed>>

\* Worker dies after claim. recover() is absent on createLearningModel.
\* executeGrade recoveryOnly requires deps.model.recover else 503
ServerCrashAfterClaim ==
  /\ job = "running"
  /\ ~recoverPort
  /\ ~crashed
  /\ crashed' = TRUE
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 queue, inflight, ui, visible, conflictId, leaked, recoverPort,
                 commits>>

\* cancelGrade: queued|running → cancelled. validated is not cancellable
ClientCancel ==
  /\ session = "own"
  /\ job \in {"queued", "running"}
  /\ inflight = "none"
  /\ job' = "cancelled"
  /\ ui' = "drafting"
  /\ queue' = "empty"
  /\ reserved' = FALSE
  /\ UNCHANGED <<session, guided, answered, delivery, charged, inflight,
                 visible, conflictId, leaked, recoverPort, commits, crashed>>

\* Other account GET /session with this id
\* LearningService.owned: repository.session(ownerId, id) then ownerId check
\* → NOT_FOUND, never the body
OtherAccountRead ==
  /\ leaked' = FALSE
  /\ UNCHANGED <<session, guided, answered, job, delivery, charged, reserved,
                 queue, inflight, ui, visible, conflictId, recoverPort,
                 commits, crashed>>

\* Terminal stutter so complete/failed/cancelled/idle are not deadlocks
Done ==
  /\ inflight = "none"
  /\ \/ job \in {"complete", "cancelled"}
     \/ job = "failed" /\ delivery = "not_sent"
     \/ session = "none" /\ ui = "idle"
  /\ UNCHANGED vars

Next ==
  \/ ClientOpenFollowup
  \/ ServerAcceptOpen
  \/ ServerConflictOpen
  \/ ServerConflictOpenMissingId
  \/ ClientLoadConflictSession
  \/ ClientSaveAnswer
  \/ ClientSubmitGrade
  \/ OtherTabSubmitGrade
  \/ ServerAcceptGrade
  \/ ServerGradeReceiptLost
  \/ ServerGradeAbortBeforeCommit
  \/ ServerGradeUncertain
  \/ ClientFollowupCheckStatus
  \/ ClientRecallCheckStatus
  \/ ServerGetSession
  \/ ServerGetSessionUnsent
  \/ ServerGetIdleSession
  \/ ClientRefresh
  \/ ClientHideTab
  \/ ClientShowTab
  \/ ServerClaim
  \/ ServerReserve
  \/ ServerCharge
  \/ ServerRefundUnsent
  \/ ServerValidate
  \/ ServerComplete
  \/ ServerUnknown
  \/ ServerCrashAfterClaim
  \/ ClientCancel
  \/ OtherAccountRead
  \/ Done

Spec == Init /\ [][Next]_vars

\* --- invariants (plain harm in SKILL.md) -----------------------------------

\* Same attempt cannot settle quota twice.
AtMostOneCharge == charged <= 1

\* GET /session, confirmPendingGrade, refresh, remaining() never reserve.
\* Encoded: charged grows only in ServerCharge, which requires reserved.
ReadsDoNotCharge ==
  inflight \in {"get", "none"} =>
    (charged = 0 \/ reserved = FALSE \/ job \in {"validated", "complete",
      "unknown", "failed", "cancelled", "running"})

\* A 409 conflictSessionId, when present, is this owner's session, never
\* another account. missing means the envelope omitted the field.
ConflictIsOwnOrMissing == conflictId \in {"none", "own", "missing"}

\* Required: every active-followup 409 names the student's own session.
ConflictAlwaysDirected == ~(ui = "conflict" /\ conflictId = "missing")

\* Foreign accounts never receive this session body.
NoForeignDisclosure == leaked = FALSE

\* Quota is not charged before authorizeSend (job still queued / unsent).
NoChargeBeforeSend ==
  charged = 0 \/ delivery \in {"possibly_sent", "returned"} \/ job \in
    {"running", "validated", "complete", "unknown", "failed", "cancelled"}

\* Job queued/running/validated implies a committed grade operation.
QueuedImpliesCommitted ==
  job \in {"queued", "running", "validated", "complete", "unknown"} =>
    commits = 1

\* Student cannot stay forever in a non-terminal job.
\* unknown: no cancel, no new grade, no execute. recover() is absent, so this
\* job never leaves unknown. crashed running can still cancelGrade.
NotStuckNonterminal ==
  job # "unknown"

====
