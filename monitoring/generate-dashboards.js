'use strict';

const slo = require('./slo.json');

const PROM = { type: 'prometheus', uid: 'prometheus' };
const LOKI = { type: 'loki', uid: 'loki' };
const JOB = 'job="pulsar"';
const ONE = `${JOB},service=~"$service"`;

/** Lays panels out left to right on Grafana's 24-column grid, wrapping when a row is full. */
function layout(panels) {
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  return panels.map(({ w, h, ...panel }, index) => {
    if (x + w > 24) {
      x = 0;
      y += rowHeight;
      rowHeight = 0;
    }
    const gridPos = { x, y, w, h };
    x += w;
    rowHeight = Math.max(rowHeight, h);
    return { id: index + 1, gridPos, ...panel };
  });
}

function panel(type, title, targets, { unit = 'short', w = 12, h = 8, ...rest } = {}) {
  const datasource = type === 'logs' ? LOKI : PROM;
  return {
    type,
    title,
    datasource,
    w,
    h,
    fieldConfig: { defaults: { unit, ...rest.defaults }, overrides: [] },
    options: rest.options || {},
    targets: targets.map(([expr, legendFormat, extra], i) => ({
      refId: String.fromCharCode(65 + i),
      datasource,
      expr,
      ...(legendFormat && { legendFormat }),
      ...extra,
    })),
  };
}

const steps = (...pairs) => ({
  mode: 'absolute',
  steps: pairs.map(([color, value]) => ({ color, value })),
});

function dashboard(uid, title, panels, variables = []) {
  return {
    uid,
    title,
    tags: ['pulsar'],
    schemaVersion: 39,
    editable: true,
    refresh: '5s',
    time: { from: 'now-30m', to: 'now' },
    templating: { list: variables },
    panels: layout(panels),
  };
}

const quantile = (q, selector) =>
  `histogram_quantile(${q}, sum by (le) (rate(http_request_duration_seconds_bucket{${selector}}[$__rate_interval])))`;

function overview() {
  const burn = (name, target) =>
    `service:slo_bad:ratio{slo="${name}",window="fast_short"} / ${Number((1 - target).toFixed(6))}`;
  const { availability, latency } = slo.objectives;
  const burnLimits = { thresholds: steps(['green', null], ['orange', 6], ['red', 14.4]) };
  return dashboard('pulsar-overview', 'Pulsar: overview', [
    panel('stat', 'Service status', [[`up{${JOB}}`, '{{service}}', { instant: true }]], {
      w: 12,
      h: 4,
      defaults: {
        mappings: [{ type: 'value', options: { 0: { text: 'DOWN' }, 1: { text: 'UP' } } }],
        thresholds: steps(['red', null], ['green', 1]),
      },
    }),
    panel('stat', 'Open incidents', [['sum(incidents_open) or vector(0)', 'open']], {
      w: 6,
      h: 4,
      defaults: { thresholds: steps(['green', null], ['red', 1]) },
    }),
    panel(
      'stat',
      'Since last alerting heartbeat',
      [['time() - incidents_last_heartbeat_timestamp_seconds', 'age']],
      { unit: 's', w: 6, h: 4 }
    ),
    panel(
      'timeseries',
      `Availability burn rate (objective ${availability.target * 100}%)`,
      [[burn('availability', availability.target), '{{service}}']],
      { defaults: burnLimits }
    ),
    panel(
      'timeseries',
      `Latency burn rate (${latency.target * 100}% under ${latency.thresholdSeconds * 1000} ms)`,
      [[burn('latency', latency.target), '{{service}}']],
      { defaults: burnLimits }
    ),
    panel(
      'timeseries',
      'Requests per second',
      [[`sum by (service) (rate(http_requests_total{${JOB}}[$__rate_interval]))`, '{{service}}']],
      { unit: 'reqps' }
    ),
    panel(
      'timeseries',
      'p95 latency',
      [
        [
          `histogram_quantile(0.95, sum by (le, service) (rate(http_request_duration_seconds_bucket{${JOB}}[$__rate_interval])))`,
          '{{service}}',
          { exemplar: true },
        ],
      ],
      { unit: 's' }
    ),
    panel('logs', 'Warnings and errors', [['{service=~".+", level=~"warn|error"}']], { w: 24 }),
  ]);
}

function serviceDetail() {
  const variable = {
    name: 'service',
    type: 'query',
    datasource: PROM,
    query: { query: `label_values(up{${JOB}}, service)`, refId: 'service' },
    refresh: 1,
    current: { text: 'gateway', value: 'gateway' },
  };
  return dashboard(
    'pulsar-service',
    'Pulsar: service detail',
    [
      panel(
        'timeseries',
        'Requests by status',
        [
          [
            `sum by (status_code) (rate(http_requests_total{${ONE}}[$__rate_interval]))`,
            '{{status_code}}',
          ],
        ],
        { unit: 'reqps' }
      ),
      panel(
        'timeseries',
        'Latency percentiles',
        [0.5, 0.9, 0.99].map((q) => [quantile(q, ONE), `p${q * 100}`, { exemplar: true }]),
        { unit: 's' }
      ),
      panel('timeseries', 'Active requests', [[`http_active_requests{${ONE}}`, '{{service}}']], {
        w: 8,
      }),
      panel(
        'timeseries',
        'Event loop lag',
        [
          [`nodejs_eventloop_lag_max_seconds{${ONE}}`, 'max'],
          [`nodejs_eventloop_lag_p99_seconds{${ONE}}`, 'p99'],
          [`nodejs_eventloop_lag_p50_seconds{${ONE}}`, 'p50'],
        ],
        { unit: 's', w: 8 }
      ),
      panel(
        'timeseries',
        'CPU',
        [[`rate(process_cpu_seconds_total{${ONE}}[$__rate_interval])`, '{{service}}']],
        { unit: 'percentunit', w: 8 }
      ),
      panel(
        'timeseries',
        'Heap',
        [
          [`nodejs_heap_size_used_bytes{${ONE}}`, 'used'],
          [`nodejs_heap_size_total_bytes{${ONE}}`, 'allocated'],
          [`pulsar_heap_limit_bytes{${ONE}}`, 'limit'],
        ],
        { unit: 'bytes', w: 8 }
      ),
      panel(
        'timeseries',
        'Process memory',
        [
          [`process_resident_memory_bytes{${ONE}}`, 'resident'],
          [`nodejs_external_memory_bytes{${ONE}}`, 'external'],
        ],
        { unit: 'bytes', w: 8 }
      ),
      panel(
        'timeseries',
        'Log shipping',
        [
          [`pulsar_log_queue_entries{${ONE}}`, 'queued'],
          [`increase(pulsar_log_push_failures_total{${ONE}}[$__rate_interval])`, 'failed pushes'],
          [`increase(pulsar_log_entries_dropped_total{${ONE}}[$__rate_interval])`, 'dropped'],
        ],
        { w: 8 }
      ),
      panel('logs', 'Logs', [['{service=~"$service"}']], { w: 24 }),
    ],
    [variable]
  );
}

module.exports = { buildDashboards: () => ({ overview: overview(), service: serviceDetail() }) };
