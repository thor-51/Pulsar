'use strict';

const slo = require('./slo.json');

const RUNBOOK = 'https://github.com/thor-51/Pulsar/blob/main/docs/RUNBOOK.md';
// Requests nobody is waiting for any more (499) say nothing about whether the service works.
const COUNTED = 'job="pulsar",status_code!="499"';

function recordingRules(burn) {
  const windows = burn.flatMap(({ speed, long, short }) => [
    [`${speed}_long`, long],
    [`${speed}_short`, short],
  ]);
  const threshold = slo.objectives.latency.thresholdSeconds;
  return windows.flatMap(([window, range]) => {
    const labels = { window };
    const total = `sum by (service) (rate(http_requests_total{${COUNTED}}[${range}]))`;
    const failed = `sum by (service) (rate(http_requests_total{job="pulsar",status_code=~"5.."}[${range}]))`;
    const quick = `sum by (service) (rate(http_request_duration_seconds_bucket{job="pulsar",le="${threshold}"}[${range}]))`;
    const timed = `sum by (service) (rate(http_request_duration_seconds_count{job="pulsar"}[${range}]))`;
    return [
      { record: 'service:requests:rate', labels, expr: total },
      {
        record: 'service:slo_bad:ratio',
        labels: { ...labels, slo: 'availability' },
        expr: `(${failed} or 0 * ${total}) / (${total} > 0)`,
      },
      {
        record: 'service:slo_bad:ratio',
        labels: { ...labels, slo: 'latency' },
        expr: `1 - ${quick} / (${timed} > 0)`,
      },
    ];
  });
}

function burnAlerts({ burn, minRequestRate }) {
  return Object.entries(slo.objectives).flatMap(([name, { target, thresholdSeconds }]) =>
    burn.map((b) => {
      const limit = Number((b.factor * (1 - target)).toFixed(6));
      const bad = (window) =>
        `service:slo_bad:ratio{slo="${name}",window="${b.speed}_${window}"} > ${limit}`;
      const ignoring = 'and ignoring (window)';
      const enough = `service:requests:rate{window="${b.speed}_short"} > ${minRequestRate}`;
      const title = name === 'latency' ? 'LatencyBudgetBurn' : 'AvailabilityBudgetBurn';
      return {
        alert: title,
        expr: `${bad('long')} ${ignoring} ${bad('short')} and ignoring (window, slo) ${enough}`,
        for: b.for,
        labels: {
          severity: b.severity,
          speed: b.speed,
          ...(thresholdSeconds && { threshold_ms: String(thresholdSeconds * 1000) }),
        },
        annotations: {
          summary: `{{ $labels.service }} is using its ${name} error budget ${b.factor}x too fast`,
          description: `{{ $value | humanizePercentage }} of requests were bad over ${b.long}. The objective allows ${Number(((1 - target) * 100).toFixed(3))}%.`,
          runbook_url: `${RUNBOOK}#${title.toLowerCase()}`,
        },
      };
    })
  );
}

function runtimeAlerts({ down, runtimeWindow, runtimeFor }) {
  const alert = (name, severity, wait, expr, summary, description) => ({
    alert: name,
    expr,
    for: wait,
    labels: { severity },
    annotations: { summary, description, runbook_url: `${RUNBOOK}#${name.toLowerCase()}` },
  });
  return [
    alert(
      'ServiceDown',
      'page',
      down,
      'up{job="pulsar"} == 0',
      '{{ $labels.service }} is down',
      `Prometheus hasn't been able to scrape {{ $labels.service }} for ${down}.`
    ),
    alert(
      'EventLoopBlocked',
      'ticket',
      runtimeFor,
      `avg_over_time(nodejs_eventloop_lag_max_seconds{job="pulsar"}[${runtimeWindow}]) > 0.2`,
      '{{ $labels.service }} is blocking its event loop',
      'Something holds the event loop for {{ $value | humanizeDuration }} at a time. All requests wait.'
    ),
    alert(
      'HeapNearLimit',
      'ticket',
      runtimeFor,
      'nodejs_heap_size_used_bytes{job="pulsar"} / pulsar_heap_limit_bytes{job="pulsar"} > 0.8',
      '{{ $labels.service }} is close to running out of heap',
      '{{ $value | humanizePercentage }} of the V8 heap limit is in use. The process dies at 100%.'
    ),
    alert(
      'LogShippingFailing',
      'ticket',
      runtimeFor,
      'pulsar_log_shipping_up{job="pulsar"} == 0 and pulsar_log_queue_entries{job="pulsar"} > 0',
      "{{ $labels.service }} can't send logs to Loki",
      'Logs are being buffered in memory. The oldest are dropped once the buffer fills.'
    ),
    {
      alert: 'Heartbeat',
      expr: 'vector(1)',
      labels: { severity: 'none' },
      annotations: { summary: 'Always firing. If it stops arriving, alerting itself is broken.' },
    },
  ];
}

function buildRules(profile) {
  return {
    groups: [
      { name: 'slo-recording', rules: recordingRules(profile.burn) },
      { name: 'slo-alerts', rules: burnAlerts(profile) },
      { name: 'runtime-alerts', rules: runtimeAlerts(profile) },
    ],
  };
}

module.exports = { buildRules };
