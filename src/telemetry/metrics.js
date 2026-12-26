'use strict';

const v8 = require('v8');
const client = require('prom-client');

// 0.3 is the latency SLO threshold in monitoring/slo.json, so it must be a bucket boundary.
const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2.5, 5];

/**
 * One registry per service. The `service` label is added by Prometheus from its target list,
 * so it's also present on `up` when the service is down and can't report anything itself.
 */
function createMetrics() {
  const register = new client.Registry();
  register.setContentType(client.Registry.OPENMETRICS_CONTENT_TYPE); // needed for exemplars
  client.collectDefaultMetrics({ register });
  const registers = [register];

  new client.Gauge({
    name: 'pulsar_heap_limit_bytes',
    help: 'Heap size at which V8 gives up and the process dies',
    registers,
    collect() {
      this.set(v8.getHeapStatistics().heap_size_limit);
    },
  });

  return {
    register,
    requests: new client.Counter({
      name: 'http_requests_total',
      help: 'HTTP requests handled',
      labelNames: ['method', 'route', 'status_code'],
      registers,
    }),
    duration: new client.Histogram({
      name: 'http_request_duration_seconds',
      help: 'HTTP request duration in seconds',
      labelNames: ['method', 'route'],
      buckets: DURATION_BUCKETS,
      enableExemplars: true,
      registers,
    }),
    active: new client.Gauge({
      name: 'http_active_requests',
      help: 'HTTP requests in progress',
      registers,
    }),
    logsDropped: new client.Counter({
      name: 'pulsar_log_entries_dropped_total',
      help: 'Log entries discarded because the buffer was full',
      registers,
    }),
    logPushFailures: new client.Counter({
      name: 'pulsar_log_push_failures_total',
      help: 'Failed attempts to push a batch of logs to Loki',
      registers,
    }),
    logShipping: new client.Gauge({
      name: 'pulsar_log_shipping_up',
      help: '1 if the last push to Loki worked, 0 if it failed',
      registers,
    }),
    logQueue: new client.Gauge({
      name: 'pulsar_log_queue_entries',
      help: 'Log entries waiting to be pushed to Loki',
      registers,
    }),
  };
}

module.exports = { createMetrics, DURATION_BUCKETS };
