# Victoria road-safety data

## Supplied files

- `Victoria_Road_Crash/data/processed/crashes_cleaned_master.csv`: 202,550 cleaned injury-crash records and 46 fields.
- `Victoria_Road_Crash/data/processed/crashes_geocoded_scored.csv`: 201,275 records with coordinates and 0.01° location bins.
- `Victoria_Road_Crash/data/processed/crashes_cleaned_metadata.json`: cleaning notes, source description, and study-area context.
- `Victoria_Road_Crash/data/processed/obj4_candidate_stations.csv` and `obj4_demand_zones.csv`: ambulance-placement inputs.
- `Victoria_Road_Crash/models/all_trained_models.zip`: four supplied clustering, severity, and routing artifacts.

The record dates run from 1 January 2012 through 28 March 2026. The cleaned table excludes four non-injury anomalies according to its metadata. `IS_SEVERE` marks fatal or serious crashes; `SEVERITY` distinguishes fatal, serious-injury, and other-injury records.

## Dashboard preparation

Run `python3 Victoria_Road_Crash/src/preprocessing/build_victoria_dashboard.py` to regenerate `Roadlens app/frontend/src/api/victoria-dashboard.json`. The script calculates annual, weekday, hourly, crash-type, severity, and road-management-class counts. It groups geocoded records into 0.01° cells and retains the busiest cells plus one representative cell for each recorded local government area.

The placement view shows candidate locations and demand zones from the supplied objective 4 files. The emergency-response page compares the saved p=4, p=6, and capacitated scenarios. Their export has no per-zone station assignment or raw MILP objective value, so an individual crash group is matched to a selected p=6 site by computed route time and is not described as a solver assignment.

## Emergency response routes

After generating `outputs/models/routable_risk_graph.graphml` from the notebook, run `python3 Victoria_Road_Crash/src/preprocessing/build_emergency_route_graph.py` to compact it into `Roadlens app/frontend/public/data/victoria-emergency-road-graph.json.gz`. Generated `outputs/` artifacts are kept locally and are excluded from Git. The browser uses the included compressed graph's directed edges and saved emergency travel-time weights for Dijkstra or A* routes. A* uses haversine distance divided by the graph's maximum effective edge speed as its lower-bound heuristic. Route endpoints must snap to a graph node within 650 m; distances exclude the off-network snap. The included graph covers a focused Melbourne corridor, not all of Victoria.

For locations outside the graph, the page asks before sending coordinates to the configured OSRM-compatible service. That service compares all selected p=6 sites and up to eight nearby public hospitals by estimated driving time, then returns both route geometries. The local graph path compares only p=6 sites and public hospitals reachable in that graph; the panel shows how many selected sites were in scope. Both sources use static estimates, not live traffic or dispatch data.

Hospital points now come from the Australian Government Department of Health declared public-hospital layer. The points do not include private hospitals, emergency department capacity, current availability, or clinical capability. Route-time ranking is a geographic planning aid, not a clinical referral.

Crash markers are 0.01° historical groups. They expose the latest recorded date/time and the group's date range when those source fields are present; they do not identify a single incident or predict its severity.

## Interpretation limits

Crash counts are not exposure-adjusted rates: traffic volume and crash-free road-time observations are not included. Condition comparisons show the share of recorded crashes classified fatal or serious within each group; they are descriptive and do not establish causation. `Victoria_Road_Crash/models/evaluate_model_performance.py` evaluates the saved severity pipelines on a later chronological holdout and measures spatial K-means separation on later crash coordinates; the report is generated at `Roadlens app/frontend/src/api/model-evaluation.json`. It is retrospective Victorian crash-record evaluation, not ongoing production monitoring, live emergency response performance, or dispatch validation. Historical crash locations do not predict future crashes.
