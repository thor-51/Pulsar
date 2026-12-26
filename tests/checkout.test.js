'use strict';

const { startService, metricValue, post } = require('./helpers');

describe('checkout across the three services', () => {
  let inventory;
  let orders;
  let gateway;

  beforeAll(async () => {
    inventory = await startService('inventory', { FAULTS_ENABLED: 'true' });
    orders = await startService('orders', {
      INVENTORY_URL: inventory.url,
      DEPENDENCY_TIMEOUT_MS: '400',
    });
    gateway = await startService('gateway', {
      ORDERS_URL: orders.url,
      DEPENDENCY_TIMEOUT_MS: '400',
    });
  });
  afterEach(() => fetch(`${inventory.url}/faults`, { method: 'DELETE' }));
  afterAll(() => Promise.all([gateway.stop(), orders.stop(), inventory.stop()]));

  const checkout = (body) => post(`${gateway.url}/checkout`, body);

  it('confirms an order that can be looked up afterwards', async () => {
    const res = await checkout({ sku: 'widget', quantity: 2 });
    const order = await res.json();
    expect(res.status).toBe(201);
    expect(order).toMatchObject({ sku: 'widget', quantity: 2, status: 'confirmed' });
    expect(await (await fetch(`${orders.url}/orders/${order.id}`)).json()).toEqual(order);
  });

  it.each([
    [{ sku: 'widget', quantity: 0 }, 400],
    [{ quantity: 1 }, 400],
    [{ sku: 'nope', quantity: 1 }, 404],
    [{ sku: 'sold-out', quantity: 1 }, 409],
  ])('passes a customer problem through unchanged: %j', async (body, status) => {
    expect((await checkout(body)).status).toBe(status);
  });

  it('answers 502 when a dependency fails', async () => {
    await post(`${inventory.url}/faults`, { type: 'errors', rate: 1 });
    expect((await checkout({ sku: 'widget', quantity: 1 })).status).toBe(502);
    expect(await metricValue(orders, 'http_requests_total', { status_code: 502 })).toBe(1);
  });

  it('gives up on a slow dependency instead of hanging', async () => {
    await post(`${inventory.url}/faults`, { type: 'latency', ms: 2000 });
    const started = Date.now();
    const res = await checkout({ sku: 'widget', quantity: 1 });
    expect(res.status).toBe(502); // orders answered in time to say it had timed out
    expect(Date.now() - started).toBeLessThan(1500);
    expect(await metricValue(orders, 'http_requests_total', { status_code: 504 })).toBe(1);
  });
});
