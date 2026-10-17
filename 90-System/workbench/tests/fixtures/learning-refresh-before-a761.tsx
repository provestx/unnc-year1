/* eslint-disable */
// @ts-nocheck -- AST-only historical source; surrounding React bindings are intentionally omitted.
// Exact AST-node extraction from a761b5e76f1cd27af81fd0ead97cf7432357b2fe
// Source: 90-System/workbench/app/learning/PrivateLearningPanel.tsx (BoundPrivateLearningPanel).
// invalidateReads did not exist in this baseline; do not invent old behavior.
export function BoundPrivateLearningPanel() {
  const refreshHistory = async (scope: LearningScope) => {
    const historyRead = ++scope.historyRead;
    const value = await scope.client.history();
    if (
      !scope.controller.signal.aborted &&
      scopeRef.current === scope &&
      historyRead === scope.historyRead
    )
      setHistory(value);
  };
  const showSession = async (
    value: LearningSession,
    scope: LearningScope,
    preserveDraft = false,
  ) => {
    if (scope.controller.signal.aborted) return;
    setSession(value);
    setQuestionId((previous) =>
      value.source.questions.some((q) => q.questionId === previous)
        ? previous
        : (value.source.questions[0]?.questionId ?? ""),
    );
    if (!preserveDraft) setAnswer("");
    setMastery([]);
    if (presentation === "history" || value.mode === "drill") return;
    try {
      const items = await scope.client.mastery(value.source.selection);
      if (!scope.controller.signal.aborted) setMastery(items);
    } catch {
      if (!scope.controller.signal.aborted)
        setError("作答记录已读取，掌握情况暂未读取完成。");
    }
  };
  const mutate = async (
    route?: LearningRoute,
    input?: LearningMutationInput,
  ) => {
    const scope = scopeRef.current;
    if (!scope || inProgress.current) return;
    if ((route === "open" || route === "archive") && !allowReplacement())
      return;
    if (route)
      preserveOperationDraft.current =
        route === "grade" || route === "cancel" || route === "restore";
    inProgress.current = true;
    setBusy(true);
    setWriting(true);
    setError("");
    setNotice("");
    try {
      const result =
        route && input
          ? await scope.queue.perform(route, input)
          : await scope.queue.retry();
      if (scope.controller.signal.aborted) return;
      setPending(false);
      setConflict(false);
      await showSession(result.session, scope, preserveOperationDraft.current);
      if (scope.controller.signal.aborted) return;
      setNotice("本人的练习记录已保存并核对。");
      try {
        await refreshHistory(scope);
      } catch {
        if (!scope.controller.signal.aborted)
          setError("作答记录已保存并核对，练习列表暂未刷新，请重试刷新列表。");
      }
    } catch (failure) {
      if (!scope.controller.signal.aborted) {
        setPending(scope.queue.hasPending);
        setConflict(scope.queue.hasConflict);
        setError(
          failure instanceof LearningClientError &&
            failure.code === "USAGE_LIMIT"
            ? "批改额度不足，此轮未发送。作答已保留，请在额度恢复后继续核对原操作。"
            : scope.queue.hasConflict
              ? "本题保存因练习状态变化被拒绝，未保存的作答已保留。请刷新当前练习，核对后再决定是否保存。"
              : scope.queue.hasPending
                ? "此次操作尚未核对完成。请继续核对原操作，完成前暂不能改写答案。"
                : "操作未完成，请重试。",
        );
      }
    } finally {
      inProgress.current = false;
      if (!scope.controller.signal.aborted) {
        setBusy(false);
        setWriting(false);
      }
    }
  };
}
