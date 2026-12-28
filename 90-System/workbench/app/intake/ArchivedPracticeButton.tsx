import { useState, useEffect } from "react";
import { Sparkles, ClipboardCheck } from "lucide-react";
import { Button } from "../../components/ui/button";
import { ControlIcon } from "../../components/control-icon";
import { createLearningClient } from "../../lib/learning/client";
export function ArchivedPracticeButton({
  accountId,
  csrfToken,
  materialId,
  inspect,
  revision,
  onPractice,
}: {
  accountId: string;
  csrfToken: string;
  materialId: string | null;
  inspect: boolean;
  revision?: string;
  onPractice: (materialId?: string) => void;
}) {
  const [read, setRead] = useState<{
    materialId: string;
    state: "ready" | "empty" | "unknown";
  } | null>(null);
  useEffect(() => {
    if (!inspect || !materialId || !accountId) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    void createLearningClient({
      accountId,
      csrfToken,
      signal: controller.signal,
    })
      .initial(materialId)
      .then((value) => {
        if (!controller.signal.aborted)
          setRead({
            materialId,
            state: value?.questions.length ? "ready" : "empty",
          });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setRead({ materialId, state: "unknown" });
      })
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [accountId, csrfToken, materialId, inspect, revision]);
  const state = read?.materialId === materialId ? read.state : "unknown";
  return (
    <Button
      data-first-practice="archived-practice"
      data-question-readiness={state}
      disabled={!materialId}
      title={!materialId ? "这份资料还没有可打开的练习入口" : undefined}
      data-material-version-id={materialId ?? undefined}
      onClick={() => materialId && onPractice(materialId)}
    >
      <ControlIcon icon={state === "empty" ? Sparkles : ClipboardCheck} />
      {state === "ready"
        ? "选择题目开始练习"
        : state === "empty"
          ? "准备练习"
          : "查看练习准备"}
    </Button>
  );
}
