'use strict';

const { trace, SpanKind, SpanStatusCode } = require('@opentelemetry/api');

/** A dependency failed or took too long. Reported to our own caller as 502 or 504. */
class DependencyError extends Error {
  constructor(dependency, status, reason) {
    super(`${dependency} ${reason}`);
    this.name = 'DependencyError';
    this.dependency = dependency;
    this.status = status;
  }
}

/**
 * Calls a service inside a span of our own. If the connection never opens, the HTTP client may
 * leave no span at all, and the trace would look as if the caller had failed by itself.
 */
function call(dependency, url, body, timeoutMs) {
  const options = {
    kind: SpanKind.CLIENT,
    attributes: { 'server.address': new URL(url).hostname },
  };
  return trace.getTracer('pulsar').startActiveSpan(`call ${dependency}`, options, async (span) => {
    try {
      return await post(dependency, url, body, timeoutMs);
    } catch (err) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      throw err;
    } finally {
      span.end();
    }
  });
}

/** 4xx answers are returned, because they're answers, not failures. */
async function post(dependency, url, body, timeoutMs) {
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
