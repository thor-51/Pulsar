'use strict';

const fs = require('fs');
const path = require('path');
const { outputs } = require('../monitoring/generate');
const profiles = require('../monitoring/profiles');
const { buildRules } = require('../monitoring/generate-rules');
const { buildDashboards } = require('../monitoring/generate-dashboards');
const { DURATION_BUCKETS } = require('../src/telemetry/metrics');
const slo = require('../monitoring/slo.json');
const { startService } = require('./helpers');

const METRIC = /\b(?:http|nodejs|process|pulsar|incidents)_[a-z0-9_]+/g;
const rulesIn = (profile) => buildRules(profiles[profile]).groups.flatMap(({ rules }) => rules);
const alertsIn = (profile) => rulesIn(profile).filter(({ alert }) => alert);

it('uses only metrics the services really export', async () => {
  // Version 1 had five panels and an alert watching metrics that never existed.
  const service = await startService('incidents');
  const text = await service.metrics.register.metrics();
  await service.stop();
  const exported = new Set(
    [...text.matchAll(/^# TYPE (\S+) (\S+)/gm)].flatMap(([, name, type]) => {
      if (type === 'histogram') {
        return [`${name}_bucket`, `${name}_count`, `${name}_sum`];
      }
      return type === 'counter' ? [`${name}_total`, name] : [name];
    })
  );
  const exprs = [
    ...rulesIn('production').map(({ expr }) => expr),
    ...Object.values(buildDashboards()).flatMap(({ panels }) =>
      panels.flatMap(({ targets }) => targets.map(({ expr }) => expr))
    ),
  ];
  const used = new Set(exprs.flatMap((expr) => expr.match(METRIC) || []));
  expect(used.size).toBeGreaterThan(10);
  expect([...used].filter((name) => !exported.has(name))).toEqual([]);
});

it('can measure the latency objective exactly', () => {
  expect(DURATION_BUCKETS).toContain(slo.objectives.latency.thresholdSeconds);
});

it('tests the same alerts that run in production, only faster', () => {
  const identity = ({ alert, labels }) => ({ alert, labels });
  expect(alertsIn('chaos').map(identity)).toEqual(alertsIn('production').map(identity));
  const limits = (profile) => alertsIn(profile).map(({ expr }) => expr.match(/> [\d.]+/g));
  expect(limits('chaos')).toEqual(limits('production'));
});

it('gives every alert a section in the runbook', () => {
  const runbook = fs.readFileSync(path.join(__dirname, '../docs/RUNBOOK.md'), 'utf8');
  const headings = [...runbook.matchAll(/^## (.+)$/gm)].map(([, heading]) => heading);
  for (const { alert } of alertsIn('production')) {
    expect(headings).toContain(alert);
  }
});

it('has up-to-date generated files', () => {
  for (const [name, content] of Object.entries(outputs())) {
    expect(fs.readFileSync(path.join(__dirname, '../monitoring', name), 'utf8')).toBe(content);
  }
});
