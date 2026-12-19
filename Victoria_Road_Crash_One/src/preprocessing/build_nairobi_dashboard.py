"""Build the static Nairobi dashboard snapshot from the supplied Ma3Route CSVs."""

from __future__ import annotations

import csv
import json
import math
from collections import Counter, defaultdict
from datetime import date, datetime
from pathlib import Path


REPOSITORY_ROOT = Path(__file__).resolve().parents[3]
PROJECT_ROOT = REPOSITORY_ROOT / "Victoria_Road_Crash_One"
SOURCE_DIR = PROJECT_ROOT / "data" / "raw" / "KEN_2012-2023_RTC_v01_M_CSV"
OUTPUT = REPOSITORY_ROOT / "Roadlens app" / "frontend" / "src" / "api" / "nairobi-dashboard.json"
TAG_FIELDS = [
    ("Fatality terms", "contains_fatality_words", "#df7373"),
    ("Pedestrian terms", "contains_pedestrian_words", "#e6a23c"),
    ("Matatu terms", "contains_matatu_words", "#62b9a7"),
    ("Motorcycle terms", "contains_motorcycle_words", "#829ce4"),
]
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
RANGE_YEARS = {"30d": (2012, 2015), "90d": (2016, 2019), "12m": (2020, 2023)}


def read_rows() -> list[dict]:
    rows = []
    for filename, source in (
        ("ma3route_crashes_algorithmcode.csv", "Algorithm-coded"),
        ("ma3route_crashes_manualcode.csv", "Manually coded"),
    ):
        with (SOURCE_DIR / filename).open(newline="", encoding="utf-8-sig") as handle:
            for row in csv.DictReader(handle):
                crash_day = date.fromisoformat(row["crash_date"])
                try:
                    event_time = datetime.fromisoformat(row["crash_datetime"])
                except (TypeError, ValueError):
                    event_time = datetime.combine(crash_day, datetime.min.time())
                latitude = float(row["latitude"])
                longitude = float(row["longitude"])
                reports = max(0, int(float(row.get("n_crash_reports") or 0)))
                tags = {field: int(float(row.get(field) or 0)) == 1 for _, field, _ in TAG_FIELDS}
                rows.append({
                    "date": crash_day,
                    "time": event_time,
                    "latitude": latitude,
                    "longitude": longitude,
                    "reports": reports,
                    "tags": tags,
                    "source": source,
                })
    return rows


def count_distribution(counts: Counter, colors: dict[str, str] | None = None) -> list[dict]:
    return [
        {"name": str(name), "value": int(value), **({"color": colors[name]} if colors and name in colors else {})}
        for name, value in counts.items()
    ]


