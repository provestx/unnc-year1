import type { LargeRangeImageRenderer } from "./large-range-image-browser";

const reviewed = new WeakMap<object, LargeRangeImageRenderer>();
// Server-only witness: a reviewed model pair and intake assembly must use the
// same trusted renderer before either can process range-based images.
export function bindLargeRangeImageRenderer(
  pair: object,
  renderer: LargeRangeImageRenderer,
): void {
  reviewed.set(pair, renderer);
}
export function matchesLargeRangeImageRenderer(
  pair: object,
  renderer: LargeRangeImageRenderer,
): boolean {
  return reviewed.get(pair) === renderer;
}
