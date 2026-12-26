'use strict';

const { startService, metricValue, post } = require('./helpers');

describe('service telemetry', () => {
  let service;
  beforeEach(async () => {
    service = await startService('inventory', { FAULTS_ENABLED: 'true' });
  });
  afterEach(() => service.stop());

  it('gives all unknown URLs one time series', async () => {
    for (let i = 0; i < 20; i += 1) {
      await (await fetch(`${service.url}/junk/${i}`)).arrayBuffer();
    }
    const { values } = await service.metrics.requests.get();
    expect(values).toEqual([
      { labels: { method: 'GET', route: 'unmatched', status_code: 404 }, value: 20 },
    ]);
  });

  it('stops counting a request as active when the client hangs up', async () => {
    await post(`${service.url}/faults`, { type: 'latency', ms: 300 });
    await expect(
      fetch(`${service.url}/reservations`, { method: 'POST', signal: AbortSignal.timeout(50) })
    ).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await metricValue(service, 'http_active_requests')).toBe(0);
    expect(await metricValue(service, 'http_requests_total', { status_code: 499 })).toBe(1);
  });

  it('keeps probes and scrapes out of the request metrics', async () => {
    for (const path of ['health', 'ready', 'metrics']) {
      expect((await fetch(`${service.url}/${path}`)).status).toBe(200);
    }
    expect((await service.metrics.requests.get()).values).toEqual([]);
  });

  it('answers malformed JSON with 400, not 500', async () => {
    const res = await fetch(`${service.url}/reservations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{oops',
    });
    expect(res.status).toBe(400);
  });
});

describe('fault injection', () => {
  it("doesn't exist unless it's switched on", async () => {
    const service = await startService('inventory');
    const res = await post(`${service.url}/faults`, { type: 'errors', rate: 1 });
    expect(res.status).toBe(404);
    await service.stop();
  });

  it.each([
    [{ type: 'constructor' }],
    [{ type: 'errors', rate: 2 }],
    [{ type: 'latency', ms: 1e9 }],
    [{ type: 'block' }],
    [{ type: 'leak', target: 1 }],
  ])('refuses %j', async (body) => {
    const service = await startService('inventory', { FAULTS_ENABLED: 'true' });
    expect((await post(`${service.url}/faults`, body)).status).toBe(400);
    expect(await (await fetch(`${service.url}/faults`)).json()).toEqual({});
    await service.stop();
  });

  it('replaces the previous fault and can be cleared', async () => {
    const service = await startService('inventory', { FAULTS_ENABLED: 'true' });
    const faults = `${service.url}/faults`;
    await post(faults, { type: 'block', ms: 5 });
    await post(faults, { type: 'leak', target: 0.1 });
    expect(await (await fetch(faults)).json()).toEqual({ type: 'leak', value: 0.1 });
    await fetch(faults, { method: 'DELETE' });
    expect(await (await fetch(faults)).json()).toEqual({});
    await service.stop();
  });
});
