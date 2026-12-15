# Truck Flow · Weather-aware truck routing

Truck Flow compares truck routes using the weather forecast **for the hour the truck reaches each checkpoint**. A faster route can rank lower if it puts the driver in severe weather for more miles.

[**Open the live demo**](https://truck-flow-psi.vercel.app) · [Architecture](docs/architecture.md) · [Test strategy](docs/Testing%20strategy.md) · [Benchmarks](docs/performance-results.md)

Choose **Try an example: Denver → Salt Lake City**. No account is required. The first request can take about a minute while the free servers wake up. Select a route, then click a checkpoint to see which conditions determined its risk rating.

## Why the fastest route can rank last

In this [recorded Denver → Salt Lake City trip](frontend/e2e/fixtures/analyze.json), Route C adds about 88 minutes compared with Route A but avoids 75 miles of moderate weather risk. All three routes had zero miles rated High or worse, so average risk decided the ranking.

| Rank | Route | Drive time | Moderate risk | Average risk (1–5) |
| --- | --- | ---: | ---: | ---: |
| 1 | **C · Recommended** | 9 h 35 min | 0 mi | 1.00 |
| 2 | B | 8 h 47 min | 50 mi | 1.10 |
| 3 | A · Fastest | 8 h 08 min | 75 mi | 1.14 |

The live demo uses current forecasts, so its recommendation can change with departure time.

## How it works

- **React + TypeScript** render the routes with MapLibre and a 48-hour weather overlay with deck.gl.
- **Django** requests truck routes from HERE, calculates arrival times and sends checkpoints to a separate Flask risk service.
- **Flask** matches checkpoints to hourly forecasts and applies wind, precipitation and load rules. Shared Pydantic models define the contract between services.

In a [local Chicago → Denver benchmark](docs/performance-results.md), comparing three routes with 139 checkpoints took **2.4 seconds with a warm cache** and **4.3 seconds with a cold cache**. Both runs included live provider calls.

## Features

**Core**

- **Three truck routes:** HERE Routing v8 in truck mode, using the gross weight (load + tare).
- **Checkpoints with ETAs:** every 10, 25 or 50 mi. Each one gets the forecast for its arrival hour from Open-Meteo.
- **Risk rules:** wind, rain and snow thresholds, plus a load rule: strong wind combined with a heavy load raises the level (spec §5).
- **Ranking:** routes are ordered by No Travel miles, then Severe miles, High miles, average risk and duration. The recommendation states which of these decided it.
- **Map:** shows every route, with the selected one coloured by risk. Clicking a checkpoint shows its weather and the reason for its rating.
- **Corridor heatmap:** a slider covers 0–48 h after departure. All 49 frames load up front, so moving the slider makes no network calls.

**Extras** (informational only; none of them changes a risk score or the ranking)

- **Place suggestions while typing,** with an optional country filter for each field.
- **Metric/imperial toggle** for every number on screen, including the trip form.
- **NWS weather alerts** along US routes.
- **Saved trips,** kept in the browser, or on the server when signed in.
- **Optional accounts:** name and country, with saved trips stored per user.
- **Mobile layout** with a bottom sheet and a touch-friendly slider.
- **Driving mode:**
  - follows the phone's GPS;
  - re-checks the road ahead every 15 min, or sooner after 25 mi driven;
  - warns on screen and by voice when weather makes another route safer.

## Judgement calls

Where the brief is ambiguous, we chose as follows. The full reasoning is in [docs/projects specification.md](docs/projects%20specification.md) §5–6.

| Question | Our choice |
| --- | --- |
| A value sits on a shared boundary (e.g. rain 0.25 in/hr is listed under both Moderate and High) | Each band includes its lower edge, so the value goes to the higher class: wind 25 mph is Moderate, rain 0.25 in/hr is High. |
| Rain of exactly 1.00 in/hr, snow of exactly 3.0 in/hr | Severe. The brief says No Travel starts *above* these values. |
| No Travel miles in the ranking | Ranked first, before the brief's four keys (Severe miles, High miles, average risk, travel time), which keep their order. Otherwise a route with No Travel miles and no Severe miles could beat one with only Severe miles. |
| Severe vs No Travel miles | Counted separately; each route reports both. |
| Turning checkpoint levels into miles | The route is split into stretches between consecutive checkpoints (origin and destination included). Each stretch takes the **worse** of its two checkpoint levels. |
| Average risk | Distance-weighted mean of stretch scores (Low = 1 … No Travel = 5). |
| Near-ties | Miles are compared to 0.1 mi and average risk to 0.01, so rounding noise never decides the ranking. Travel time is compared exactly. |
| Weight for the load rules | The load as the user enters it. The router gets gross weight = load + tare (default 35,000 lb). |
| Load rules | Can only raise a level, never lower it. |
| Wind | Sustained wind at 10 m, not gusts. |
| Rain | Rain plus showers (liquid), in in/hr. Snowfall is rated separately, converted to in/hr. |
| Forecast time at a checkpoint | Departure + the router's travel time to that point, rounded to the nearest forecast hour. |
| Heatmap hour 0 | The departure hour; the slider runs 0–48 h forward from it. |
| Fewer than 3 distinct routes from the router | Near-duplicates (more than 90% shared) are dropped, and extra options are made through via-points to either side. Fewer than 3 are shown only when no third road exists, with the reason stated. |

## Architecture

```mermaid
flowchart LR
    A["Website<br/>(React)"] --> B["API<br/>(Django)"]
    B --> C["Risk engine<br/>(Flask)"]
    B --> D["HERE<br/>routes"]
    C --> R["Weather relay<br/>(Vercel)"]
    R --> E["Open-Meteo<br/>weather"]
    B --> F[("Database<br/>accounts")]
```

1. The **website** collects the trip and shows routes, risk and the heatmap.
2. The **API** finds three truck routes on HERE and places checkpoints along each.
3. The **risk engine** gets the weather for each checkpoint and rates it, Low to No Travel.
4. The **API** ranks the routes, safest first, and sends them back.

The risk engine is private: only the API can call it.

| Folder | What it is |
| --- | --- |
| `frontend/` | React 19, TypeScript, Vite, MapLibre, deck.gl, TanStack Query, Zustand, Tailwind |
| `backend/` | Django 6 + DRF: the only public API, plus the `accounts` app |
| `risk_engine/` | Flask: internal service called only by Django (requires the `X-Internal-Token` header) |
| `shared/` | Pydantic schemas used by both Python services |
| `docs/` | Specification, architecture, API contracts, testing strategy, deployment |

Data sent between services always uses imperial units (mi, mph, in/hr, lb) and UTC ISO 8601 times. The metric toggle only changes what is shown on screen.

## Run locally

You need Python 3.14, Node 24 and a [HERE](https://platform.here.com/) API key with access to Routing v8, Geocoding & Search v7 and Autocomplete.

### 1. Install

```bash
# from the repo root: one virtual environment for both Python services
python -m venv .venv
.venv\Scripts\activate            # Windows (macOS/Linux: source .venv/bin/activate)

cd backend && pip install -r requirements-dev.txt && cd ..
cd risk_engine && pip install -r requirements-dev.txt && cd ..
cd frontend && npm ci && cd ..
```

The requirements install `shared/` in editable mode, so both services pick up schema changes immediately.

### 2. Configure

Copy each example file to the name shown, then fill it in:

| Copy | To | Set |
| --- | --- | --- |
| `backend/.env.example` | `backend/.env` | `HERE_API_KEY`, and `RISK_ENGINE_TOKEN` (any long random string) |
| `risk_engine/.env.example` | `risk_engine/.env` | the **same** `RISK_ENGINE_TOKEN`, and `NWS_USER_AGENT` (app name + a contact) |
| `frontend/.env.example` | `frontend/.env.local` | nothing; the defaults point at the local backend |

Keep `.env` files out of git; only the `.env.example` files are committed. If the two tokens differ, analysis fails with 401 from the risk engine.

Other backend settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `DJANGO_DEBUG` | `false` | Set to `true` locally to use SQLite and a development secret key |
| `DATABASE_URL` | unset | Postgres URL; required when `DJANGO_DEBUG` is false |
| `DJANGO_SECRET_KEY` | none | Required when `DJANGO_DEBUG` is false |
| `TRUCK_TARE_LB` | `35000` | Added to the load to get the gross weight sent to the router |
| `NUM_PROXIES` | | Proxy hops in front of Django, used to find the client IP for rate limits |

### 3. Create the database

```bash
cd backend && python manage.py migrate && cd ..
```

Locally this creates `backend/db.sqlite3` (git-ignored). Optionally, run `python manage.py createsuperuser` to get a staff account that can see `/api/admin/stats`.

### 4. Start the three services

Use three terminals, all started from the repo root with the virtual environment active:

```bash
python risk_engine/app.py                               # risk engine on :5001
python backend/manage.py runserver 127.0.0.1:8000       # API on :8000
npm --prefix frontend run dev                           # app on http://localhost:5173
```

Open http://localhost:5173 and try **Denver, CO → Salt Lake City, UT** with a 40,000 lb load. The status pill in the header reads "Services ready" once the API and risk engine are both reachable.

## Tests and checks

Run from the repo root; each line returns there, so they work in any order.

```bash
(cd shared && pytest -q)
(cd risk_engine && pytest -q)
(cd backend && pytest -q)        # includes full-stack scenarios S1–S10 against a real Flask app
ruff check .

(cd frontend && npm test)        # Vitest
(cd frontend && npm run e2e)     # Playwright + axe (API and map mocked; first run: npx playwright install chromium)
(cd frontend && npm run lint && npm run typecheck && npm run format:check)
```

None of these call HERE, Open-Meteo or NWS: tests replay recorded provider responses (`backend/tests/fixtures/`, `risk_engine/tests/fixtures/`, `shared/fixtures/`). CI (`.github/workflows/ci.yml`) runs all of them on every push. Live checks against the real providers are in `backend/scripts/core_check_chunk*.py` and `backend/scripts/perf_check.py`, and need the API key. There is no `core_check_chunk3.py`: Chunk 3 is the frontend, so its core check is a walkthrough in the browser, backed by the Playwright E2E suite.

## Deploy

- **Backend:** the API, the risk engine and Postgres deploy to Render from [`render.yaml`](render.yaml). Django runs its migrations on start.
- **Frontend:** deploys to Vercel with the project root set to `frontend`. The same Vercel project hosts `frontend/api/open-meteo.ts`, a small relay that forwards the risk engine's weather requests: Render's shared free IPs are over Open-Meteo's per-IP daily limit.

Follow [docs/deployment.md](docs/deployment.md) step by step: secrets, CORS, the staff account, checking `NUM_PROXIES`, and the live core checks.

Free-tier notes:

- Render services sleep after 15 minutes idle; the first request wakes them.
- Render's free Postgres expires after a limited time.

## API

All public endpoints are under `/api/`. The main ones:

| Endpoint | Purpose |
| --- | --- |
| `POST /api/analyze` | Ranked routes with checkpoints and risk |
| `GET /api/heatmap` | 49 hourly heatmap frames for the corridor |
| `POST /api/alerts` | NWS alerts along the route |
| `GET /api/places/suggest`, `/lookup` | Place suggestions while typing |
| `/api/auth/*`, `/api/trips` | Accounts and saved trips |
| `GET /api/health` | Health of the API and the risk engine |

Full request and response shapes, error codes and rate limits are in [docs/API contracts.md](docs/API%20contracts.md). A running backend also serves an OpenAPI schema at `/api/schema`, with Swagger UI at `/api/docs`.

## Documentation

- [Specification](docs/projects%20specification.md): requirements, risk rules, interpretation decisions
- [Architecture](docs/architecture.md): design, data flow, ADRs
- [Testing strategy](docs/Testing%20strategy.md): what is tested and why
- [Tech stack](docs/tech%20stack.md) and [performance results](docs/performance-results.md)

## Data sources

- Routing, geocoding and place suggestions: [HERE](https://www.here.com/)
- Forecasts: [Open-Meteo](https://open-meteo.com/)
- US weather alerts: [National Weather Service](https://www.weather.gov/documentation/services-web-api)
- Map tiles: [OpenFreeMap](https://openfreemap.org/) with [OpenStreetMap standard tiles](https://www.openstreetmap.org/copyright) as a fallback. © OpenStreetMap contributors.
