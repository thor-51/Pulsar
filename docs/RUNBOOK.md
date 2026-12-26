# Runbook

What each alert means and what to do first. Pages need someone now. Tickets can wait for working hours.

Start with `curl -s localhost:8080/incidents`. For the two budget alerts it names a suspect and up to three example traces.

## AvailabilityBudgetBurn

**Too many requests are failing.** The objective is 99.9% of requests without a 5xx answer. A page means the budget is being used 14.4 times too fast, and a ticket means 6 times.

1. Read the suspect in the incident. The alerting service is often only passing on someone else's failure.
2. Open one of the traces in Grafana (Explore → Tempo) and find the deepest failing span.
3. If the suspect was just deployed, roll it back before investigating further.

## LatencyBudgetBurn

**Too many requests take longer than 300 ms.** The objective is 99% under that. The page and ticket thresholds are the same as above.

1. Check the suspect's *Event loop lag* and *CPU* panels. If lag is high, see [EventLoopBlocked](#eventloopblocked).
2. If those look normal, open a trace: the time is in whatever the suspect was waiting for.

## ServiceDown

**Prometheus can't scrape the service.** It has crashed, is stuck, or can't be reached.

1. Run `docker compose ps` and `docker compose logs --tail 50 <service>`.
2. If the last lines mention `heap out of memory`, look at its *Heap* panel before the crash.

## EventLoopBlocked

**Something synchronous is stopping the service from doing anything else**, for more than 200 ms at a time. Every request waits, including health checks.

1. Look at what the slow requests in the logs have in common, such as a route or an input size.
2. Usual causes: large JSON bodies, regular expressions that backtrack, and synchronous file or crypto calls.

## HeapNearLimit

**More than 80% of the V8 heap limit is in use.** The process dies when it reaches the limit.

1. If the *Heap* panel climbs steadily and never drops, it's a leak. Restart the service to buy time, then compare two heap snapshots.
2. If it jumped with traffic, the limit may just be too low.

## LogShippingFailing

**The service can't push logs to Loki.** Requests aren't affected. Up to 5,000 entries are buffered per service, then the oldest are dropped, and `pulsar_log_entries_dropped_total` counts them.

1. If every service reports it, Loki is the problem: `docker compose logs --tail 50 loki`.
2. Until it's fixed, `docker compose logs <service>` still has everything, but diagnosis won't work.

## Heartbeat

**This one always fires, and that's the point.** The incident service records when it last arrived. If the *Since last alerting heartbeat* panel passes a few minutes, alerts aren't being delivered, so silence doesn't mean health. Check Prometheus first, then Alertmanager.
