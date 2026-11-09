---- MODULE FollowupGradeSessionBroken ----
\* Scratch mutant used only to prove the check can fail.
\* It is not a description of the current code. Do not use it as the default.
EXTENDS FollowupGradeSession

\* Mutant: "查看上次批改状态" invents a new operation and charges again.
BrokenDoubleCharge ==
  /\ visible
  /\ ui = "pending"
  /\ inflight = "none"
  /\ charged' = charged + 1
  /\ UNCHANGED <<session, guided, answered, job, delivery, reserved, queue,
                 inflight, ui, visible, conflictId, leaked, recoverPort,
                 commits, crashed>>

BrokenNext == Next \/ BrokenDoubleCharge
BrokenSpec == Init /\ [][BrokenNext]_vars
====
