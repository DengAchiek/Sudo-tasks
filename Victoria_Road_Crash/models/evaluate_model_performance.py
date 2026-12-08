"""Evaluate the saved Victoria crash models using the notebook's stratified split.

Run from the repository root after installing Victoria_Road_Crash/models/requirements-evaluation.txt.
The saved classifier artifacts were produced with scikit-learn 1.6.1; keep that
version pinned so their preprocessing pipelines can be loaded reproducibly.
"""

from __future__ import annotations

import hashlib
import json
import os
import time
import warnings
import zipfile
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path

os.environ.setdefault("LOKY_MAX_CPU_COUNT", "4")

import joblib
import numpy as np
import pandas as pd
import sklearn
from sklearn.metrics import (
    accuracy_score,
    average_precision_score,
    balanced_accuracy_score,
    confusion_matrix,
    f1_score,
    log_loss,
    precision_score,
    recall_score,
    roc_auc_score,
    silhouette_score,
)
from sklearn.model_selection import train_test_split


VICTORIA_ROOT = Path(__file__).resolve().parents[1]
REPOSITORY_ROOT = VICTORIA_ROOT.parent
DATA_PATH = VICTORIA_ROOT / "data" / "processed" / "crashes_cleaned_master.csv"
ARCHIVE_PATH = VICTORIA_ROOT / "models" / "all_trained_models.zip"
OUTPUT_PATH = REPOSITORY_ROOT / "Roadlens app" / "frontend" / "src" / "api" / "model-evaluation.json"
HOLDOUT_FRACTION = 0.20
SILHOUETTE_SAMPLE_SIZE = 2_000
INFERENCE_BATCH_SIZE = 1_000
INFERENCE_RUNS = 5
HISTORY_LIMIT = 30
EARTH_RADIUS_KM = 6371.0088

CLASSIFIER_ARTIFACTS = {
    "Logistic regression": "obj3_log_reg_pipeline.joblib",
    "Histogram gradient boosting": "obj3_hgb_pipeline.joblib",
}
CLUSTER_ARTIFACT = "obj1_ambulance_kmeans.joblib"
EXPECTED_SKLEARN_VERSION = "1.6.1"


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def load_holdout() -> tuple[pd.DataFrame, pd.DataFrame, pd.Series, str, str]:
    data = pd.read_csv(DATA_PATH, low_memory=False)
    data["ACCIDENT_DATE"] = pd.to_datetime(data["ACCIDENT_DATE"], errors="coerce")
    data["IS_SEVERE"] = pd.to_numeric(data["IS_SEVERE"], errors="coerce")
    data = data.dropna(subset=["ACCIDENT_DATE", "IS_SEVERE"])
    data["IS_SEVERE"] = data["IS_SEVERE"].astype(int)
    if data.empty or not set(data["IS_SEVERE"].unique()).issubset({0, 1}):
        raise ValueError("Expected non-empty records with binary IS_SEVERE labels 0 and 1.")

    train, test = train_test_split(
        data,
        test_size=HOLDOUT_FRACTION,
        random_state=42,
        stratify=data["IS_SEVERE"],
    )
    if train.empty or test.empty or test["IS_SEVERE"].nunique() < 2:
        raise ValueError("The stratified holdout must contain both target classes.")
    source_start = data["ACCIDENT_DATE"].min().date().isoformat()
    source_end = data["ACCIDENT_DATE"].max().date().isoformat()
    return train, test, test["IS_SEVERE"], source_start, source_end


def median_inference_ms_per_1000(model, features: pd.DataFrame) -> float:
    batch = features.iloc[: min(INFERENCE_BATCH_SIZE, len(features))]
    warmup = batch.iloc[: min(100, len(batch))]
    model.predict(warmup)
    durations = []
    for _ in range(INFERENCE_RUNS):
        started = time.perf_counter()
        model.predict(batch)
        durations.append(time.perf_counter() - started)
    return float(np.median(durations) * 1000 * INFERENCE_BATCH_SIZE / len(batch))


