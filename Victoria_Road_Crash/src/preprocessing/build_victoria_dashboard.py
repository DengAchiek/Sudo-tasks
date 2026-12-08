"""Build the compact Victoria dashboard snapshot from the supplied source data."""

from __future__ import annotations

import csv
import json
import math
from collections import Counter, defaultdict
from datetime import date, timedelta
from pathlib import Path


VICTORIA_ROOT = Path(__file__).resolve().parents[2]
REPOSITORY_ROOT = VICTORIA_ROOT.parent
DATA_DIR = VICTORIA_ROOT / "data" / "processed"
OUTPUT = REPOSITORY_ROOT / "Roadlens app" / "frontend" / "src" / "api" / "victoria-dashboard.json"
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def integer(value: str | None) -> int:
    try:
        return int(float(value or 0))
    except (TypeError, ValueError):
        return 0


def number(value: str | None) -> float | None:
    try:
        parsed = float(value or "")
        return parsed if math.isfinite(parsed) else None
    except (TypeError, ValueError):
        return None


def read_rows(filename: str):
    with (DATA_DIR / filename).open(newline="", encoding="utf-8-sig") as source:
        yield from csv.DictReader(source)


def make_dashboard(start_date: date | None = None) -> dict:
    yearly: dict[str, list[int]] = defaultdict(lambda: [0, 0, 0])
    by_month = Counter()
    by_year_month = Counter()
    by_weekday = Counter()
    by_hour = Counter()
    people_killed_by_hour = Counter()
    by_severity = Counter()
    by_crash_type = Counter()
    severe_by_crash_type = Counter()
    by_road_class = Counter()
    factor_counts: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    total_records = 0
    severe_records = 0
    fatal_crash_records = 0
    people_killed = 0
    dates: list[date] = []

    for row in read_rows("crashes_cleaned_master.csv"):
        crash_date = date.fromisoformat(row["ACCIDENT_DATE"])
        if start_date and crash_date < start_date:
            continue
        total_records += 1
        dates.append(crash_date)
        year_bucket = yearly[str(crash_date.year)]
        year_bucket[0] += 1
        month = integer(row.get("MONTH")) or crash_date.month
        by_month[month] += 1
        by_year_month[(crash_date.year, month)] += 1
        by_weekday[row.get("DAY_WEEK_DESC") or "Unknown"] += 1
        hour = integer(row.get("HOUR"))
        by_hour[hour] += 1

        severity = integer(row.get("SEVERITY"))
        by_severity[severity] += 1
        is_severe = integer(row.get("IS_SEVERE")) == 1
        killed = integer(row.get("NO_PERSONS_KILLED"))
        injuries = integer(row.get("NO_PERSONS_INJ_2")) + integer(row.get("NO_PERSONS_INJ_3"))
        year_bucket[1] += killed
        year_bucket[2] += injuries
        people_killed_by_hour[hour] += killed
        people_killed += killed
        severe_records += int(is_severe)
        fatal_crash_records += int(severity == 1)

        crash_type = row.get("ACCIDENT_TYPE_DESC") or "Unknown"
        by_crash_type[crash_type] += 1
        if is_severe:
            severe_by_crash_type[crash_type] += 1

        speed = number(row.get("SPEED_ZONE_CLEAN"))
        is_night = hour >= 20 or hour < 6
        groups = [
            ("Night (20:00–05:59)", is_night),
            ("Day (06:00–19:59)", not is_night),
            ("Rain reported", integer(row.get("IS_RAINING")) == 1),
            ("No rain reported", integer(row.get("IS_RAINING")) != 1),
            ("At intersection", integer(row.get("IS_INTERSECTION")) == 1),
            ("Away from intersection", integer(row.get("IS_INTERSECTION")) != 1),
            ("Posted speed zone ≥ 80 km/h", speed is not None and speed >= 80),
            ("Posted speed zone < 80 km/h", speed is not None and speed < 80),
        ]
        for label, included in groups:
            if included:
                factor_counts[label][0] += 1
                factor_counts[label][1] += int(is_severe)

        road_class = (row.get("RMA") or "").strip() or "Unknown"
        by_road_class[road_class] += 1

    annual_trend = [
        {"label": year, "accidents": counts[0], "fatalities": counts[1], "injuries": counts[2]}
        for year, counts in sorted(yearly.items())
    ]
    weekday_distribution = [
        {"name": weekday[:3], "value": by_weekday[weekday]}
        for weekday in WEEKDAYS
        if by_weekday[weekday]
    ]
    month_distribution = [
        {"name": MONTHS[month - 1], "value": by_month[month]}
        for month in range(1, 13)
    ]
    monthly_trend = [
        {"year": year, "label": MONTHS[month - 1], "accidents": by_year_month[(year, month)]}
        for year in sorted({year for year, _ in by_year_month})
        for month in range(1, 13)
        if (year, month) in by_year_month
    ]
    hour_distribution = [
        {
            "label": f"{hour:02d}:00–{(hour + 2) % 24:02d}:00",
            "accidents": sum(by_hour.get(item, 0) for item in (hour, hour + 1)),
            "fatalities": sum(people_killed_by_hour.get(item, 0) for item in (hour, hour + 1)),
        }
        for hour in range(0, 24, 2)
    ]

    geocoded_total = 0
    cells: dict[tuple[str, str], dict] = {}
    for row in read_rows("crashes_geocoded_scored.csv"):
        incident_date = row.get("ACCIDENT_DATE") or ""
        if start_date and incident_date and date.fromisoformat(incident_date) < start_date:
            continue
        geocoded_total += 1
        key = (row.get("LAT_BIN") or "", row.get("LON_BIN") or "")
        if not all(key):
            continue
        cell = cells.setdefault(
            key,
            {
                "count": 0,
                "latitude": 0.0,
                "longitude": 0.0,
                "fatalities": 0,
                "severeCrashes": 0,
                "areas": Counter(),
                "crash_types": Counter(),
                "dates": [],
                "latest_date": "",
                "latest_time": "",
            },
        )
        cell["count"] += 1
        cell["latitude"] += number(row.get("LATITUDE")) or 0.0
        cell["longitude"] += number(row.get("LONGITUDE")) or 0.0
        cell["fatalities"] += integer(row.get("NO_PERSONS_KILLED"))
        cell["severeCrashes"] += int(integer(row.get("IS_SEVERE")) == 1)
        cell["areas"][row.get("LGA_NAME") or "Victoria"] += 1
        cell["crash_types"][row.get("ACCIDENT_TYPE_DESC") or "Unknown"] += 1
        incident_date = row.get("ACCIDENT_DATE") or ""
        if incident_date:
            cell["dates"].append(incident_date)
            incident_time = row.get("ACCIDENT_TIME") or ""
            if (incident_date, incident_time) > (cell["latest_date"], cell["latest_time"]):
                cell["latest_date"] = incident_date
                cell["latest_time"] = incident_time

    ranked_cells = sorted(cells.items(), key=lambda item: item[1]["count"], reverse=True)
    selected_keys = {key for key, _ in ranked_cells[:60]}
    best_cell_by_area: dict[str, tuple[str, str]] = {}
    for key, cell in ranked_cells:
        for area, _ in cell["areas"].most_common():
            best_cell_by_area.setdefault(area, key)
    selected_keys.update(best_cell_by_area.values())
    visible_cells = [(key, cell) for key, cell in ranked_cells if key in selected_keys]
    visible_count = len(visible_cells)
    hotspots = []
    for rank, (key, cell) in enumerate(visible_cells):
        level = "high" if rank < visible_count * 0.2 else "moderate" if rank < visible_count * 0.6 else "lower"
        area = cell["areas"].most_common(1)[0][0].title()
        crash_type = cell["crash_types"].most_common(1)[0][0]
        latitude = cell["latitude"] / cell["count"]
        longitude = cell["longitude"] / cell["count"]
        hotspots.append(
            {
                "id": f"cell-{key[0]}-{key[1]}",
                "name": f"{area} · {float(key[0]):.2f}, {float(key[1]):.2f}",
                "latitude": round(latitude, 6),
                "longitude": round(longitude, 6),
                "incidents": cell["count"],
                "fatalities": cell["fatalities"],
                "severeCrashes": cell["severeCrashes"],
                "level": level,
                "mainCrashType": crash_type,
                "earliestCrashDate": min(cell["dates"]) if cell["dates"] else None,
                "latestCrashDate": cell["latest_date"] or None,
                "latestCrashTime": cell["latest_time"] or None,
                "summary": "Crash records grouped in a 0.01° location cell; count is not a risk rate.",
            }
        )

    cells_with_ten_plus = sum(1 for cell in cells.values() if cell["count"] >= 10)
    cells_with_fatalities = sum(1 for cell in cells.values() if cell["fatalities"] > 0)
    severity_distribution = [
        {"name": "Fatal crash records", "value": by_severity[1], "color": "#dc2626"},
        {"name": "Serious injury crash records", "value": by_severity[2], "color": "#f59e0b"},
        {"name": "Other injury crash records", "value": by_severity[3], "color": "#2563eb"},
    ]
    top_crash_types = [
        {"name": name, "value": count}
        for name, count in by_crash_type.most_common(7)
    ]
    road_type_distribution = [
        {"name": name, "value": count}
        for name, count in by_road_class.most_common(7)
    ]
    descriptive_factors = []
    for name, (count, severe_count) in factor_counts.items():
        if count == 0:
            continue
        rate = severe_count / count
        descriptive_factors.append(
            {
                "factor": name,
                "importance": round(rate, 4),
                "direction": f"{severe_count:,} of {count:,} records were fatal or serious",
            }
        )
    descriptive_factors.sort(key=lambda item: item["importance"], reverse=True)
    associations = [
        {"name": item["factor"], "value": item["importance"]}
        for item in descriptive_factors
    ]

    candidate_sites = []
    for row in read_rows("obj4_candidate_stations.csv"):
        candidate_sites.append(
            {
                "id": row.get("SITE_ID") or f"site-{len(candidate_sites)}",
                "name": f"Candidate site {row.get('SITE_ID') or len(candidate_sites)}",
                "type": "proposed",
                "latitude": number(row.get("LATITUDE")) or 0,
                "longitude": number(row.get("LONGITUDE")) or 0,
                "historicalCrashes": integer(row.get("count")),
            }
        )
    candidate_sites.sort(key=lambda site: site["historicalCrashes"], reverse=True)

    recommended_sites = []
    for row in read_rows("obj4_recommended_sites.csv"):
        recommended_sites.append(
            {
                "id": row.get("SITE_ID") or f"recommended-{len(recommended_sites)}",
                "name": f"Proposed ambulance site {row.get('SITE_ID') or len(recommended_sites)}",
                "type": "proposed",
                "latitude": number(row.get("LATITUDE")) or 0,
                "longitude": number(row.get("LONGITUDE")) or 0,
                "historicalCrashes": integer(row.get("count")),
                "recommended": True,
            }
        )

    identified_hotspots = []
    dbscan_path = ROOT / "outputs" / "data" / "dbscan_hotspots.csv"
    if dbscan_path.exists():
        with dbscan_path.open(newline="", encoding="utf-8-sig") as source:
            for row in csv.DictReader(source):
                latitude = number(row.get("LATITUDE"))
                longitude = number(row.get("LONGITUDE"))
                if latitude is None or longitude is None:
                    continue
                identified_hotspots.append(
                    {
                        "id": f"dbscan-{row.get('HOTSPOT_ID') or len(identified_hotspots)}",
                        "crashCount": integer(row.get("crash_count")),
                        "severeShare": number(row.get("severe_rate")) or 0,
                        "latitude": latitude,
                        "longitude": longitude,
                        "primaryRoad": row.get("primary_road") or "Unknown",
                    }
                )

    siting_scenarios = []
    try:
        for row in read_rows("obj4_scenarios.csv"):
            siting_scenarios.append(
                {
                    "name": row.get("Scenario", ""),
                    "status": row.get("Status", ""),
                    "sitesOpened": integer(row.get("Stations_Opened")),
                    "weightedResponseMinutes": number(row.get("Avg_Weighted_Response_Min")),
                    "demandWithinTenMinutesPercent": number(row.get("Pct_Demand_Within_10m")),
                    "maximumCapacityUtilizationPercent": number(row.get("Max_Capacity_Util_Pct")),
                }
            )
    except FileNotFoundError:
        pass

    demand_zones = []
    for row in read_rows("obj4_demand_zones.csv"):
        demand_zones.append(
            {
                "id": row.get("DEMAND_ID") or f"demand-{len(demand_zones)}",
                "name": row.get("DEMAND_ID") or f"Demand zone {len(demand_zones)}",
                "latitude": number(row.get("LATITUDE")) or 0,
                "longitude": number(row.get("LONGITUDE")) or 0,
                "totalCrashes": integer(row.get("total_crashes")),
                "severeCrashes": integer(row.get("severe_crashes")),
                "urbanArea": row.get("urban_area") or "Unknown",
                "annualWeightedDemand": number(row.get("annual_weighted_demand")) or 0,
            }
        )
    demand_zones.sort(key=lambda zone: zone["annualWeightedDemand"], reverse=True)

    cleaned_rate = geocoded_total / total_records if total_records else 0
    date_start, date_end = min(dates), max(dates)
    total_injuries = sum(counts[2] for counts in yearly.values())
    selected_scenario = next((scenario for scenario in siting_scenarios if scenario["name"] == "Capacitated (p=6)"), None)
    total_demand = sum(zone["totalCrashes"] for zone in demand_zones)
    severe_demand = sum(zone["severeCrashes"] for zone in demand_zones)
    weighted_demand = round(sum(zone["annualWeightedDemand"] for zone in demand_zones), 1)
    model_artifacts = [
        "obj1_ambulance_kmeans.joblib",
        "obj3_log_reg_pipeline.joblib",
        "obj3_hgb_pipeline.joblib",
        "obj5_routable_risk_graph.graphml",
    ]

    return {
        "meta": {
            "source": "Victoria Road Crash Relational Dataset",
            "startDate": date_start.isoformat(),
            "endDate": date_end.isoformat(),
            "cleanedRecords": total_records,
            "geocodedRecords": geocoded_total,
            "geocodedCoveragePercent": round(cleaned_rate * 100, 1),
            "severeCrashRecords": severe_records,
            "fatalCrashRecords": fatal_crash_records,
            "personsKilled": people_killed,
            "personsInjured": total_injuries,
            "locationCells": len(cells),
        },
        "overview": {
            "metrics": [
                {"label": "Crashes recorded", "value": total_records, "helper": "Full historical source data"},
                {"label": "People killed", "value": people_killed, "helper": "Recorded fatalities"},
                {"label": "People injured", "value": total_injuries, "helper": "Serious + other injuries"},
                {"label": "Fatal or serious", "value": f"{severe_records / total_records:.1%}" if total_records else "—", "helper": f"{severe_records:,} crash records"},
                {"label": "Identified hotspots", "value": len(identified_hotspots), "helper": "Full-period DBSCAN model output"},
                {"label": "Proposed stations", "value": len(recommended_sites), "helper": "Selected capacitated p=6 plan"},
                {"label": "Weighted response", "value": f"{selected_scenario['weightedResponseMinutes']:.2f}" if selected_scenario and selected_scenario["weightedResponseMinutes"] is not None else "—", "unit": "min", "helper": "Capacitated p=6 scenario estimate"},
                {"label": "Avg hospital distance", "value": "N/A", "helper": "Not reported in supplied outputs"},
            ],
            "annualTrend": annual_trend,
            "monthlyTrend": monthly_trend,
            "monthlyDistribution": month_distribution,
            "weekdayDistribution": weekday_distribution,
            "severityDistribution": severity_distribution,
            "crashTypeDistribution": top_crash_types,
            "hotspots": hotspots,
            "identifiedHotspots": identified_hotspots,
            "insights": [
                f"The cleaned dataset contains {total_records:,} injury-crash records from {date_start.isoformat()} to {date_end.isoformat()}.",
                f"{severe_records:,} records were fatal or serious; this is a share of reported crashes, not a per-trip risk rate.",
                f"{geocoded_total:,} records have coordinates and are grouped into {len(cells):,} location cells at 0.01° resolution.",
            ],
        },
        "analysis": {
            "annualTrend": annual_trend,
            "monthlyTrend": monthly_trend,
            "weekdayDistribution": weekday_distribution,
            "hourlyDistribution": hour_distribution,
            "roadTypeDistribution": road_type_distribution,
            "insights": [
                "Counts describe records, not risk per trip; traffic-volume denominators are not included.",
                "The source snapshot ends on the latest date present in the supplied cleaned file.",
            ],
        },
        "hotspots": {
            "summary": [
                {"label": "Location cells with 10+ crashes", "value": cells_with_ten_plus, "helper": "0.01° grouped coordinates"},
                {"label": "Highest cell count", "value": hotspots[0]["incidents"] if hotspots else 0, "helper": hotspots[0]["name"] if hotspots else "No geocoded records"},
                {"label": "Cells with fatal crashes", "value": cells_with_fatalities, "helper": "Historical records only"},
            ],
            "locations": hotspots,
            "identifiedHotspots": identified_hotspots,
            "history": annual_trend,
        },
        "severity": {
            "byCrashType": [
                {"name": name, "value": severe_by_crash_type[name]}
                for name, _ in by_crash_type.most_common(7)
                if severe_by_crash_type[name]
            ],
            "byTime": hour_distribution,
            "models": [],
            "confusionMatrix": [],
        },
        "riskFactors": {
            "factors": descriptive_factors,
            "associations": associations,
            "insights": [
                "Bars show the share of records in each group classified fatal or serious, not model importance.",
                "These are descriptive associations and do not show that a condition caused a crash.",
            ],
        },
        "predictions": {
            "models": [],
            "validation": annual_trend,
            "featureImportance": [],
            "modelArtifacts": model_artifacts,
            "notes": [
                "Four model and routing artifacts are included in Victoria_Road_Crash/models/all_trained_models.zip.",
                "The supplied files do not include reproducible holdout scores or a confusion matrix, so model metrics are not displayed.",
                "Crash records alone do not provide traffic exposure or crash-free road-time observations for future crash forecasting.",
            ],
        },
        "coverage": {
            "proposedFacilities": candidate_sites,
            "recommendedFacilities": recommended_sites,
            "demandZones": demand_zones,
            "sitingMethod": {
                "algorithm": "Capacitated p-median facility-location MILP",
                "solver": "scipy.optimize.milp",
                "selectedScenario": "Capacitated (p=6)",
                "routeMatching": "For each selected crash group, the dashboard chooses the lowest saved emergency travel-time route among p=6 proposals reachable on the focused Melbourne graph. Outside that graph, a consented OSRM-compatible route table compares all selected proposals. The saved optimization export has no demand-zone-to-site assignment.",
                "limitations": "Candidate sites are historical crash-coordinate proxies, not verified ambulance depots or approved parcels. Demand zones use the top 60 0.01-degree cells weighted 3x for severe crashes and annualized by source years. Travel-time scenario scores use 1.35 circuity and a fixed 42 km/h speed; coverage is reported, not enforced. Fleet, shift, availability, traffic, and hospital capability are not modeled. The Dijkstra/A* road graph covers a focused Melbourne corridor only; local routes snap to graph nodes within 650 m and omit off-network access distance.",
                "scenarios": siting_scenarios,
            },
            "summary": {
                "candidateSiteCount": len(candidate_sites),
                "demandZoneCount": len(demand_zones),
                "zoneCrashRecords": total_demand,
                "zoneSevereCrashRecords": severe_demand,
                "annualWeightedDemand": weighted_demand,
            },
        },
    }


if __name__ == "__main__":
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    dashboard = make_dashboard()
    end_date = date.fromisoformat(dashboard["meta"]["endDate"])
    dashboard["periods"] = {}
    for period, days in (("30d", 30), ("90d", 90), ("12m", 365)):
        snapshot = make_dashboard(end_date - timedelta(days=days - 1))
        dashboard["periods"][period] = {
            key: snapshot[key]
            for key in ("meta", "overview", "analysis", "hotspots", "severity", "riskFactors")
        }
    OUTPUT.write_text(json.dumps(dashboard, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {OUTPUT.relative_to(ROOT)}")
