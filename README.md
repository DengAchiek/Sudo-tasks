# Road Safety in Nairobi (RoadLens)

**Team SUDO** | Moringa School capstone

A data science and software project that uses road-crash data to answer three practical questions:

1. **Where** do crashes concentrate (hotspots)?
2. **What** makes a crash severe?
3. **Where should ambulances be based**, and which routes should they take, to reach crashes quickly?

The analysis lives in Jupyter notebooks, built and tested on the **Victoria, Australia** road crash dataset so it can be re-run on Nairobi data when suitable data is available. The results are shown in **RoadLens**, a web app with a public landing page and a login-protected analytics workspace.

**Live app:** https://roadlens-nairobi.nexalixtechnology.workers.dev/analytics

> **Read this first.** Crash records are a *proxy* for emergency demand, not ambulance call records. Travel times are *estimated* from distance and assumed speeds, not observed response times. Nothing here has been validated for operational use. Model outputs support planning and research only.

---

## Team

| Member | Role |
|---|---|
| Moret Lasiti | Data Engineering and Analytics |
| Brandon Mutua | Machine Learning |
| Jewel Odoyo | Geospatial Engineering |
| Achiek Dee Emmanuel | Backend and App Development |
| Veronicah Mbugua | Project Lead, Dashboards, Documentation and Presentation |

---

## What the project does

```
crash data -> cleaning -> when/where patterns -> DBSCAN hotspots -> severity model
           -> ambulance base placement (p-median) -> route optimisation -> RoadLens web app
```

| Stage | Method | Question answered |
|---|---|---|
| Exploration | Time and location summaries | When and where do crashes happen? |
| Hotspots | DBSCAN on crash coordinates | Which junctions and corridors repeat? |
| Severity | Logistic regression and gradient boosting | Which factors go with fatal or serious crashes? |
| Ambulance placement | KMeans (rough start), then p-median and capacitated optimisation (MILP) | Where should bases go to cut response time? |
| Routing | Dijkstra and A\* on the road network, plus a risk-weighted route | How do ambulances get there, and which route is lower risk? |

---

## Data

| Dataset | Location in repo | Size |
|---|---|---|
| Victoria, Australia road crash data | `Victoria_Road_Crash/data/raw/victorian_road_crash_data.csv` | 202,554 crashes, 2012 to Mar 2026 |

