# Road safety analysis and RoadLens

This repository contains the RoadLens dashboard and separate road-crash research projects for Victoria, Nairobi, and Austria. Keep each area's source data and analysis in its project folder so that results are not mixed across jurisdictions.

## Repository layout

- `Roadlens app/` — React/Vite frontend, Flask authentication shell, FastAPI scaffold, and Cloudflare Worker deployment files.
- `Victoria_Road_Crash/` — Victorian source and supplied cleaned data, notebooks, the model archive, and preprocessing scripts. The requested `Road_Safety_in_australia.ipynb` is here.
- `Victoria_Road_Crash_One/` — Nairobi crash CSVs, CHIRPS rainfall rasters, and the Nairobi analysis notebook.
- `Austria_Road_Safety/` — Austrian road-safety notebook.
- `requirements.txt` — shared Python analysis and local API dependencies.

## RoadLens dashboard

Install Python requirements from the repository root:

```bash
python -m pip install -r requirements.txt
```

Start the local Flask authentication and static frontend service:

```bash
python "Roadlens app/app.py"
```

In a second terminal, start Vite:

```bash
cd "Roadlens app/frontend"
npm install
npm run dev
```

Open <http://127.0.0.1:5173>. The local account database is stored at `Roadlens app/instance/roadlens.sqlite3`. The dashboard's bundled Victoria snapshot is at `Roadlens app/frontend/src/api/victoria-dashboard.json`; configure `VITE_API_BASE_URL` using `Roadlens app/frontend/.env.example` to connect another analytics API.

The separate FastAPI scaffold can be started from `Roadlens app/` with `uvicorn backend.main:app --reload`.

### Cloudflare deployment

From `Roadlens app/frontend/`, run `npm install` and then `npm run cf:deploy`. Wrangler uses the Worker config and D1 migrations in that folder. The deployed database is separate from the local Flask SQLite database.

## Victoria data and analysis

The supplied Victorian snapshot covers 1 January 2012 through 28 March 2026. It contains 202,550 cleaned injury-crash records; 201,275 records have coordinates. Processed files are in `Victoria_Road_Crash/data/processed/`, and the model archive is in `Victoria_Road_Crash/models/`.

Regenerate the dashboard aggregate and focused Melbourne route graph from the repository root:

```bash
python3 Victoria_Road_Crash/src/preprocessing/build_victoria_dashboard.py
python3 Victoria_Road_Crash/src/preprocessing/build_emergency_route_graph.py
```

Evaluate the supplied model archive with its pinned environment:

```bash
python3.13 -m pip install -r Victoria_Road_Crash/models/requirements-evaluation.txt
python3.13 Victoria_Road_Crash/models/evaluate_model_performance.py
```

See `Victoria_Road_Crash/docs/methodology.md` for data definitions and limitations. Crash counts are not exposure-adjusted risk rates, and route estimates are not live dispatch guidance.

## Nairobi and Austria notebooks

Nairobi files are kept under `Victoria_Road_Crash_One/`; Austria work is under `Austria_Road_Safety/`. Use the notebook-specific data folders and confirm each notebook's source area before comparing results across projects.

## Responsible use

RoadLens is a research and planning aid. Historical crash locations and model estimates are not live incident data or operational dispatch instructions. Protect personal and sensitive information.
