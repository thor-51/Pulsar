'use strict';

/** Holds stock in memory. `sold-out` is always empty, to exercise the 409 path. */
module.exports = function inventory(router, { fault }) {
  const stock = new Map([
    ['widget', 1e9],
    ['gadget', 1e9],
    ['sold-out', 0],
  ]);

  router.post('/reservations', fault, (req, res) => {
    const { sku, quantity } = req.body || {};
    if (!stock.has(sku)) {
      return res.status(404).json({ error: 'unknown sku' });
    }
    if (!Number.isInteger(quantity) || quantity < 1) {
      return res.status(400).json({ error: 'quantity must be a positive whole number' });
    }
    if (stock.get(sku) < quantity) {
      return res.status(409).json({ error: 'not enough stock' });
    }
    stock.set(sku, stock.get(sku) - quantity);
    return res.status(201).json({ sku, quantity });
  });
};
