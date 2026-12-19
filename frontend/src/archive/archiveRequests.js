export function createRequestGate() {
  let sequence = 0;
  return {
    issue() {
      const ticket = ++sequence;
      return () => ticket === sequence;
    },
    invalidate() {
      sequence++;
    },
  };
}
