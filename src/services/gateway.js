'use strict';

const { call } = require('../call');

/** Public entry point. Validates a checkout and hands it to orders. */
module.exports = function gateway(router, { config, fault }) {
  router.get('/', (req, res) => res.json({ service: 'gateway', try: 'POST /checkout' }));

  router.post('/checkout', fault, async (req, res, next) => {
    const { sku, quantity } = req.body || {};
    if (typeof sku !== 'string' || !Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      return res.status(400).json({ error: 'sku and a whole quantity from 1 to 100 are required' });
    }
    try {
      const { status, data } = await call(
        'orders',
        `${config.ordersUrl}/orders`,
        { sku, quantity },
        config.dependencyTimeoutMs
      );
      return res.status(status).json(data);
    } catch (err) {
      return next(err);
    }
  });
};