def make_snapshot(rows: list[dict]) -> dict:
    records = len(rows)
    total_reports = sum(row["reports"] for row in rows)
    if not rows:
        return {
            "overview": {"metrics": [], "annualTrend": [], "monthlyTrend": [], "monthlyDistribution": [], "weekdayDistribution": [], "severityDistribution": [], "crashTypeDistribution": [], "hotspots": [], "insights": []},
            "analysis": {"annualTrend": [], "monthlyTrend": [], "weekdayDistribution": [], "hourlyDistribution": [], "roadTypeDistribution": [], "insights": []},
            "hotspots": {"summary": [], "locations": [], "history": []},
            "severity": {"byCrashType": [], "byTime": [], "models": [], "confusionMatrix": []},
            "riskFactors": {"factors": [], "associations": [], "insights": []},
        }

    first_day = min(row["date"] for row in rows)
    last_day = max(row["date"] for row in rows)
    years = Counter()
    months = Counter()
    year_months = Counter()
    weekdays = Counter()
    hours = Counter()
    tag_counts = Counter()
    source_counts = Counter()
    cells = defaultdict(list)

    for row in rows:
        day = row["date"]
        year = day.year
        years[year] += row["reports"]
        months[day.month] += row["reports"]
        year_months[(year, day.month)] += row["reports"]
        weekdays[day.weekday()] += row["reports"]
        hours[(row["time"].hour // 2) * 2] += row["reports"]
        source_counts[row["source"]] += 1
        for label, field, _ in TAG_FIELDS:
            if row["tags"][field]:
                tag_counts[label] += 1

        # Round to a 0.01° location cell. This is an aggregation bin, not an exact site.
        key = (math.floor(row["latitude"] * 100 + 0.5), math.floor(row["longitude"] * 100 + 0.5))
        cells[key].append(row)

    total_cells = len(cells)
    repeated_cells = sum(len(items) > 1 for items in cells.values())
    cell_counts = sorted((len(items) for items in cells.values()))
    low_cut = cell_counts[max(0, int((len(cell_counts) - 1) / 3))]
    high_cut = cell_counts[max(0, int(2 * (len(cell_counts) - 1) / 3))]
    locations = []
    for (lat_bin, lon_bin), items in cells.items():
        lat = sum(item["latitude"] for item in items) / len(items)
        lon = sum(item["longitude"] for item in items) / len(items)
        reports = sum(item["reports"] for item in items)
        tag_hits = {label: sum(item["tags"][field] for item in items) for label, field, _ in TAG_FIELDS}
        common_tags = [label for label, count in tag_hits.items() if count == max(tag_hits.values()) and count > 0]
        main_tag = " + ".join(common_tags) if common_tags else "No listed text tag"
        cell_dates = [item["date"] for item in items]
        locations.append({
            "id": f"na-0.01-{lat_bin}-{lon_bin}",
            "name": f"{lat:.3f}, {lon:.3f}",
            "latitude": round(lat, 6),
            "longitude": round(lon, 6),
            "incidents": len(items),
            "reports": reports,
            "fatalityMentions": tag_hits["Fatality terms"],
            "level": "high" if len(items) >= high_cut else "moderate" if len(items) >= low_cut else "lower",
            "mainCrashType": main_tag,
            "earliestCrashDate": min(cell_dates).isoformat(),
            "latestCrashDate": max(cell_dates).isoformat(),
            "latestCrashTime": max(items, key=lambda item: item["time"])["time"].strftime("%H:%M:%S"),
            "summary": f"{len(items):,} coded observations · {reports:,} linked Ma3Route reports · 0.01° location bin",
            "tagCounts": tag_hits,
        })
    locations.sort(key=lambda point: (-point["reports"], point["id"]))

    annual = [{"label": str(year), "accidents": years[year], "observations": sum(row["date"].year == year for row in rows)} for year in sorted(years)]
    monthly_trend = [{"year": year, "label": MONTHS[month - 1], "accidents": value} for (year, month), value in sorted(year_months.items())]
    weekday_dist = [{"name": WEEKDAYS[index], "value": weekdays[index]} for index in range(7)]
    hourly_dist = [{"label": f"{hour:02d}:00–{hour + 2:02d}:00", "accidents": hours[hour]} for hour in range(0, 24, 2)]
    tag_dist = [{"name": label, "value": tag_counts[label], "color": color} for label, _, color in TAG_FIELDS]
    source_text = ", ".join(f"{name}: {value:,}" for name, value in source_counts.items())
    insights = [
        f"{records:,} coded observations carry {total_reports:,} linked Ma3Route report counts.",
        f"Source files: {source_text}.",
        f"{first_day.isoformat()} to {last_day.isoformat()} · {total_cells:,} rounded 0.01° location bins.",
        "Narrative tags can overlap and are not verified injury or fatality outcomes.",
    ]
    metrics = [
        {"label": "Coded observations", "value": records, "helper": "Rows across the two supplied CSVs"},
        {"label": "Linked Ma3Route reports", "value": total_reports, "helper": "Sum of n_crash_reports"},
        {"label": "Mapped observations", "value": sum(-90 <= row["latitude"] <= 90 and -180 <= row["longitude"] <= 180 for row in rows), "helper": "Rows with valid coordinates"},
        {"label": "Fatality-term rows", "value": tag_counts["Fatality terms"], "helper": "Text flag · not confirmed deaths"},
        {"label": "Pedestrian-term rows", "value": tag_counts["Pedestrian terms"], "helper": "Text flag · categories can overlap"},
        {"label": "Matatu-term rows", "value": tag_counts["Matatu terms"], "helper": "Text flag · categories can overlap"},
        {"label": "Location bins", "value": total_cells, "helper": "Coordinates rounded to 0.01°"},
        {"label": "Ambulance placement", "value": "Not supplied", "helper": "No Nairobi station model outputs in these files"},
    ]
    no_outcomes = "No verified injury severity, hospital, ambulance station, or routing results are included in the supplied Nairobi CSVs."

    overview = {
        "metrics": metrics,
        "annualTrend": annual,
        "monthlyTrend": monthly_trend,
        "monthlyDistribution": [{"name": MONTHS[index - 1], "value": months[index]} for index in range(1, 13)],
        "weekdayDistribution": weekday_dist,
        "severityDistribution": tag_dist,
        "crashTypeDistribution": tag_dist,
        "hotspots": locations,
        "insights": insights,
    }
    analysis = {
        "annualTrend": annual,
        "monthlyTrend": monthly_trend,
        "weekdayDistribution": weekday_dist,
        "hourlyDistribution": hourly_dist,
        "roadTypeDistribution": tag_dist,
        "insights": insights + [no_outcomes],
    }
    hotspot_summary = [
        {"label": "0.01° location bins", "value": total_cells},
        {"label": "Bins with repeated observations", "value": repeated_cells},
        {"label": "Coded observations", "value": records},
    ]
    hotspots = {"summary": hotspot_summary, "locations": locations, "history": annual, "identifiedHotspots": []}
    severity = {"byCrashType": tag_dist, "byTime": hourly_dist, "models": [], "confusionMatrix": []}
    factors = [{"factor": label, "importance": tag_counts[label] / records, "direction": f"{tag_counts[label]:,} rows contain this text flag"} for label, _, _ in TAG_FIELDS]
    risk_factors = {"factors": factors, "associations": [{"name": label, "value": tag_counts[label] / records} for label, _, _ in TAG_FIELDS], "insights": ["Text flags are descriptive tags, not validated crash severity, causal factors, or risk rates.", no_outcomes]}
    return {"overview": overview, "analysis": analysis, "hotspots": hotspots, "severity": severity, "riskFactors": risk_factors}


def main() -> None:
    rows = read_rows()
    full = make_snapshot(rows)
    first_day = min(row["date"] for row in rows)
    last_day = max(row["date"] for row in rows)
    periods = {}
    for key, (start_year, end_year) in RANGE_YEARS.items():
        periods[key] = make_snapshot([row for row in rows if start_year <= row["date"].year <= end_year])
    payload = {
        "meta": {
            "source": "Ma3Route Kenya algorithm-coded and manually coded crash-report datasets",
            "geographicCoverage": "Kenya coordinate records; maps are centered on Nairobi and are not county-filtered",
            "mapCenter": {"latitude": -1.286, "longitude": 36.817},
            "startDate": first_day.isoformat(),
            "endDate": last_day.isoformat(),
            "observationRows": len(rows),
            "linkedReports": sum(row["reports"] for row in rows),
            "locationCells": len(full["hotspots"]["locations"]),
            "locationCellDegrees": 0.01,
            "limitations": "CSV narrative flags and report counts are not verified casualty totals, exposure-adjusted rates, or live dispatch data.",
        },
        **full,
        "predictions": {"models": [], "validation": [], "featureImportance": [], "modelArtifacts": [], "notes": ["No Nairobi predictive-model evaluation is included in the supplied files."]},
        "coverage": {
            "proposedFacilities": [], "recommendedFacilities": [], "demandZones": [],
            "sitingMethod": {"algorithm": "Not supplied", "solver": "Not supplied", "selectedScenario": "Not supplied", "routeMatching": "Not supplied", "limitations": "No Nairobi ambulance placement outputs are included in the supplied files.", "scenarios": []},
            "summary": {"candidateSiteCount": 0, "demandZoneCount": 0, "zoneCrashRecords": 0, "zoneSevereCrashRecords": 0, "annualWeightedDemand": 0},
        },
        "periods": periods,
    }
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"Wrote {len(rows):,} observation rows to {OUTPUT}")


if __name__ == "__main__":
    main()
