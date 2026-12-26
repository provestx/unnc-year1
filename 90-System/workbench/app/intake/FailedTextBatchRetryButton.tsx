"use client";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogCancel,
  AlertDialogAction,
  AlertDialogFooter,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { ControlIcon } from "../../components/control-icon";
import type { createIntakeClient } from "../../lib/intake/client";
import {
  buildFailedTextBatchRetryConfirm,
  failedTextBatchRetryCopy,
  failedTextBatchRetryMode,
  failedTextBatchRetryQuoteStatus,
  safeQuoteAttemptId,
} from "../../lib/intake/failed-text-batch-retry";

type Props = {
  client: ReturnType<typeof createIntakeClient>;
  intakeId: string;
  revision: string;
  onRefresh: () => void;
  fallback?: ReactNode;
  disabled?: boolean;
};
type Quote = Awaited<ReturnType<Props["client"]["failedTextBatchRetryQuote"]>>;

export function FailedTextBatchRetryButton(props: Props) {
  return (
    <RecoveryAction key={props.intakeId + ":" + props.revision} {...props} />
  );
}

function RecoveryAction({
  client,
  intakeId,
  onRefresh,
  fallback,
  disabled,
}: Props) {
  const [quote, setQuote] = useState<Quote | null>(null);
  const [phase, setPhase] = useState<
    "checking" | "ready" | "unavailable" | "saving" | "unknown" | "accepted"
  >("checking");
  const [check, setCheck] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const description = useId();
  const attempt = useRef<{ fingerprint: string; id: string } | null>(null);
  const running = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    let active = true;
    mounted.current = true;
    void client.failedTextBatchRetryQuote(intakeId).then(
      (value) => {
        if (!active) return;
        setQuote(value);
        setPhase("ready");
      },
      () => {
        if (active) setPhase("unavailable");
      },
    );
    return () => {
      active = false;
      mounted.current = false;
    };
  }, [client, intakeId, check]);

  const mode = failedTextBatchRetryMode(quote);
  const copy = failedTextBatchRetryCopy(quote);
  const submit = async () => {
    if (
      !mode ||
      !quote?.fingerprint ||
      running.current ||
      disabled ||
      phase !== "ready"
    )
      return;
    running.current = true;
    setConfirming(false);
    setPhase("saving");
    // The server fingerprint binds the owner, source, revision and retry
    // policy. Reloads recheck that proof before offering an explicit retry.
    const key = "intake-recovery:v1:" + quote.fingerprint;
    let id =
      attempt.current?.fingerprint === quote.fingerprint
        ? attempt.current.id
        : null;
    try {
      id ??= safeQuoteAttemptId(sessionStorage.getItem(key));
    } catch {}
    id ??= crypto.randomUUID();
    attempt.current = { fingerprint: quote.fingerprint, id };
    try {
      sessionStorage.setItem(key, id);
    } catch {}
    try {
      await client.retryFailedTextBatch(
        buildFailedTextBatchRetryConfirm(quote, id),
      );
      try {
        sessionStorage.removeItem(key);
      } catch {}
      if (mounted.current) setPhase("accepted");
    } catch {
      if (mounted.current) setPhase("unknown");
    } finally {
      running.current = false;
      if (mounted.current) onRefresh();
    }
  };
  if (phase === "checking") return <span role="status">正在核对处理进度…</span>;
  if (phase === "saving") return <span role="status">正在恢复处理进度…</span>;
  if (phase === "accepted")
    return <span role="status">已继续处理，已完成的内容会保留。</span>;
  if (
    phase === "ready" &&
    !quote?.eligible &&
    quote?.refusal === "not_eligible"
  )
    return <>{fallback}</>;
  if (phase !== "ready" || !mode)
    return (
      <>
        <span role="status">
          {phase === "unknown"
            ? "暂时无法确认处理结果，请先核对进度。"
            : failedTextBatchRetryQuoteStatus(quote, phase === "unavailable")}
        </span>
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            setPhase("checking");
            setQuote(null);
            setCheck((value) => value + 1);
            onRefresh();
          }}
        >
          <ControlIcon icon={RefreshCw} />
          核对进度
        </Button>
      </>
    );
  return (
    <>
      <span role="status" id={description}>
        {copy.description}
      </span>
      <Button
        type="button"
        variant="outline"
        disabled={disabled}
        aria-describedby={description}
        aria-haspopup={mode === "settled" ? "dialog" : undefined}
        data-failed-text-batch-retry=""
        onClick={() => {
          if (mode === "settled") setConfirming(true);
          else void submit();
        }}
      >
        <ControlIcon icon={RefreshCw} />
        {copy.title}
      </Button>
      {mode === "settled" && (
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent>
            <AlertDialogTitle>继续处理这份资料？</AlertDialogTitle>
            <AlertDialogDescription>{copy.newCharge}</AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel>{copy.cancel}</AlertDialogCancel>
              <AlertDialogAction
                disabled={disabled}
                onClick={() => void submit()}
              >
                {copy.confirm}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
