'use strict';

const { createService } = require('../src/service');
const { loadConfig } = require('../src/config');

/** Starts a service on a random port, without tracing or Loki. */
async function startService(name, env = {}) {
  const config = loadConfig({ NODE_ENV: 'test', ...env });
  const routes =
    name === 'incidents' ? require('../src/incidents') : require(`../src/services/${name}`);
  const service = createService({ name, config, routes });
  const port = await service.start(0);
  return { ...service, url: `http://127.0.0.1:${port}` };
}

async function metricValue(service, name, labels = {}) {
  const metric = await service.metrics.register.getSingleMetric(name).get();
  const found = metric.values.filter((v) =>
    Object.entries(labels).every(([key, value]) => String(v.labels[key]) === String(value))
  );
  return found.reduce((sum, v) => sum + v.value, 0);
}

const post = (url, body) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

module.exports = { startService, metricValue, post };
