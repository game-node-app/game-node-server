# p95 benchmark: company and franchise pages

Date: 2026-12-09. Not the production host: this checkout has no production credentials.
The benchmark ran against the local copy of the production catalog.

## Environment

- MySQL 8.4.13 at `127.0.0.1:3306`, database `gamenode`:
  393,249 games, 68,701 companies, 2,615 franchises.
- Redis 8.10 at `127.0.0.1:6379` (same cache and throttler stores as the API).
- Node.js 24.22.1, server built with `pnpm build` and started with
  `node dist/src/main` on port 5057 (`DB_*` and `REDIS_URL` pointing at the local stack).
- Endpoints called over real HTTP; the timer covers the request and reading the whole
  response body.

## Method

- **Cache miss (DB path):** before every sample, the endpoint's exact cache key and the
  throttler `:hits`/`:blocked` keys were deleted, so each sample paid the full
  service + MySQL cost. 10 warm-up requests, then 300 measured samples per endpoint.
- **Cache hit:** after a warm-up, 200 measured requests without deleting keys.
- **Concurrency:** 10 workers, 300 requests per endpoint, cache hits. The app caps 8
  active requests per client (`MAX_ACTIVE_PER_CLIENT`), so the two extra requests queue
  and poll every 50 ms; that queueing is included in the latency.
- p95 is nearest-rank over the measured samples. The first request after a MySQL
  restart is reported separately as cold start, not hidden inside p95.

## Results (ms)

| Endpoint | Miss p50 | Miss p95 | Miss p99 | Hit p50 | Hit p95 | Hit@10 p50 | Hit@10 p95 | Hit@10 p99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `GET /v1/game/companies/70` (Nintendo) | 21.71 | **23.20** | 25.06 | 2.44 | 3.31 | 4.91 | 8.39 | 55.66 |
| `GET /v1/game/companies/70/games` | 20.18 | **23.02** | 26.24 | 2.51 | 2.72 | 5.57 | 12.36 | 59.18 |
| `GET /v1/game/companies/70/games?role=developer` | 10.63 | **12.48** | 13.16 | 2.51 | 2.71 | 5.73 | 9.44 | 56.47 |
| `GET /v1/game/companies/1` (Electronic Arts) | 15.48 | **18.24** | 21.24 | 2.44 | 2.62 | 5.12 | 8.11 | 57.89 |
| `GET /v1/game/companies/1/games` | 13.73 | **16.65** | 18.54 | 2.47 | 2.69 | 5.02 | 8.34 | 57.63 |
| `GET /v1/game/companies/1012` (FromSoftware) | 6.39 | **7.26** | 8.37 | 2.22 | 2.37 | 3.77 | 5.98 | 55.39 |
| `GET /v1/game/companies/1012/games` | 5.73 | **6.79** | 7.52 | 2.49 | 2.72 | 4.96 | 7.54 | 58.43 |
| `GET /v1/game/franchises/1124` (Dark Souls) | 3.55 | **3.80** | 4.17 | 2.17 | 2.35 | 3.27 | 5.75 | 56.12 |
| `GET /v1/game/franchises/1124/games` | 4.40 | **4.97** | 6.38 | 2.41 | 2.62 | 4.65 | 8.38 | 57.34 |

**Worst measured p95: 23.20 ms** (Nintendo details, cache miss), against a 100 ms
threshold. The worst cache-hit p95 under 10 concurrent clients is 12.36 ms. The p99 of
the concurrent runs is ~55–59 ms because requests above the 8-per-client cap wait in a
50 ms poll loop; the maximum observed was 162.54 ms on one queued Nintendo developer
request.

## Cold start (separate from p95)

With MySQL restarted and the cache empty, the first request of each endpoint took:

| Endpoint | First request |
| --- | ---: |
| Nintendo details | 1.174 s |
| Nintendo games | 1.340 s |
| Electronic Arts details | 1.160 s |
| FromSoftware details | 0.227 s |

That is the buffer-pool/pool-reconnection cost after a database restart, not the steady
state measured above. It is the known one-off cost that the 1-hour cache absorbs for
repeated traffic.

## Conclusion

Every endpoint path has p95 well below 100 ms on this production-sized copy, with a
4.3x margin on the slowest path. The remaining risk is a cold database, where the first
request can exceed 100 ms; that case is outside p95 and is reported above rather than
excluded.
