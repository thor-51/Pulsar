'use strict';

const { URLS, request, promQuery } = require('./clients');
const { outputs } = require('../monitoring/generate');
const { readSpans } = require('../src/incidents/trace-analysis');

const NAMES = /\b(?:(?:http|nodejs|process|pulsar|incidents)_[a-z0-9_]+|service:[a-z_]+:[a-z]+)\b/g;

/** Metric names used by any dashboard panel. */
function dashboardMetrics() {
  const names = new Set();
  for (const [file, content] of Object.entries(outputs())) {
    if (file.startsWith('grafana/')) {
      for (const { targets } of JSON.parse(content).panels) {
        targets.forEach(({ expr }) => (expr.match(NAMES) || []).forEach((n) => names.add(n)));
      }
    }
  }
  return [...names].sort();
}

async function everyPanelHasData() {
  const missing = [];
  const names = dashboardMetrics();
  for (const name of names) {
    if ((await promQuery(`count(${name})`)).length === 0) {
      missing.push(name);
    }
  }
  if (missing.length > 0) {
    throw new Error(`dashboards use metrics that don't exist: ${missing.join(', ')}`);
  }
  return `${names.length} metrics used by dashboards all exist`;
}

async function logsLeadToTraces() {
  const params = new URLSearchParams({
    query: '{service="gateway"} | json | status="201"',
    start: `${BigInt(Date.now() - 120000) * 1000000n}`,
    end: `${BigInt(Date.now() - 5000) * 1000000n}`,
    limit: '1',
  });
  const { data } = await request(`${URLS.loki}/loki/api/v1/query_range?${params}`);
  const line = JSON.parse(data.result[0].values[0][1]);
  const spans = readSpans(await request(`${URLS.tempo}/api/traces/${line.trace_id}`));
  const services = [...new Set(spans.map((span) => span.service))].sort().join(', ');
  if (services !== 'gateway, inventory, orders') {
    throw new Error(`trace ${line.trace_id} only covers: ${services}`);
  }
  return `a gateway log line opened a trace covering ${services}`;
}

async function graphsLeadToTraces() {
  const params = new URLSearchParams({
    query: 'http_request_duration_seconds_bucket',
    start: String(Date.now() / 1000 - 120),
    end: String(Date.now() / 1000),
  });
  const { data } = await request(`${URLS.prometheus}/api/v1/query_exemplars?${params}`);
  const found = data.flatMap(({ exemplars }) => exemplars).filter((e) => e.labels.trace_id);
  if (found.length === 0) {
    throw new Error('no latency exemplars carry a trace id');
  }
  return `${found.length} latency samples link to a trace`;
}

async function grafanaIsReady() {
  const user = process.env.GF_ADMIN_USER || 'admin';
  const password = process.env.GF_ADMIN_PASSWORD || 'admin';
  const headers = {
    Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
  };
  const found = await request(`${URLS.grafana}/api/search?tag=pulsar`, { headers });
  for (const uid of ['pulsar-overview', 'pulsar-service']) {
    if (!found.some((d) => d.uid === uid)) {
      throw new Error(`Grafana didn't load dashboard ${uid}`);
    }
  }
  for (const uid of ['prometheus', 'loki']) {
    const health = await request(`${URLS.grafana}/api/datasources/uid/${uid}/health`, { headers });
    if (health.status !== 'OK') {
      throw new Error(`Grafana can't reach ${uid}: ${health.message}`);
    }
  }
  return 'dashboards loaded, Prometheus and Loki reachable';
}

module.exports = {
  dashboardMetrics,
  checks: {
    'Every dashboard metric exists': everyPanelHasData,
    'Logs link to traces': logsLeadToTraces,
    'Graphs link to traces': graphsLeadToTraces,
    ...(URLS.grafana && { 'Grafana is provisioned': grafanaIsReady }),
  },
};
