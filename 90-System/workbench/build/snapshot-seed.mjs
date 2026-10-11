import crypto from "node:crypto";
// Build outside the live row and publish only a complete JSON value. Statement
// boundaries (including a failed upload) never expose an empty/partial snapshot.
export function snapshotSeed(payload, schema = "") {
  const quote = (s) => "'" + s.replaceAll("'", "''") + "'",
    staged = "publishing-" + crypto.randomUUID();
  let sql =
    schema +
    "\nINSERT INTO workbench_snapshot(id,payload) VALUES(" +
    quote(staged) +
    ",'');\n";
  const points = Array.from(payload);
  for (let i = 0; i < points.length; i += 12000)
    sql +=
      "UPDATE workbench_snapshot SET payload=payload||" +
      quote(points.slice(i, i + 12000).join("")) +
      " WHERE id=" +
      quote(staged) +
      ";\n";
  sql +=
    "INSERT INTO workbench_snapshot(id,payload) SELECT 'personal',payload FROM workbench_snapshot WHERE id=" +
    quote(staged) +
    " AND json_valid(payload) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload;\n";
  sql += "DELETE FROM workbench_snapshot WHERE id=" + quote(staged) + ";\n";
  return sql;
}
