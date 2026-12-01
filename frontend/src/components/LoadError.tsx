/**
 * A compact inline error/retry affordance, visually distinct from the `.empty`
 * "not available" state. Used where a fetch genuinely failed and the user can
 * try again. When `onRetry` is provided a small retry button is shown.
 */
export function LoadError({
  message,
  onRetry,
}: {
  message?: string;
  onRetry?: () => void;
}) {
  return (
    <div className="load-error">
      <span>{message ?? "Couldn't load — tap retry."}</span>
      {onRetry && (
        <button type="button" className="btn btn-sm" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}
