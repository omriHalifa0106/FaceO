// src/lib/timeout.ts — give up on requests that never answer.

const REQUEST_TIMEOUT_MS = 45_000;

/** The request never got an answer: the connection is the suspect, not the photo. */
export const networkError = (message: string) => Object.assign(new Error(message), { code: 'NETWORK' });

export function withTimeout<T>(promise: PromiseLike<T>, ms = REQUEST_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    Promise.resolve(promise),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(networkError('The request timed out')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
