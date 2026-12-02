// UI only. Export serialization keeps its own format.
export function displayNumber(options) {
  return new Intl.NumberFormat('ja-JP', { ...options, useGrouping: false });
}
