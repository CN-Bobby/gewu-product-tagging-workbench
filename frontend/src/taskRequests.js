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

// Each owner keeps one sequence. Late success and failure are both discarded.
export function latestRequest() {
  const gate = createRequestGate();
  return {
    async run(load, apply, report) {
      const current = gate.issue();
      let result;
      try {
        result = await load();
      } catch (error) {
        if (current()) report(error);
        return;
      }
      if (current()) return apply(result);
    },
    cancel: gate.invalidate,
  };
}

// Schedule only after the previous request settled, including after a transient error.
export function pollTask(load, apply, report, delay) {
  const request = latestRequest();
  let stopped = false;
  let timer;
  async function refresh() {
    const keepPolling = await request.run(load, apply, report);
    if (!stopped && keepPolling !== false) timer = setTimeout(refresh, delay);
  }
  void refresh();
  return () => {
    stopped = true;
    request.cancel();
    clearTimeout(timer);
  };
}
