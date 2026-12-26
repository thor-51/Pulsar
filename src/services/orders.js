'use strict';

const { randomUUID } = require('crypto');
const { call } = require('../call');

const KEEP = 1000;

/** Creates an order once inventory has reserved the stock. Keeps the most recent orders. */
module.exports = function orders(router, { config, fault }) {
  const recent = new Map();

  router.post('/orders', fault, async (req, res, next) => {
    try {
      const { sku, quantity } = req.body || {};
      const reservation = await call(
        'inventory',
        `${config.inventoryUrl}/reservations`,
        { sku, quantity },
        config.dependencyTimeoutMs * 0.75 // give up before our own caller does
      );
      if (reservation.status !== 201) {
        return res.status(reservation.status).json(reservation.data);
      }
      const order = { id: randomUUID(), sku, quantity, status: 'confirmed' };
      recent.set(order.id, order);
      if (recent.size > KEEP) {
        recent.delete(recent.keys().next().value);
      }
      return res.status(201).json(order);
    } catch (err) {
      return next(err);
    }
  });

  router.get('/orders/:id', fault, (req, res) => {
    const order = recent.get(req.params.id);
    return order ? res.json(order) : res.status(404).json({ error: 'no such order' });
  });
};
