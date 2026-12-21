"use client";
import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "../../components/ui/button";
import { ControlIcon } from "../../components/control-icon";
import { createIntakeClient } from "../../lib/intake/client";
import {
  failedTextBatchRetryCopy,
  failedTextBatchRetryDialogEvent,
  failedTextBatchRetryQuoteStatus,
} from "../../lib/intake/failed-text-batch-retry";

export function FailedTextBatchRetryButton({
  client,
  intakeId,
  revision,
  onRefresh,
}: {
  client: ReturnType<typeof createIntakeClient>;
  intakeId: string;
  revision: string;
  onRefresh: () => void;
}) {
  const [quote, setQuote] = useState<Awaited<
    ReturnType<typeof client.failedTextBatchRetryQuote>
  > | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(
    failedTextBatchRetryQuoteStatus(null, false),
  );
  const dialog = useRef<HTMLDialogElement>(null);
  const operation = useRef<{ id: string; revision: string } | null>(null);
  useEffect(() => {
    let active = true;
    setLoadFailed(false);
    setQuote(null);
    setMessage(failedTextBatchRetryQuoteStatus(null, false));
    void client
      .failedTextBatchRetryQuote(intakeId)
      .then((value) => {
        if (!active) return;
        setQuote(value);
        setLoadFailed(false);
        setMessage(failedTextBatchRetryQuoteStatus(value, false));
      })
      .catch(() => {
        if (!active) return;
        setQuote(null);
        setLoadFailed(true);
        setMessage(failedTextBatchRetryQuoteStatus(null, true));
      });
    return () => {
      active = false;
    };
  }, [client, intakeId, revision]);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);
  const copy = failedTextBatchRetryCopy(quote);
  const eligible = Boolean(quote?.eligible);
  const status = message || failedTextBatchRetryQuoteStatus(quote, loadFailed);
  if (!eligible) return status ? <span role="status">{status}</span> : null;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={busy || !eligible}
        data-failed-text-batch-retry=""
        onClick={() => {
          if (!eligible) return;
          setMessage("");
          setOpen(true);
        }}
      >
        <ControlIcon icon={RefreshCw} />
        {copy.title}
      </Button>
      {eligible && (
        <dialog
          ref={dialog}
          className="processing-item-dialog"
          onClose={() => setOpen(false)}
        >
          <p>{copy.newCharge}</p>
          <p>{copy.syntax}</p>
          <div className="processing-item-actions">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                failedTextBatchRetryDialogEvent("cancel", quote!, "");
                setOpen(false);
              }}
            >
              {copy.cancel}
            </Button>
            <Button
              type="button"
              disabled={busy}
              onClick={() => {
                if (busy || !quote?.eligible) return;
                const attempt =
                  operation.current?.revision === quote.revision
                    ? operation.current
                    : { id: crypto.randomUUID(), revision: quote.revision };
                operation.current = attempt;
                setBusy(true);
                const input = failedTextBatchRetryDialogEvent(
                  "confirm",
                  quote,
                  attempt.id,
                );
                if (!input) return;
                void client
                  .retryFailedTextBatch(input)
                  .then(() => {
                    setOpen(false);
                    setQuote(null);
                    onRefresh();
                  })
                  .catch(() => {
                    setMessage("未能确认这次重做，请查看最新状态。");
                    onRefresh();
                  })
                  .finally(() => setBusy(false));
              }}
            >
              {copy.confirm}
            </Button>
          </div>
        </dialog>
      )}
      {status && <span role="status">{status}</span>}
    </>
  );
}