def classification_metrics(model, test: pd.DataFrame, target: pd.Series, artifact: str, archive_file: zipfile.ZipFile) -> dict:
    feature_names = list(getattr(model, "feature_names_in_", []))
    if not feature_names:
        raise ValueError(f"{artifact} has no recorded input feature names.")
    missing = sorted(set(feature_names) - set(test.columns))
    if missing:
        raise ValueError(f"{artifact} requires missing columns: {', '.join(missing)}")

    features = test[feature_names]
    predicted = np.asarray(model.predict(features), dtype=int)
    probabilities = np.asarray(model.predict_proba(features))[:, 1]
    matrix = confusion_matrix(target, predicted, labels=[0, 1])
    true_negative, false_positive, false_negative, true_positive = matrix.ravel().tolist()

    artifact_bytes = archive_file.read(artifact)
    artifact_size_bytes = int(archive_file.getinfo(artifact).file_size)

    return {
        "name": next(name for name, filename in CLASSIFIER_ARTIFACTS.items() if filename == artifact),
        "artifact": artifact,
        "artifactSha256": hashlib.sha256(artifact_bytes).hexdigest(),
        "artifactSizeBytes": artifact_size_bytes,
        "artifactSizeKB": artifact_size_bytes / 1024,
        "inferenceMsPer1000": median_inference_ms_per_1000(model, features),
        "accuracy": float(accuracy_score(target, predicted)),
        "logLoss": float(log_loss(target, probabilities, labels=[0, 1])),
        "balancedAccuracy": float(balanced_accuracy_score(target, predicted)),
        "severePrecision": float(precision_score(target, predicted, pos_label=1, zero_division=0)),
        "severeRecall": float(recall_score(target, predicted, pos_label=1, zero_division=0)),
        "severeF1": float(f1_score(target, predicted, pos_label=1, zero_division=0)),
        "macroF1": float(f1_score(target, predicted, average="macro", zero_division=0)),
        "rocAuc": float(roc_auc_score(target, probabilities)),
        "averagePrecision": float(average_precision_score(target, probabilities)),
        "confusionMatrix": {
            "trueNegative": int(true_negative),
            "falsePositive": int(false_positive),
            "falseNegative": int(false_negative),
            "truePositive": int(true_positive),
        },
        "features": feature_names,
    }


def haversine_km(points: np.ndarray, centers: np.ndarray) -> np.ndarray:
    point_lat = np.radians(points[:, 0])
    point_lon = np.radians(points[:, 1])
    center_lat = np.radians(centers[:, 0])
    center_lon = np.radians(centers[:, 1])
    delta_lat = center_lat - point_lat
    delta_lon = center_lon - point_lon
    a = np.sin(delta_lat / 2) ** 2 + np.cos(point_lat) * np.cos(center_lat) * np.sin(delta_lon / 2) ** 2
    return EARTH_RADIUS_KM * 2 * np.arctan2(np.sqrt(a), np.sqrt(1 - a))


def cluster_metrics(archive_file: zipfile.ZipFile, test: pd.DataFrame) -> dict:
    artifact_bytes = archive_file.read(CLUSTER_ARTIFACT)
    model = joblib.load(BytesIO(artifact_bytes))
    feature_names = list(getattr(model, "feature_names_in_", []))
    if feature_names != ["LATITUDE", "LONGITUDE"]:
        raise ValueError(f"Unexpected K-means inputs: {feature_names}")

    points = test[feature_names].apply(pd.to_numeric, errors="coerce").dropna().to_numpy(dtype=float)
    in_victoria = (
        (points[:, 0] >= -39.3)
        & (points[:, 0] <= -33.8)
        & (points[:, 1] >= 140.8)
        & (points[:, 1] <= 150.2)
    )
    points = points[in_victoria]
    if len(points) < 3:
        raise ValueError("Not enough valid Victorian crash coordinates for clustering evaluation.")

    predicted_clusters = np.asarray(model.predict(pd.DataFrame(points, columns=feature_names)), dtype=int)
    cluster_counts = np.bincount(predicted_clusters, minlength=int(model.n_clusters))
    non_empty = cluster_counts[cluster_counts > 0]
    sample_size = min(SILHOUETTE_SAMPLE_SIZE, len(points))
    silhouette = silhouette_score(
        np.radians(points),
        predicted_clusters,
        metric="haversine",
        sample_size=sample_size,
        random_state=42,
    )
    assigned_centers = np.asarray(model.cluster_centers_)[predicted_clusters]
    center_distances = haversine_km(points, assigned_centers)

    return {
        "name": "K-means crash-location clusters",
        "artifact": CLUSTER_ARTIFACT,
        "artifactSha256": hashlib.sha256(artifact_bytes).hexdigest(),
        "clusterCount": int(model.n_clusters),
        "holdoutPoints": int(len(points)),
        "silhouetteHaversine": float(silhouette),
        "meanDistanceToCenterKm": float(np.mean(center_distances)),
        "medianDistanceToCenterKm": float(np.median(center_distances)),
        "sampledPoints": int(sample_size),
        "clusterCounts": [int(count) for count in cluster_counts],
        "nonEmptyClusters": int(len(non_empty)),
    }


