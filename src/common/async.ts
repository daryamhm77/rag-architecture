/**
 * Consumes an async iterator item by item. Equivalent to `for await`, written
 * as recursion to follow the project's no-raw-loop convention; each step
 * resumes from a microtask, so the call stack does not grow.
 */
export async function forEachAsync<TItem>(
  iterator: AsyncIterator<TItem>,
  fn: (item: TItem) => void | Promise<void>,
): Promise<void> {
  const next = await iterator.next();
  if (next.done) return;
  await fn(next.value);
  await forEachAsync(iterator, fn);
}
