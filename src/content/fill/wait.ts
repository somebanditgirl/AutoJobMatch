// Waiting for the page without fixed sleeps (AGENTS §5.5): a
// MutationObserver re-checks the condition on every change, with a timeout.

export function waitFor<T>(check: () => T | null | undefined | false, opts: { root?: Node; timeoutMs?: number } = {}): Promise<T | null> {
  const first = check();
  if (first) return Promise.resolve(first);
  const root = opts.root ?? document.documentElement;
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: T | null) => {
      if (done) return;
      done = true;
      observer.disconnect();
      clearTimeout(timer);
      resolve(v);
    };
    const observer = new MutationObserver(() => {
      const v = check();
      if (v) finish(v);
    });
    observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
    const timer = setTimeout(() => { finish(null); }, opts.timeoutMs ?? 2_000);
  });
}
