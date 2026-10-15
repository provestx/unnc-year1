// Synthetic test-only schema. Never imported by application code or migrated.
export const auditTestSchema = `
CREATE TABLE account_profiles(user_id TEXT PRIMARY KEY REFERENCES auth_users(id),display_username TEXT NOT NULL);
CREATE TABLE account_grant_state(user_id TEXT PRIMARY KEY REFERENCES auth_users(id),revision TEXT NOT NULL);
CREATE TABLE account_capability_grants(user_id TEXT REFERENCES auth_users(id),capability TEXT NOT NULL,revision TEXT NOT NULL,revoked_at TEXT,PRIMARY KEY(user_id,capability));
CREATE TABLE platform_owner(singleton INTEGER PRIMARY KEY CHECK(singleton=1),user_id TEXT UNIQUE REFERENCES auth_users(id),revision TEXT NOT NULL);
CREATE TABLE account_admin_audit(event_id TEXT PRIMARY KEY,request_id TEXT NOT NULL,action TEXT NOT NULL CHECK(action IN ('body_read','administrator_assignment','password_reset')),phase TEXT NOT NULL CHECK(phase IN ('approved','denied','succeeded','failed')),actor_id TEXT,grant_revision TEXT,target_owner TEXT,target_kind TEXT,target_id TEXT,target_revision TEXT,page INTEGER,purpose TEXT,reason TEXT,created_at TEXT NOT NULL);
`;
export const actorId = "11111111-1111-4111-8111-111111111111";
export const otherId = "22222222-2222-4222-8222-222222222222";
export const resourceId = "33333333-3333-4333-8333-333333333333";
export const legacyPracticeId = "44444444-4444-4444-8444-444444444444";
export const bodyAt = "2026-10-12T00:00:00.000Z";
export const bodyMarker = "SYNTHETIC_PRIVATE_BODY_NO_LOG";
export const token = "v2." + "a".repeat(64);
export const origin = "https://audit.synthetic.invalid";
export const taskPayload = JSON.stringify({
  format: "markdown-v1",
  complete: true,
  markdown: bodyMarker,
});
export const taskMapping = {
  kind: "task_body",
  resourceId,
  ownerId: otherId,
  source: "account_task_content",
  storageOwner: otherId,
  legacyId: "site_synthetic_task",
  evidenceRef: "synthetic-proof-1",
  mappingRevision: "map-1",
  windowStart: "2026-10-11T00:00:00.000Z",
  windowEnd: "2026-10-13T00:00:00.000Z",
};

export function sqliteD1(sql, hooks = {}) {
  const queries = [];
  return {
    queries,
    prepare(query) {
      queries.push(query);
      const statement = sql.prepare(query);
      let values = [];
      const api = {
        bind(...input) {
          values = input;
          return api;
        },
        async first(column) {
          const row = statement.get(...values) ?? null;
          await hooks.afterFirst?.(query, values, row);
          return row && column ? row[column] : row;
        },
        async all() {
          return { success: true, results: statement.all(...values) };
        },
        async run() {
          const result = statement.run(...values);
          await hooks.afterRun?.(query, values);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      };
      return api;
    },
  };
}
