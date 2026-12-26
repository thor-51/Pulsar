'use strict';

const { readSpans, originOfError, originOfDelay } = require('../src/incidents/trace-analysis');

/** span(id, parent, service, kind, ms, extra) */
const span = (id, parentId, service, kind, ms, extra = {}) => ({
  id,
  parentId,
  service,
  kind,
  ms,
  failed: false,
  peer: null,
  ...extra,
});
const failed = { failed: true };

/** gateway → orders → inventory, with an Express span in between that must be skipped. */
const chain = ({ g, go, o, oi, i } = {}) => [
  span('g', null, 'gateway', 'SERVER', 100, g),
  span('mw', 'g', 'gateway', 'INTERNAL', 99),
  span('go', 'mw', 'gateway', 'CLIENT', 90, { peer: 'orders', ...go }),
  span('o', 'go', 'orders', 'SERVER', 80, o),
  span('oi', 'o', 'orders', 'CLIENT', 70, { peer: 'inventory', ...oi }),
  span('i', 'oi', 'inventory', 'SERVER', 60, i),
];

describe('originOfError', () => {
  it('blames the deepest service that failed, not the ones that passed it on', () => {
    const all = { g: failed, go: failed, o: failed, oi: failed, i: failed };
    expect(originOfError(chain(all))).toBe('inventory');
  });

  it('blames the middle service when its own dependency was fine', () => {
    expect(originOfError(chain({ g: failed, go: failed, o: failed }))).toBe('orders');
  });

  it('blames a dead service even though it left no span', () => {
    const spans = chain({ g: failed, go: failed }).slice(0, 3);
    expect(originOfError(spans)).toBe('orders');
  });

  it('blames nobody when nothing failed', () => {
    expect(originOfError(chain())).toBeNull();
  });
});

describe('originOfDelay', () => {
  it('blames the service that spent the time, not the ones waiting for it', () => {
    expect(originOfDelay(chain())).toBe('inventory');
  });

  it('counts time before a service picks up the request against that service', () => {
    const slow = { g: { ms: 800 }, go: { ms: 790 }, o: { ms: 80 } };
    expect(originOfDelay(chain(slow))).toBe('orders');
  });

  it('blames a service that never answered, even if the HTTP client left no span', () => {
    const spans = [
      span('g', null, 'gateway', 'SERVER', 2001, failed),
      span('call', 'g', 'gateway', 'CLIENT', 2000, { ...failed, peer: 'orders' }),
    ];
    expect(originOfDelay(spans)).toBe('orders');
    expect(originOfError(spans)).toBe('orders');
  });

  it('copes with an empty trace', () => {
    expect(originOfDelay([])).toBeNull();
  });
});

it('reads the OTLP JSON that Tempo returns', () => {
  const trace = {
    batches: [
      {
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'orders' } }] },
        scopeSpans: [
          {
            spans: [
              {
                spanId: 'a',
                kind: 'SPAN_KIND_CLIENT',
                startTimeUnixNano: '1000000000000000000',
                endTimeUnixNano: '1000000000250000000',
                attributes: [
                  { key: 'http.response.status_code', value: { intValue: '502' } },
                  { key: 'server.address', value: { stringValue: 'inventory' } },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  expect(readSpans(trace)).toEqual([
    span('a', null, 'orders', 'CLIENT', 250, { ...failed, peer: 'inventory' }),
  ]);
});