def snapshot_for_history(report: dict) -> dict:
    return {
        "generatedAt": report["generatedAt"],
        "splitMethod": report["split"]["method"],
        "sourceStart": report["split"]["sourceStart"],
        "sourceEnd": report["split"]["sourceEnd"],
        "models": [
            {
                "name": model["name"],
                "artifact": model["artifact"],
                "artifactSha256": model["artifactSha256"],
                "artifactSizeKB": model["artifactSizeKB"],
                "inferenceMsPer1000": model["inferenceMsPer1000"],
                "accuracy": model["accuracy"],
                "logLoss": model["logLoss"],
                "severeF1": model["severeF1"],
                "severeRecall": model["severeRecall"],
            }
            for model in report["classifiers"]
        ],
    }


def snapshot_signature(snapshot: dict) -> tuple:
    artifact_hashes = tuple(sorted(model["artifactSha256"] for model in snapshot["models"]))
    return snapshot["splitMethod"], snapshot["sourceStart"], snapshot["sourceEnd"], artifact_hashes


def main() -> None:
    if sklearn.__version__ != EXPECTED_SKLEARN_VERSION:
        raise RuntimeError(
            f"This artifact archive requires scikit-learn {EXPECTED_SKLEARN_VERSION}; "
            f"found {sklearn.__version__}. Install Victoria_Road_Crash/models/requirements-evaluation.txt."
        )

    warnings.filterwarnings("ignore", message="Could not find the number of physical cores")
    train, test, target, source_start, source_end = load_holdout()
    target_counts = target.value_counts().to_dict()

    with zipfile.ZipFile(ARCHIVE_PATH) as archive_file:
        classifiers = []
        for name, artifact in CLASSIFIER_ARTIFACTS.items():
            artifact_bytes = archive_file.read(artifact)
            model = joblib.load(BytesIO(artifact_bytes))
            result = classification_metrics(model, test, target, artifact, archive_file)
            result["name"] = name
            classifiers.append(result)
        clustering = cluster_metrics(archive_file, test)

    majority_baseline = {
        "name": "Always predict non-severe",
        "accuracy": float((target == 0).mean()),
        "balancedAccuracy": 0.5,
        "severePrecision": 0.0,
        "severeRecall": 0.0,
        "severeF1": 0.0,
    }
    report = {
        "generatedAt": utc_now(),
        "dataset": "Victoria_Road_Crash/data/processed/crashes_cleaned_master.csv",
        "target": {"column": "IS_SEVERE", "positiveLabel": 1, "positiveName": "Severe (fatal or serious)"},
        "split": {
            "method": "Stratified random 80/20 split · random_state=42",
            "trainRows": int(len(train)),
            "testRows": int(len(test)),
            "sourceStart": source_start,
            "sourceEnd": source_end,
            "testNonSevereRows": int(target_counts.get(0, 0)),
            "testSevereRows": int(target_counts.get(1, 0)),
        },
        "versions": {"scikitLearn": sklearn.__version__, "numpy": np.__version__, "pandas": pd.__version__},
        "classifiers": classifiers,
        "majorityBaseline": majority_baseline,
        "clustering": clustering,
        "sizeComparison": {
            "xAxis": "Uncompressed saved artifact size (KB)",
            "latency": "Median CPU prediction time per 1,000 holdout rows; five timed runs after warm-up.",
            "sizeNote": "These scikit-learn artifacts are not billion-parameter language models. Artifact size is used instead of parameter count; it is a storage-size proxy, not runtime RAM.",
        },
        "interpretation": [
            "Classifier precision, recall, and F1 are reported for the severe class; default artifact decision thresholds are used.",
            "The majority baseline shows why accuracy alone is insufficient: it predicts no severe crashes.",
            "K-means silhouette uses a deterministic 2,000-point sample and Haversine distance; it measures spatial cluster separation, not severity prediction.",
            "These are retrospective Victorian crash-record results, not live response or dispatch performance.",
        ],
    }
    current_snapshot = snapshot_for_history(report)
    previous_history = []
    if OUTPUT_PATH.exists():
        try:
            previous_report = json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
            if previous_report.get("split", {}).get("method") == report["split"]["method"]:
                previous_history = previous_report.get("history", [])
                if not previous_history and previous_report.get("classifiers"):
                    previous_history = [snapshot_for_history(previous_report)]
        except (OSError, json.JSONDecodeError, KeyError, TypeError):
            previous_history = []
    known_signatures = {snapshot_signature(snapshot) for snapshot in previous_history}
    if snapshot_signature(current_snapshot) not in known_signatures:
        previous_history.append(current_snapshot)
    report["history"] = previous_history[-HISTORY_LIMIT:]
    OUTPUT_PATH.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"output": str(OUTPUT_PATH), "split": report["split"], "classifiers": classifiers, "majorityBaseline": majority_baseline, "clustering": clustering}, indent=2))


if __name__ == "__main__":
    main()
