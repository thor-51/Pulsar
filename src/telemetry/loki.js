'use strict';

const Transport = require('winston-transport');

/**
 * Sends logs to Loki in batches. Losing Loki must never hurt the service, so the buffer is
 * bounded (oldest entries go first), pushes back off, and both are counted so an alert can fire.
 */
class LokiTransport extends Transport {
  constructor({
    url,
    labels,
    metrics,
    maxQueue = 5000,
    batchSize = 500,
    intervalMs = 1000,
    ...rest
  }) {
    super(rest);
    Object.assign(this, { url, labels, metrics, maxQueue, batchSize, intervalMs });
    this.queue = [];
    this.failures = 0;
    this.sequence = 0n;
    this.pushing = null;
    metrics.logShipping.set(1);
    this.schedule(intervalMs);
  }

  log(info, callback) {
    // Loki orders by timestamp, so entries in the same millisecond need distinct nanoseconds.
    this.sequence = (this.sequence + 1n) % 1000000n;
    const ts = BigInt(Date.now()) * 1000000n + this.sequence;
    this.queue.push({ ts: ts.toString(), level: info.level, line: JSON.stringify(info) });
    this.trim();
    this.metrics.logQueue.set(this.queue.length);
    callback();
  }

  trim() {
    const excess = this.queue.length - this.maxQueue;
    if (excess > 0) {
      this.queue.splice(0, excess);
      this.metrics.logsDropped.inc(excess);
    }
  }

  schedule(delay) {
    if (this.closed) {
      return;
    }
    this.timer = setTimeout(async () => {
      await this.flush();
      const backoff = Math.min(this.intervalMs * 2 ** this.failures, 15000);
      this.schedule(this.failures ? backoff : this.intervalMs);
    }, delay);
    this.timer.unref();
  }

  flush() {
    this.pushing ||= this.push().finally(() => {
      this.pushing = null;
    });
    return this.pushing;
  }

  async push() {
    while (this.queue.length > 0) {
      const batch = this.queue.splice(0, this.batchSize);
      try {
        await this.send(batch);
        this.failures = 0;
        this.metrics.logShipping.set(1);
      } catch {
        this.failures += 1;
        this.metrics.logPushFailures.inc();
        this.metrics.logShipping.set(0);
        this.queue.unshift(...batch);
        this.trim();
        return;
      } finally {
        this.metrics.logQueue.set(this.queue.length);
      }
    }
  }

  async send(batch) {
    const byLevel = new Map();
    for (const { ts, level, line } of batch) {
      byLevel.set(level, [...(byLevel.get(level) || []), [ts, line]]);
    }
    const streams = [...byLevel].map(([level, values]) => ({
      stream: { ...this.labels, level },
      values,
    }));
    const res = await fetch(`${this.url}/loki/api/v1/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ streams }),
      signal: AbortSignal.timeout(5000),
    });
    await res.arrayBuffer();
    // Retrying a batch Loki calls invalid would block every later one.
    if (!res.ok && res.status !== 400) {
      throw new Error(`Loki answered ${res.status}`);
    }
    if (res.status === 400) {
      this.metrics.logsDropped.inc(batch.length);
    }
  }

  async shutdown() {
    this.closed = true;
    clearTimeout(this.timer);
    await this.flush();
  }
}

module.exports = { LokiTransport };
