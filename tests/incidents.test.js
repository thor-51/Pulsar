'use strict';

const http = require('http');
const { startService, metricValue, post } = require('./helpers');
const { diagnose } = require('../src/incidents/diagnose');

const alertOf = (labels, extra = {}) => ({
  status: 'firing',
  fingerprint: labels.alertname,
  startsAt: new Date().toISOString(),
  labels: { service: 'orders', severity: 'page', ...labels },
  annotations: { summary: 'something broke' },
  ...extra,
});

describe('incident recorder', () => {
  let service;
  beforeEach(async () => {
    service = await startService('incidents');
  });
  afterEach(() => service.stop());

  const send = (...alerts) => post(`${service.url}/webhook`, { alerts });
  const list = async (query = '') => (await fetch(`${service.url}/incidents${query}`)).json();

  it('tracks an alert from firing to resolved without duplicating it', async () => {
    const alert = alertOf({ alertname: 'ServiceDown' });
    await send(alert);
    await send(alert);
    expect((await list()).incidents).toMatchObject([
      { alertname: 'ServiceDown', service: 'orders', status: 'firing', resolvedAt: null },
    ]);
    expect(await metricValue(service, 'incidents_open')).toBe(1);

    await send({ ...alert, status: 'resolved' });
    const { incidents } = await list();
    expect(incidents).toHaveLength(1);
    expect(incidents[0]).toMatchObject({ status: 'resolved', resolvedAt: expect.any(String) });
    expect(await metricValue(service, 'incidents_open')).toBe(0);
  });

  it('records the heartbeat without opening an incident', async () => {
    expect((await list()).lastHeartbeat).toBeNull();
    await send(alertOf({ alertname: 'Heartbeat' }));
    expect(await list()).toEqual({ lastHeartbeat: expect.any(String), incidents: [] });
  });

  it('filters by time and rejects anything that is not an alert', async () => {
    await send(alertOf({ alertname: 'ServiceDown' }));
    const later = new Date(Date.now() + 60000).toISOString();
    expect((await list(`?since=${later}`)).incidents).toEqual([]);
    for (const body of [{}, { alerts: 'x' }, { alerts: [null] }, { alerts: [{ labels: {} }] }]) {
      expect((await post(`${service.url}/webhook`, body)).status).toBe(400);
    }
  });
});

describe('diagnose', () => {
  let backend;
  let config;
  let queries;
  let traces;

  const entry = (id) => [`${Date.now()}000000`, JSON.stringify({ trace_id: id })];
  const failingTrace = (service) => ({
    batches: [
      {
        resource: { attributes: [{ key: 'service.name', value: { stringValue: service } }] },
        scopeSpans: [
          {
            spans: [
              {
                spanId: 'a',
                kind: 'SPAN_KIND_SERVER',
                startTimeUnixNano: '0',
                endTimeUnixNano: '1000000',
                status: { code: 'STATUS_CODE_ERROR' },
              },
            ],
          },
        ],
      },
    ],
  });

  beforeEach(async () => {
    queries = [];
    traces = {};
    // Plays both Loki and Tempo.
    backend = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname.startsWith('/loki')) {
        queries.push(url.searchParams.get('query'));
        const values = Object.keys(traces).map(entry);
        return res.end(JSON.stringify({ data: { result: [{ values }] } }));
      }
      const trace = traces[url.pathname.split('/').pop()];
      res.statusCode = trace ? 200 : 404;
      return res.end(JSON.stringify(trace || {}));
    });
    await new Promise((resolve) => backend.listen(0, resolve));
    const url = `http://127.0.0.1:${backend.address().port}`;
    config = { lokiUrl: url, tempoUrl: url };
  });
  afterEach(() => {
    backend.closeAllConnections();
    backend.close();
  });

  it('takes a majority vote and ignores traces that are missing', async () => {
    traces = {
      t1: failingTrace('inventory'),
      t2: failingTrace('inventory'),
      t3: failingTrace('orders'),
      t4: null,
    };
    const alert = alertOf({ alertname: 'AvailabilityBudgetBurn', slo: 'availability' });
    const result = await diagnose(alert, config);
    expect(result).toMatchObject({
      suspect: 'inventory',
      reason: '2 of 3 bad requests first failed there',
    });
    expect(result.confidence).toBeCloseTo(2 / 3);
    expect(queries[0]).toContain('status >= 500');
  });

  it('looks for slow requests when the alert is about latency', async () => {
    traces = { t1: failingTrace('orders') };
    const labels = { alertname: 'LatencyBudgetBurn', slo: 'latency', threshold_ms: '300' };
    expect(await diagnose(alertOf(labels), config)).toMatchObject({ suspect: 'orders' });
    expect(queries[0]).toContain('duration_ms > 300');
  });

  it('admits when it has no evidence', async () => {
    const alert = alertOf({ alertname: 'AvailabilityBudgetBurn', slo: 'availability' });
    expect(await diagnose(alert, config)).toMatchObject({ suspect: null, confidence: 0 });
  });

  it('trusts alerts that are measured on the service itself', async () => {
    const result = await diagnose(alertOf({ alertname: 'ServiceDown' }), config);
    expect(result).toMatchObject({ suspect: 'orders', confidence: 1 });
    expect(queries).toEqual([]);
  });
});
