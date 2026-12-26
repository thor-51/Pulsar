'use strict';

const URLS = {
  gateway: process.env.GATEWAY_URL || 'http://localhost:8000',
  orders: process.env.ORDERS_URL || 'http://localhost:8001',
  inventory: process.env.INVENTORY_URL || 'http://localhost:8002',
  incidents: process.env.INCIDENTS_URL || 'http://localhost:8080',
  prometheus: process.env.PROMETHEUS_URL || 'http://localhost:9090',
  loki: process.env.LOKI_URL || 'http://localhost:3100',
  tempo: process.env.TEMPO_URL || 'http://localhost:3200',
  // Unset to skip the Grafana checks.
  grafana: process.env.GRAFANA_URL ?? 'http://localhost:3000',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(url, { method = 'GET', body, headers } = {}) {
  const res = await fetch(url, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...headers },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${method} ${url} answered ${res.status}: ${text.slice(0, 200)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Polls until `probe` returns something truthy, and returns it. */
async function until(what, probe, { timeoutMs = 60000, everyMs = 500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no answer';
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) {
        return value;
      }
    } catch (err) {
      last = err.message;
    }
    await sleep(everyMs);
  }
  throw new Error(`gave up waiting for ${what} after ${timeoutMs / 1000} s (${last})`);
}

async function promQuery(query) {
  const params = new URLSearchParams({ query });
  const { data } = await request(`${URLS.prometheus}/api/v1/query?${params}`);
  return data.result;
}

module.exports = { URLS, sleep, request, until, promQuery };
