/**
 * Minimal per-key async mutex (single process).
 *
 * Serializes critical sections that read-then-write a counter, e.g. the
 * Free plan's 3-active-services cap: without serialization, two concurrent
 * publishes could both count 2 active services and both proceed.
 *
 * Like the rate limiter, state is per-process: for multi-instance
 * deployments put a shared lock (Redis) in front as well.
 */
const queues = new Map();

/**
 * Runs `fn` after any previously scheduled `withLock` for `key` settles.
 * Returns `fn`'s result; rejections propagate to the caller.
 *
 * @param {string} key
 * @param {() => Promise<any>} fn
 */
export function withLock(key, fn) {
  const previous = queues.get(key) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  // Tail used for chaining + cleanup; absorbs rejections so the queue never
  // breaks and no unhandled rejection is raised here.
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  queues.set(key, tail);
  tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}
