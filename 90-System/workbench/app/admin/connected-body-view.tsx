"use client";

import { useCallback, useMemo } from "react";
import {
  adminBodyResourcesResponseSchema,
  adminBodyTargetResponseSchema,
} from "../../lib/stage2-contracts";
import {
  AdminBodyView,
  type AdminBodyDirectory,
  type AdminBodyInput,
} from "./body-view";

// Stable transports preserve the current selection across ordinary page updates.
// AdminBodyView still discards its entire memory scope on account/grant changes.
export function ConnectedAdminBodyView({
  csrfToken,
  accessKey,
  suggestedUsername,
  enabled,
}: {
  csrfToken: string;
  accessKey: string;
  suggestedUsername?: string;
  enabled: boolean;
}) {
  const readBody = useCallback(
    (input: AdminBodyInput) =>
      fetch("/api/local/v2/admin/body", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": csrfToken,
        },
        body: JSON.stringify(input),
      }),
    [csrfToken],
  );
  const directory = useMemo<AdminBodyDirectory>(
    () => ({
      async lookup(username) {
        const response = await fetch(
          "/api/local/v2/admin/body-target?" +
            new URLSearchParams({ username }),
          { credentials: "same-origin", cache: "no-store" },
        );
        if (!response.ok) throw new Error("BODY_TARGET_UNAVAILABLE");
        return adminBodyTargetResponseSchema.parse(await response.json())
          .target;
      },
      async list(accountId, cursor) {
        const query = new URLSearchParams({ accountId });
        if (cursor) query.set("cursor", cursor);
        const response = await fetch(
          "/api/local/v2/admin/body-resources?" + query,
          {
            credentials: "same-origin",
            cache: "no-store",
          },
        );
        if (!response.ok) throw new Error("BODY_RESOURCES_UNAVAILABLE");
        return adminBodyResourcesResponseSchema.parse(await response.json());
      },
    }),
    [],
  );
  return (
    <AdminBodyView
      suggestedUsername={suggestedUsername}
      readBody={readBody}
      directory={directory}
      enabled={enabled && Boolean(csrfToken)}
      accessKey={`${accessKey}:${csrfToken}`}
    />
  );
}
