"use client";
import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "../../components/ui/button";
import { ControlIcon } from "../../components/control-icon";
import { createIntakeClient } from "../../lib/intake/client";
import {
  failedTextBatchRetryCopy,
  failedTextBatchRetryDialogEvent,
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
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const operation = useRef<{ id: string; revision: string } | null>(null);
  useEffect(() => {
    let active = true;
    void client
      .failedTextBatchRetryQuote(intakeId)
      .then((value) => {
        if (active) setQuote(value);
      })
      .catch(() => {});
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
  if (!quote?.eligible)
    return message ? <span role="status">{message}</span> : null;
  const copy = failedTextBatchRetryCopy(quote);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        onClick={() => {
          setMessage("");
          setOpen(true);
        }}
      >
        <ControlIcon icon={RefreshCw} />
        {copy.title}
      </Button>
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
              failedTextBatchRetryDialogEvent("cancel", quote, "");
              setOpen(false);
            }}
          >
            {copy.cancel}
          </Button>
          <Button
            type="button"
            disabled={busy}
            onClick={() => {
              if (busy || !quote.eligible) return;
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
      {message && <span role="status">{message}</span>}
    </>
  );
}
