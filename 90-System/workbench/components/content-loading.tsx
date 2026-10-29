import "./content-loading.css";

/** A content-shaped placeholder for initial reads, with one accessible status. */
export function ContentLoading({
  label,
  rows = 2,
}: {
  label: string;
  rows?: number;
}) {
  return (
    <div className="content-loading" role="status">
      <span className="content-loading-label">
        {label}
        <span aria-hidden="true" className="content-loading-dots">
          ···
        </span>
      </span>
      <div aria-hidden="true" className="content-loading-rows">
        {Array.from({ length: rows }, (_, index) => (
          <div className="content-loading-row" key={index}>
            <span className="content-loading-line content-loading-title" />
            <span className="content-loading-line content-loading-meta" />
          </div>
        ))}
      </div>
    </div>
  );
}
