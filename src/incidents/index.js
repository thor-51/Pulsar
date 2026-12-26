'use strict';

const client = require('prom-client');
const { diagnose } = require('./diagnose');

const KEEP = 200;
const RETRY_MS = [1500, 3000, 6000];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());

/** Receives Alertmanager webhooks, keeps an incident history and attaches a diagnosis. */
module.exports = function incidents(router, { config, logger, metrics }) {
  const history = new Map();
  let lastHeartbeat = null;

  const registers = [metrics.register];
  new client.Gauge({
    name: 'incidents_open',
    help: 'Incidents firing now',
    labelNames: ['alertname', 'severity'],
    registers,
    collect() {
      this.reset();
      for (const { alertname, severity, status } of history.values()) {
        if (status === 'firing') {
          this.inc({ alertname, severity });
        }
      }
    },
  });
  new client.Gauge({
    name: 'incidents_last_heartbeat_timestamp_seconds',
    help: 'When the always-firing Heartbeat alert last arrived',
    registers,
    collect() {
      this.set(lastHeartbeat ? lastHeartbeat / 1000 : 0);
    },
  });

  // Traces and logs take a moment to become searchable, so an early miss is worth retrying.
  async function investigate(incident, alert) {
    for (const delay of RETRY_MS) {
      await sleep(delay);
      try {
        incident.diagnosis = await diagnose(alert, config);
      } catch (err) {
        incident.diagnosis = { suspect: null, confidence: 0, reason: err.message };
      }
      if (incident.diagnosis.suspect) {
        break;
      }
    }
    logger.info('incident diagnosed', { incident: incident.id, ...incident.diagnosis });
  }

  function record(alert) {
    const id = `${alert.fingerprint}-${Date.parse(alert.startsAt)}`;
    const known = history.get(id);
    if (known) {
      if (alert.status === 'resolved' && known.status !== 'resolved') {
        known.status = 'resolved';
        known.resolvedAt = new Date().toISOString();
      }
      return;
    }
    const { alertname, service, severity } = alert.labels;
    const incident = {
      id,
      alertname,
      service,
      severity,
      status: alert.status,
      summary: alert.annotations?.summary,
      startedAt: alert.startsAt,
      receivedAt: new Date().toISOString(),
      resolvedAt: alert.status === 'resolved' ? new Date().toISOString() : null,
      diagnosis: null,
    };
    history.set(id, incident);
    if (history.size > KEEP) {
      history.delete(history.keys().next().value);
    }
    logger.warn('incident opened', { incident: id, alertname, alert_service: service, severity });
    if (alert.status === 'firing') {
      investigate(incident, alert);
    }
  }

  router.post('/webhook', (req, res) => {
    const { alerts } = req.body || {};
    if (!Array.isArray(alerts) || !alerts.every((a) => a?.labels?.alertname && a.startsAt)) {
      return res.status(400).json({ error: 'expected an Alertmanager webhook payload' });
    }
    for (const alert of alerts) {
      if (alert.labels.alertname === 'Heartbeat') {
        lastHeartbeat = Date.now();
      } else {
        record(alert);
      }
    }
    return res.status(204).end();
  });

  router.get('/incidents', (req, res) => {
    const since = Date.parse(req.query.since) || 0;
    const found = [...history.values()].filter((i) => Date.parse(i.receivedAt) >= since);
    res.json({
      lastHeartbeat: lastHeartbeat && new Date(lastHeartbeat).toISOString(),
      incidents: found.reverse(),
    });
  });
};
