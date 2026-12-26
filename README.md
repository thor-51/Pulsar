| [Pulsar](https://github.com/thor-51/Pulsar) | Observability stack that injects 7 failures into itself in CI, then checks that the right alerts fire and the right service is blamed | Node.js, OpenTelemetry, Prometheus, Loki, Tempo |

[![CI](https://github.com/thor-51/Pulsar/actions/workflows/ci.yml/badge.svg)](https://github.com/thor-51/Pulsar/actions/workflows/ci.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

**An observability stack that breaks itself on purpose, to prove its alerts work.**

Most monitoring is only tested by the first real outage. Pulsar runs three small services with metrics, logs, traces and error-budget alerts, then injects seven failures into the running system. For each one it checks what an on-call engineer would have seen:

1. **The right alerts fired**, and arrived at the other end.
2. **Nothing else did.** A false alarm fails the test too.
3. **The right service was blamed**, even when others raised the alert.
4. **Everything cleared** after the fix.

## Results

| Failure injected | Alerts that must fire | First alert | Culprit named |
|---|---|---|---|
| Inventory returns errors | error budget on all three services | 6.6 s | inventory |
| Inventory gets slow | latency budget on all three services | 7.6 s | inventory |
| Orders gets slow | latency budget on gateway and orders, *not* inventory | 7.6 s | orders |
| Orders goes down | service down, error budget on gateway | 7.6 s | orders |
| Orders blocks its event loop | event loop blocked, latency budget on gateway | 10 s | orders |
| Inventory leaks memory | heap near limit, before it crashes | 8 s | – |
| Loki goes down | log shipping failing, *no* impact on requests | 6 s | – |

These times are from one local run with alert windows shortened from hours to seconds. The production windows are tested separately, in [simulated time](monitoring/prometheus/tests/alerts.test.yml): a 10% error rate pages within 15 minutes, and a one-minute blip doesn't.

## How it works

```mermaid
flowchart LR
  user([checkout]) --> gateway --> orders --> inventory
  subgraph stack [Monitoring]
    prometheus[Prometheus] --> alertmanager[Alertmanager]
    loki[(Loki)]
    tempo[(Tempo)]
    grafana[Grafana] --- prometheus & loki & tempo
  end
  gateway & orders & inventory -. metrics .-> prometheus
  gateway & orders & inventory -. logs .-> loki
  gateway & orders & inventory -. traces .-> tempo
  alertmanager --> incidents[Incident recorder]
  incidents -. reads evidence .-> loki & tempo
```

- **Alerts follow error budgets.** Each service promises 99.9% of requests without a server error and 99% under 300 ms. An alert fires when the budget is being used too fast over both a long and a short window, the [multi-window method from Google's SRE Workbook](https://sre.google/workbook/alerting-on-slos/).
- **Incidents come with a suspect.** When inventory fails, gateway and orders alert as well. The [incident recorder](src/incidents) finds the bad requests in the logs, follows their traces, and takes a vote on where each one first went wrong.
- **Everything is linked.** A slow point on a graph opens its trace, and traces and log lines open each other.
- **Test and production alerts are the same.** Both are [generated](monitoring/generate-rules.js) from [`slo.json`](monitoring/slo.json). Only the time windows differ, and a unit test enforces that.
- **The monitoring is monitored.** A heartbeat alert always fires, so if it stops arriving you know that silence doesn't mean health.

## Run it

You need Docker with Compose.

```bash
git clone https://github.com/thor-51/Pulsar.git
cd Pulsar
docker compose up -d --build --wait

curl -X POST localhost:8000/checkout -H 'Content-Type: application/json' -d '{"sku":"widget","quantity":1}'
```

Grafana is at [localhost:3000](http://localhost:3000) (admin / admin), with two dashboards in the *Pulsar* folder. Alerts are listed at [localhost:8080/incidents](http://localhost:8080/incidents).

### Break it

This also needs Node.js 20.18 or newer. A full run takes about 5 minutes, plus image downloads.

```bash
docker compose down
npm ci
npm run chaos:up
npm run chaos              # all seven failures
npm run chaos -- "leaks"   # just one, by name
npm run chaos:down         # also deletes the stored data
```

To break something by hand and watch it in Grafana:

```bash
curl -X POST localhost:8002/faults -H 'Content-Type: application/json' -d '{"type":"latency","ms":600}'
curl -X DELETE localhost:8002/faults
```

The `/faults` endpoint only exists in chaos mode, and every setting has an upper limit.

## What breaking it taught me

- **A memory alert can be too late to matter.** The first version waited for 80% of V8's reported heap limit. In a small container that limit includes space the leak can't use, so the process died before the alert fired. The chaos setup now shrinks that space.
- **Percentiles hide a blocked event loop.** While the loop was stuck for 700 ms at a time, p99 lag stayed under the alert threshold. The alert uses the maximum instead.
- **Retry back-off can make an alert flap.** Counting failed log pushes went quiet between retries, so the alert kept resolving during the outage. It now watches whether the last push worked.
- **One dead service can cut you off from the healthy ones.** This only appeared with real containers in CI. When orders stopped, each waiting request started its own DNS lookup, and they hung. Node resolves names on four threads, so the gateway soon couldn't even find Loki. [Lookups are now shared](src/dns.js).
- **The newest evidence isn't ready yet.** Diagnosis first looked up requests whose traces hadn't been exported, and found nothing. It now skips the last three seconds.

## Limits

- The demo services keep their data in memory and run as single instances.
- Diagnosis covers the two error-budget alerts. The others are measured on the failing service itself, so they name it directly.
- `HeapNearLimit` is less reliable with very small heaps, for the reason above.
- Compose publishes ports on `127.0.0.1` only. Grafana's password is a default, so change it before exposing anything.

## Project layout

```
src/telemetry/    metrics, logs and traces shared by every service
src/services/     gateway, orders, inventory
src/incidents/    alert receiver and diagnosis
src/faults.js     failure injection
monitoring/       SLOs, alert and dashboard generators, stack configuration
chaos/            scenarios, load generator and checks
docs/RUNBOOK.md   what each alert means and what to do
```

`npm test` runs the unit tests. After changing `slo.json` or a generator, run `npm run generate`.

## License

MIT, see [LICENSE](LICENSE).
