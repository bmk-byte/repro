// What each browser says when a request gets no response at all (offline,
// dropped connection, DNS failure). Anchored at both ends so it never matches
// "Failed to fetch dynamically imported module", which is a stale-deploy
// problem with its own recovery (see chunkRecovery.ts).
const NETWORK_FAILURE =
  /^(TypeError: )?(Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?|The network connection was lost\.?)( \([^)]*\))?$/i;

/**
 * True when a request never reached the server. Works for real Error objects
 * and for the plain `{ code, details, hint, message }` objects supabase-js
 * returns. False for anything the server answered, e.g. a permission error.
 */
export function isNetworkError(error: unknown): boolean {
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' && NETWORK_FAILURE.test(message.trim());
}

/**
 * Runs `fn`, retrying only when the network dropped. Use it for reads: a
 * write may have reached the server even though its response was lost, so
 * repeating one could apply it twice. `fn` must throw on failure.
 */
export async function retryOnNetworkError<T>(
  fn: () => Promise<T>,
  delaysMs: number[] = [500, 1500]
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= delaysMs.length || !isNetworkError(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]));
    }
  }
}