Source: [Victoria Road Crash Data](https://opendata.transport.vic.gov.au/dataset/victoria-road-crash-data) (Victorian Government open data).

Why Victoria? Access to the NTSA data for Nairobi could not be obtained, so the group built the workflow on the Victoria dataset, which has the severity, road and location fields the analysis needs.

Keep the raw file unchanged. Write cleaned outputs elsewhere.

---

## Repository guide

### Notebooks and data

```
Victoria_Road_Crash/
├── data/
│   └── raw/
│       └── victorian_road_crash_data.csv
└── notebooks/
    ├── 01_data_cleaning/
    │   └── victoria_road_crash_eda.ipynb
    └── 03_machine_learning/
        └── Road_Safety_in_Victoria.ipynb
index.ipynb
```

| File | What it contains |
|---|---|
| `Victoria_Road_Crash/data/raw/victorian_road_crash_data.csv` | The raw crash-level data (one row per crash). |
| `Victoria_Road_Crash/notebooks/01_data_cleaning/victoria_road_crash_eda.ipynb` | Cleaning and exploratory analysis: duplicate checks, missing locations (1,275 crashes have none), severity, and trends over time. |
| `Victoria_Road_Crash/notebooks/03_machine_learning/Road_Safety_in_Victoria.ipynb` | The full workflow: loading and joining tables, data quality checks, time patterns, DBSCAN hotspots, severity models, ambulance base placement, and routing. |
| `index.ipynb` | An early exploration notebook. It uses local file paths, so edit them before running it on another machine. |

### Web app

| Path | What it contains |
|---|---|
| `frontend/` | RoadLens interface, built with React, Vite and TypeScript. Pages: landing, login/register, and an analytics workspace (accident analysis, hotspots, severity, risk factors, predictions, emergency response, community reports, settings, admin dashboard). |
| `frontend/wrangler.jsonc`, `frontend/worker.ts`, `frontend/migrations/` | Cloudflare Workers deployment, with a D1 database for accounts and usage metrics. |
| `app.py` | Flask service for local login and registration. It also serves the built frontend. |
| `backend/main.py` | FastAPI scaffold with a health check. The `routes/`, `schemas/` and `services/` folders are empty placeholders. |

### Source code and documentation

| Path | Status |
|---|---|
| `src/` | Package skeleton (`preprocessing`, `features`, `models`, `geospatial`, `optimization`). Empty so far, so the code currently lives in the notebooks. |
| `docs/` | `methodology.md`, `data_dictionary.md` and `api_documentation.md` are placeholder stubs that still need writing. |

---

## Key findings

- **When:** crashes peak at 3 to 5pm, with a smaller bump at 8am. Fridays are busiest and Sundays quietest. There is no strong seasonal pattern.
- **Where:** DBSCAN (250 m, at least 30 crashes) breaks central Melbourne into usable hotspots. Elizabeth St is the biggest (1,454 crashes, about 29% severe). Some smaller hotspots are more dangerous: one stretch of St Kilda Rd has about 47% severe crashes.
- **Severity:** about 37% of crashes are fatal or serious. Severity models scored a ROC-AUC of about 0.64 to 0.65, so the available features carry limited signal.
- **Ambulance placement:** the p-median model compares 4, 6 and 8 stations. More stations lower the average weighted response time (about 11.4 min with 4 stations down to about 9.7 min with 8 capacitated stations), and a capacity limit spreads the load across stations.
- **Routing:** the fastest route and the risk-weighted route were mostly the same, and only a high risk weight changed the route slightly.

---

## Getting started

**1. Set up Python**

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

**2. Run the notebooks.** Open them in Jupyter or Google Colab, in this order:

1. `Victoria_Road_Crash/notebooks/01_data_cleaning/victoria_road_crash_eda.ipynb`
2. `Victoria_Road_Crash/notebooks/03_machine_learning/Road_Safety_in_Victoria.ipynb`

Set the file paths in the first cells to where the data is on your machine. In Colab, upload the CSV to `/content/` and point the paths there.

**3. Run the web app locally**

```bash
# Terminal 1: authentication service (http://127.0.0.1:5000)
python app.py

# Terminal 2: frontend dev server (http://127.0.0.1:5173)
cd frontend
npm install
npm run dev
```

Until an analytics API is connected (`VITE_API_BASE_URL` in `frontend/.env.example`), the analytics pages show clearly labelled illustrative data. Login uses an HTTP-only session cookie. Accounts are stored in `instance/roadlens.sqlite3` with scrypt-hashed passwords, and a password needs at least 10 characters. Set `ROADLENS_COOKIE_SECURE=true` when serving over HTTPS.

To build the frontend for Flask to serve, run `npm run build` inside `frontend/`.

---

## Deployment (Cloudflare Workers)

The Vite build is served as Worker static assets, and accounts are stored in a Cloudflare D1 database (passwords use PBKDF2-HMAC-SHA256 with 600,000 iterations). The configuration is in `frontend/wrangler.jsonc` and the database schema is in `frontend/migrations/`.

From `frontend/`:

```bash
npm install
npm run cf:login
npm run cf:db:create
npm run cf:db:migrate:remote
npm run cf:deploy
```

When Wrangler asks to add the D1 binding to the config, accept so it records the database ID. Run `npm run cf:dev` to preview the Worker with a local D1 database. The production database starts empty, so accounts from the local Flask database must register again.

### Admin dashboard

The admin-only page at `/analytics/admin` shows request volume, response times, HTTP errors, page views, top pages and signed-in activity over 24 hours, 7 days or 30 days. Metrics are stored as minute-level aggregates for 90 days. IP addresses and request-level histories are not stored.

New accounts get the regular `user` role. To make an account an admin on the deployed app:

```bash
npx wrangler d1 execute roadlens-auth --remote --command "UPDATE users SET role = 'admin' WHERE email = 'you@example.com';"
```

For the local Flask database:

```bash
python -c "import sqlite3; c=sqlite3.connect('instance/roadlens.sqlite3'); c.execute('UPDATE users SET role=? WHERE email=?', ('admin', 'you@example.com')); c.commit()"
```

---

## Limitations

- The results come from Victoria, Australia. They do not transfer directly to Nairobi.
- Travel times use assumed speeds and distance, with no live traffic.
- Candidate ambulance sites are not confirmed stations or emergency departments.
- The severity models are weak, so they show associations, not causes.
- The hotspot run in the ambulance step uses only the most recent 50,000 crashes to save memory.

## Responsible use

This project is for research and decision support. Do not treat model outputs as evidence about individual drivers, or as a substitute for official road-safety decisions. Protect personal and sensitive information.
