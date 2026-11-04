// Only use when the candidate migration is installed. On publication, the
// operation must change to published atomically with the existing intake row,
// so the same bytes are not counted twice.
export const largeUploadReservationSql = `(SELECT COALESCE(sum(json_extract(payload,'$.byteLength')),0)
  FROM material_large_upload_operations WHERE owner_id=? AND json_extract(payload,'$.createdAt')>=? AND state!='published')`;
