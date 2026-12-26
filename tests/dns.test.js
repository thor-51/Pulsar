'use strict';

const { createLookup } = require('../src/dns');

describe('createLookup', () => {
  let time;
  let waiting;
  let lookup;

  beforeEach(() => {
    time = 0;
    waiting = [];
    lookup = createLookup({
      now: () => time,
      resolve: (host, options, callback) => waiting.push({ host, answer: callback }),
    });
  });

  const ask = (host) =>
    new Promise((resolve) => {
      lookup(host, { all: false }, (err, address) => resolve(err ? err.code : address));
    });
  const gone = Object.assign(new Error('gone'), { code: 'ENOTFOUND' });

  it('uses one lookup per host, however many requests are waiting', async () => {
    const answers = Array.from({ length: 50 }, () => ask('orders'));
    const other = ask('loki');
    expect(waiting.map(({ host }) => host)).toEqual(['orders', 'loki']);
    waiting[1].answer(null, '10.0.0.2', 4); // isn't held up by the one that hangs
    expect(await other).toBe('10.0.0.2');
    waiting[0].answer(null, '10.0.0.1', 4);
    expect(new Set(await Promise.all(answers))).toEqual(new Set(['10.0.0.1']));
  });

  it('answers from memory while refreshing, then uses the new address', async () => {
    const first = ask('orders');
    waiting[0].answer(null, '10.0.0.1', 4);
    await first;
    time = 6000;
    expect(await ask('orders')).toBe('10.0.0.1');
    expect(waiting).toHaveLength(2);
    waiting[1].answer(null, '10.0.0.9', 4);
    expect(await ask('orders')).toBe('10.0.0.9');
  });

  it('fails fast while a host is gone, and notices when it is back', async () => {
    const first = ask('orders');
    waiting[0].answer(gone);
    expect(await first).toBe('ENOTFOUND');
    expect(await ask('orders')).toBe('ENOTFOUND');
    expect(waiting).toHaveLength(1);
    time = 1500;
    expect(await ask('orders')).toBe('ENOTFOUND');
    waiting[1].answer(null, '10.0.0.1', 4);
    expect(await ask('orders')).toBe('10.0.0.1');
  });

  it("doesn't trust an old address for ever", async () => {
    const first = ask('orders');
    waiting[0].answer(null, '10.0.0.1', 4);
    await first;
    time = 61000;
    const later = ask('orders');
    waiting[1].answer(null, '10.0.0.9', 4);
    expect(await later).toBe('10.0.0.9');
  });
});
