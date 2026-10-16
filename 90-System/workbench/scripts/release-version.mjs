// Exact 1.0/1.1 product versions plus the historical vX.Y.Z protocol.
export function validReleaseVersion(value) {
  return (
    typeof value === "string" &&
    (value === "1.0" ||
      value === "1.1" ||
      /^v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(value))
  );
}
export function validStateVersion(value) {
  return (
    typeof value === "string" &&
    (value === "1.0" || value === "1.1" || /^v\d+\.\d+\.\d+$/.test(value))
  );
}
