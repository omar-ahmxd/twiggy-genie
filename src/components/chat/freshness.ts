/** Tells whether an answer from the server may still be shown. A slow read must not cover a newer change. */
export function createFreshness() {
  let changes = 0;
  let reads = 0;
  return {
    changed() { changes++; },
    startRead() {
      const before = changes;
      const id = ++reads;
      return () => before === changes && id === reads;
    },
  };
}
