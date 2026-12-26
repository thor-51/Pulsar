'use strict';

/** A dependency failed or took too long. Reported to our own caller as 502 or 504. */
class DependencyError extends Error {
  constructor(dependency, status, reason) {
    super(`${dependency} ${reason}`);
    this.name = 'DependencyError';
    this.dependency = dependency;
    this.status = status;
  }
}

/** POST to another service. 4xx answers are returned, because they're answers, not failures. */
async function call(dependency, url, body, timeoutMs) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json();
    if (res.status < 500) {
      return { status: res.status, data };
    }
  } catch (err) {
    const timedOut = err.name === 'TimeoutError';
    throw new DependencyError(
      dependency,
      timedOut ? 504 : 502,
      timedOut ? `didn't answer within ${timeoutMs} ms` : 'is unreachable'
    );
  }
  throw new DependencyError(dependency, 502, `answered ${res.status}`);
}

module.exports = { call, DependencyError };
