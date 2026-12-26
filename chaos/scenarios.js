'use strict';

const { execSync } = require('child_process');
const { URLS, request } = require('./clients');

const COMPOSE = 'docker compose -f docker-compose.yml -f docker-compose.chaos.yml';
const STOP = process.env.CHAOS_STOP || `${COMPOSE} stop -t 2`;
const START = process.env.CHAOS_START || `${COMPOSE} start`;

const inject = (service, body) => ({
  target: service,
  break: () => request(`${URLS[service]}/faults`, { method: 'POST', body }),
  fix: () => request(`${URLS[service]}/faults`, { method: 'DELETE' }),
});
const stop = (service) => ({
  target: service,
  break: async () => execSync(`${STOP} ${service}`, { stdio: 'pipe' }),
  fix: async () => execSync(`${START} ${service}`, { stdio: 'pipe' }),
});

const alert = (alertname, ...services) => services.map((service) => `${alertname}/${service}`);

/**
 * `expect`: must fire. `allow`: may fire as a side effect. Anything else fails the scenario,
 * because an alert that cries wolf is as broken as one that stays silent.
 * `culprit`: whom the diagnosis of every SLO alert must name.
 */
module.exports = [
  {
    name: 'Inventory returns errors',
    ...inject('inventory', { type: 'errors', rate: 0.3 }),
    expect: alert('AvailabilityBudgetBurn', 'gateway', 'orders', 'inventory'),
    culprit: 'inventory',
  },
  {
    name: 'Inventory gets slow',
    ...inject('inventory', { type: 'latency', ms: 600 }),
    expect: alert('LatencyBudgetBurn', 'gateway', 'orders', 'inventory'),
    culprit: 'inventory',
  },
  {
    name: 'Orders gets slow',
    ...inject('orders', { type: 'latency', ms: 600 }),
    // Inventory is healthy here, so an alert on it would be a false alarm.
    expect: alert('LatencyBudgetBurn', 'gateway', 'orders'),
    culprit: 'orders',
  },
  {
    name: 'Orders goes down',
    ...stop('orders'),
    expect: [...alert('ServiceDown', 'orders'), ...alert('AvailabilityBudgetBurn', 'gateway')],
    // Until DNS admits the container is gone, requests wait for the full timeout.
    allow: alert('LatencyBudgetBurn', 'gateway'),
    culprit: 'orders',
  },
  {
    name: 'Orders blocks its event loop',
    ...inject('orders', { type: 'block', ms: 700 }),
    expect: [...alert('EventLoopBlocked', 'orders'), ...alert('LatencyBudgetBurn', 'gateway')],
    allow: alert('LatencyBudgetBurn', 'orders', 'inventory'),
    culprit: 'orders',
  },
  {
    name: 'Inventory leaks memory',
    ...inject('inventory', { type: 'leak', target: 0.87 }),
    expect: alert('HeapNearLimit', 'inventory'),
  },
  {
    name: 'Loki goes down',
    ...stop('loki'),
    // The services themselves must not notice, so no SLO alert is allowed.
    expect: alert('LogShippingFailing', 'gateway', 'orders', 'inventory'),
    allow: alert('LogShippingFailing', 'incidents'),
  },
];
