/** Promise-based delay for the browser (node:timers/promises is not available here). */
export const setTimeout = (ms: number): Promise<void> => new Promise((resolve) => globalThis.setTimeout(resolve, ms));
