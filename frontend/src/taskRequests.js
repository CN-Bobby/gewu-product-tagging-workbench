// Each owner keeps one sequence. Late success and failure are both discarded.
export function latestRequest() {
  let sequence = 0;
  return {
    async run(load, apply, report) {
      const ticket = ++sequence;
      let result;
      try {
        result = await load();
      } catch (error) {
        if (ticket === sequence) report(error);
        return;
      }
      if (ticket === sequence) apply(result);
    },
    cancel() {
      sequence++;
    },
  };
}

// Schedule only after the previous request settled, including after a transient error.
export function pollTask(load, apply, report, delay) {
  const request = latestRequest();
  let stopped = false;
  let timer;
  async function refresh() {
    await request.run(load, apply, report);
    if (!stopped) timer = setTimeout(refresh, delay);
  }
  void refresh();
  return () => {
    stopped = true;
    request.cancel();
    clearTimeout(timer);
  };
}
