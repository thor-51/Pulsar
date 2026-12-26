'use strict';

const { URLS } = require('./clients');

const SKUS = ['widget', 'widget', 'widget', 'gadget', 'gadget', 'sold-out'];

/**
 * Sends checkouts at a steady rate without waiting for answers. Waiting would slow the load
 * down exactly when the system is struggling, and hide the problem.
 */
function startLoad(perSecond = 25) {
  const counts = { sent: 0, ok: 0, rejected: 0, failed: 0 };
  let n = 0;
  const timer = setInterval(async () => {
    counts.sent += 1;
    n += 1;
    try {
      const res = await fetch(`${URLS.gateway}/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sku: SKUS[n % SKUS.length], quantity: 1 }),
        signal: AbortSignal.timeout(5000),
      });
      await res.arrayBuffer();
      counts[res.status >= 500 ? 'failed' : res.status >= 400 ? 'rejected' : 'ok'] += 1;
    } catch {
      counts.failed += 1;
    }
  }, 1000 / perSecond);
  return { counts, stop: () => clearInterval(timer) };
}

module.exports = { startLoad };
