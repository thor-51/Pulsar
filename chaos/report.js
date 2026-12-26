'use strict';

const cell = (value, unit = '') =>
  value === null || value === undefined ? '–' : `${value}${unit}`;

function toMarkdown({ baseline, scenarios, checks }) {
  const rows = scenarios.map((s) => {
    const { right, total } = s.diagnoses;
    return `| ${s.problems.length ? '❌' : '✅'} ${s.name} | ${s.expect.join('<br>')} | ${cell(s.firstAlertSeconds, ' s')} | ${cell(s.allAlertsSeconds, ' s')} | ${cell(s.clearedSeconds, ' s')} | ${total ? `${right}/${total}` : '–'} |`;
  });
  const problems = [
    ...baseline.problems.map((p) => `- Baseline: ${p}`),
    ...scenarios.flatMap((s) => s.problems.map((p) => `- ${s.name}: ${p}`)),
  ];
  return [
    '## Chaos report',
    '',
    `Healthy baseline: ${baseline.requests} requests, ${baseline.failed} failed, ${baseline.problems.length ? 'with problems' : 'no alerts'}.`,
    '',
    '| Failure | Alerts expected | First alert | All alerts | Cleared after fix | Right culprit |',
    '|---|---|---|---|---|---|',
    ...rows,
    '',
    ...checks.map((c) => `- ${c.ok ? '✅' : '❌'} ${c.name}: ${c.detail}`),
    ...(problems.length ? ['', '### Problems', '', ...problems] : []),
    '',
  ].join('\n');
}

module.exports = { toMarkdown };
