'use strict';

const http = require('http');
const { LokiTransport } = require('../src/telemetry/loki');
const { createMetrics } = require('../src/telemetry/metrics');

const valueOf = async (metric) => (await metric.get()).values[0].value;

describe('LokiTransport', () => {
  let loki;
  let answer;
  let batches;
  let metrics;
  let transport;

  beforeEach(async () => {
    answer = 204;
    batches = [];
    metrics = createMetrics();
    loki = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        if (answer === 204) {
          batches.push(JSON.parse(body).streams);
        }
        res.writeHead(answer).end();
      });
    });
    await new Promise((resolve) => loki.listen(0, resolve));
    transport = new LokiTransport({
      url: `http://127.0.0.1:${loki.address().port}`,
      labels: { service: 'test' },
      metrics,
      maxQueue: 5,
      batchSize: 3,
      intervalMs: 60000,
    });
  });
  afterEach(async () => {
    await transport.shutdown();
    loki.closeAllConnections();
    loki.close();
  });

  const log = (message, level = 'info') => transport.log({ level, message }, () => {});
  const received = () =>
    batches.flat().flatMap(({ values }) => values.map(([, line]) => JSON.parse(line).message));

  it('groups entries by level and gives each a unique timestamp', async () => {
    log('a');
    log('b');
    log('c', 'error');
    await transport.flush();
    const [streams] = batches;
    expect(streams.map(({ stream }) => stream)).toEqual([
      { service: 'test', level: 'info' },
      { service: 'test', level: 'error' },
    ]);
    const stamps = streams.flatMap(({ values }) => values.map(([ts]) => ts));
    expect(new Set(stamps).size).toBe(3);
  });

  it('keeps logs through an outage, in order, and reports it', async () => {
    answer = 503;
    log('first');
    log('second');
    await transport.flush();
    expect(await valueOf(metrics.logShipping)).toBe(0);
    answer = 204;
    await transport.flush();
    expect(received()).toEqual(['first', 'second']);
    expect(await valueOf(metrics.logShipping)).toBe(1);
    expect(await valueOf(metrics.logPushFailures)).toBe(1);
  });

  it('drops the oldest entries when the buffer is full, and counts them', async () => {
    answer = 503;
    ['1', '2', '3', '4', '5', '6', '7'].forEach((m) => log(m));
    await transport.flush();
    answer = 204;
    await transport.flush();
    expect(received()).toEqual(['3', '4', '5', '6', '7']);
    expect(await valueOf(metrics.logsDropped)).toBe(2);
  });

  it("doesn't retry a batch Loki calls invalid", async () => {
    answer = 400;
    log('bad');
    await transport.flush();
    expect(transport.queue).toHaveLength(0);
    expect(await valueOf(metrics.logsDropped)).toBe(1);
  });

  it('sends what is left when the service shuts down', async () => {
    log('last words');
    await transport.shutdown();
    expect(received()).toEqual(['last words']);
  });
});
