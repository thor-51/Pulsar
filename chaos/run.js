'use strict';

/*
 * Breaks the running stack in every way listed in scenarios.js and checks what an on-call
 * engineer would have seen: the right alerts, no false ones, the right culprit, and an
 * all-clear afterwards. Exits non-zero if any of that is wrong.
 */
const fs = require('fs');
const scenarios = require('./scenarios');
const { checks } = require('./checks');
const { startLoad } = require('./load');
const { URLS, sleep, request, until, promQuery } = require('./clients');
const { toMarkdown } = require('./report');

const BASELINE_MS = 25000;
const DETECT_MS = 45000;
const SETTLE_MS = 6000;
const CLEAR_MS = 120000;

const say = (text) => process.stdout.write(`${text}\n`);
const seconds = (ms) => Math.round(ms / 100) / 10;
const nameOf = (incident) => `${incident.alertname}/${incident.service}`;

async function incidentsSince(time) {
  const since = new Date(time).toISOString();
  return (await request(`${URLS.incidents}/incidents?since=${since}`)).incidents;
}

/** Quiet for the recorder and for Prometheus, so nothing half-fired leaks into the next scenario. */
async function noneFiring() {
  const { incidents } = await request(`${URLS.incidents}/incidents`);
  const active = await promQuery('ALERTS{alertname!="Heartbeat"}');
  return active.length === 0 && incidents.every(({ status }) => status === 'resolved');
}

async function waitForStack() {
  for (const service of ['gateway', 'orders', 'inventory', 'incidents']) {
    await until(service, () => request(`${URLS[service]}/ready`));
  }
  await until('Loki', () => request(`${URLS.loki}/ready`), { timeoutMs: 90000 });
  await until('Tempo', () => request(`${URLS.tempo}/ready`), { timeoutMs: 90000 });
  await until('all scrape targets', async () => (await promQuery('up == 0')).length === 0);
  await until(
    'the alerting heartbeat',
    async () => (await request(`${URLS.incidents}/incidents`)).lastHeartbeat
  );
}

async function runScenario(scenario) {
  const { name, target, expect, allow = [], culprit } = scenario;
  const problems = [];
  const detected = {};
  const startedAt = Date.now();
  let incidents = [];
  let clearedMs = null;

  try {
    await scenario.break();
    await until(
      'expected alerts',
      async () => {
        incidents = await incidentsSince(startedAt);
        for (const incident of incidents) {
          detected[nameOf(incident)] ??= Date.parse(incident.receivedAt) - startedAt;
        }
        return expect.every((alert) => alert in detected);
      },
      { timeoutMs: DETECT_MS, everyMs: 250 }
    );
    await sleep(SETTLE_MS); // leave time for false alarms to show up too
  } catch (err) {
    problems.push(err.message);
  }

  // Diagnosis reads logs and traces, so it has to finish while the evidence is fresh.
  const needDiagnosis = (i) => culprit && /BudgetBurn/.test(i.alertname);
  try {
    await until(
      'diagnoses',
      async () => {
        incidents = await incidentsSince(startedAt);
        return incidents.filter(needDiagnosis).every((i) => i.diagnosis?.suspect);
      },
      { timeoutMs: 15000 }
    );
  } catch (err) {
    problems.push(err.message);
  }

  const fixedAt = Date.now();
  try {
    await scenario.fix();
    await until('all alerts to clear', noneFiring, { timeoutMs: CLEAR_MS });
    clearedMs = Date.now() - fixedAt;
  } catch (err) {
    problems.push(err.message);
  }

  incidents = await incidentsSince(startedAt);
  const fired = [...new Set(incidents.map(nameOf))].sort();
  const missed = expect.filter((alert) => !fired.includes(alert));
  const falseAlarms = fired.filter((alert) => ![...expect, ...allow].includes(alert));
  const judged = incidents.filter(needDiagnosis);
  const wrong = judged.filter((i) => i.diagnosis?.suspect !== culprit);
  if (missed.length > 0) {
    problems.push(`never fired: ${missed.join(', ')}`);
  }
  if (falseAlarms.length > 0) {
    problems.push(`false alarms: ${falseAlarms.join(', ')}`);
  }
  for (const incident of wrong) {
    problems.push(
      `${nameOf(incident)} blamed ${incident.diagnosis?.suspect ?? 'nobody'} (${incident.diagnosis?.reason})`
    );
  }
  const times = expect.map((alert) => detected[alert]).filter(Number.isFinite);
  return {
    name,
    target,
    expect,
    fired,
    firstAlertSeconds: times.length ? seconds(Math.min(...times)) : null,
    allAlertsSeconds: times.length === expect.length ? seconds(Math.max(...times)) : null,
    clearedSeconds: clearedMs && seconds(clearedMs),
    diagnoses: { right: judged.length - wrong.length, total: judged.length },
    problems,
  };
}

async function main() {
  const only = process.argv[2];
  const chosen = scenarios.filter(({ name }) => !only || name.toLowerCase().includes(only));
  say('Waiting for the stack...');
  await waitForStack();
  const load = startLoad();

  say(`Baseline: ${BASELINE_MS / 1000} s of healthy traffic, expecting silence`);
  const baselineStart = Date.now();
  await sleep(BASELINE_MS);
  const noise = (await incidentsSince(baselineStart)).map(nameOf);
  const baseline = {
    problems: noise.length ? [`alerts fired on a healthy system: ${noise.join(', ')}`] : [],
    requests: load.counts.sent,
    failed: load.counts.failed,
  };
  if (load.counts.failed > 0) {
    baseline.problems.push(`${load.counts.failed} requests failed on a healthy system`);
  }
  baseline.problems.forEach((problem) => say(`  ✗ ${problem}`));

  const results = [];
  for (const scenario of chosen) {
    say(`\n${scenario.name}`);
    const result = await runScenario(scenario);
    results.push(result);
    say(`  alerts: ${result.fired.join(', ') || 'none'}`);
    say(
      `  first ${result.firstAlertSeconds} s, all ${result.allAlertsSeconds} s, cleared ${result.clearedSeconds} s`
    );
    result.problems.forEach((problem) => say(`  ✗ ${problem}`));
  }

  say('\nChecks');
  const checked = [];
  for (const [name, check] of Object.entries(checks)) {
    try {
      // Loki has just been restarted, so give it a chance to answer.
      const detail = await until(name.toLowerCase(), check, { timeoutMs: 60000, everyMs: 2000 });
      checked.push({ name, ok: true, detail });
    } catch (err) {
      checked.push({ name, ok: false, detail: err.message });
    }
    const { ok, detail } = checked[checked.length - 1];
    say(`  ${ok ? '✓' : '✗'} ${name}: ${detail}`);
  }
  load.stop();

  const report = { baseline, scenarios: results, checks: checked };
  fs.mkdirSync('chaos/results', { recursive: true });
  fs.writeFileSync('chaos/results/report.json', JSON.stringify(report, null, 2));
  fs.writeFileSync('chaos/results/report.md', toMarkdown(report));
  const failed =
    baseline.problems.length > 0 ||
    results.some(({ problems }) => problems.length > 0) ||
    checked.some(({ ok }) => !ok);
  say(failed ? '\nFAILED' : '\nPASSED');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  process.stderr.write(`${err.stack}\n`);
  process.exit(1);
});
