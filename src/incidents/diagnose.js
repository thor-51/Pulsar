'use strict';

const { readSpans, originOfError, originOfDelay } = require('./trace-analysis');

const SAMPLE = 12;
const LOOKBACK_MS = 5 * 60 * 1000;
// Newer requests may be logged already while their spans are still on the way to Tempo.
const TRACE_DELAY_MS = 3000;

async function getJson(url) {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) {
    throw new Error(`${new URL(url).pathname} answered ${res.status}`);
  }
  return res.json();
}

/** Finds recent bad requests in the alerting service's logs and returns their trace ids. */
async function badTraceIds({ lokiUrl, service, filter, startsAt }) {
  const start = Math.max(Date.parse(startsAt) - 60000, Date.now() - LOOKBACK_MS);
  const params = new URLSearchParams({
    query: `{service="${service}"} | json | message="request" | ${filter}`,
    start: `${BigInt(start) * 1000000n}`,
    end: `${BigInt(Date.now() - TRACE_DELAY_MS) * 1000000n}`,
    limit: String(SAMPLE),
    direction: 'backward',
  });
  const { data } = await getJson(`${lokiUrl}/loki/api/v1/query_range?${params}`);
  const lines = data.result.flatMap(({ values }) => values.map(([, line]) => JSON.parse(line)));
  return [...new Set(lines.map((line) => line.trace_id).filter(Boolean))].slice(0, SAMPLE);
}

/**
 * Names the service most likely to be at fault. An SLO alert says who is suffering, which is
 * often not who is to blame, so follow the bad requests through their traces and take a vote.
 */
async function diagnose(alert, config) {
  const { alertname, service, slo, threshold_ms: threshold } = alert.labels;
  if (!slo) {
    return { suspect: service, confidence: 1, reason: `${alertname} is measured on the service` };
  }
  const byDelay = slo === 'latency';
  const filter = byDelay ? `duration_ms > ${Number(threshold)}` : 'status >= 500';
  const traceIds = await badTraceIds({
    lokiUrl: config.lokiUrl,
    service,
    filter,
    startsAt: alert.startsAt,
  });

  const votes = new Map();
  const evidence = [];
  await Promise.all(
    traceIds.map(async (id) => {
      try {
        const spans = readSpans(await getJson(`${config.tempoUrl}/api/traces/${id}`));
        const suspect = byDelay ? originOfDelay(spans) : originOfError(spans);
        if (suspect) {
          votes.set(suspect, (votes.get(suspect) || 0) + 1);
          evidence.push(id);
        }
      } catch {
        // A trace that hasn't arrived yet simply doesn't vote.
      }
    })
  );
  const [winner] = [...votes].sort((a, b) => b[1] - a[1]);
  if (!winner) {
    return { suspect: null, confidence: 0, reason: 'no usable traces found' };
  }
  return {
    suspect: winner[0],
    confidence: winner[1] / evidence.length,
    reason: `${winner[1]} of ${evidence.length} bad requests ${byDelay ? 'spent most time' : 'first failed'} there`,
    traces: evidence.slice(0, 3),
  };
}

module.exports = { diagnose };
