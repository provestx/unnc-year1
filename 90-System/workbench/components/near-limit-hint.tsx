export function NearLimitHint({ value, max }: { value: string; max: number }) {
  if (value.length < Math.min(Math.ceil(max * 0.9), Math.max(0, max - 20)))
    return null;
  return (
    <small className="char-limit-hint">
      {value.length}/{max}
    </small>
  );
}
