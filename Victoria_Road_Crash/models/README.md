# Model artifacts

The supplied archive is retained at `Victoria_Road_Crash/models/all_trained_models.zip`. It contains:

- `obj1_ambulance_kmeans.joblib`
- `obj3_log_reg_pipeline.joblib`
- `obj3_hgb_pipeline.joblib`
- `obj5_routable_risk_graph.graphml`

The frontend does not load or execute these model artifacts. Run the offline evaluator to create the score report consumed by the admin dashboard:

```bash
python3.13 -m pip install -r Victoria_Road_Crash/models/requirements-evaluation.txt
python3.13 Victoria_Road_Crash/models/evaluate_model_performance.py
```

The evaluator loads the saved pipelines with their recorded scikit-learn 1.6.1 version, scores the two severity classifiers on the notebook's stratified random 80/20 split (`random_state=42`), measures artifact size and median CPU prediction time, and calculates a Haversine silhouette score for K-means clusters on the same held-out records. It writes `Roadlens app/frontend/src/api/model-evaluation.json` for the admin dashboard. Distinct artifact or split versions are retained as evaluation-history snapshots.

The admin charts compare accuracy, severe-class F1, log loss, saved artifact size, and prediction latency. These are classical scikit-learn models, not billion-parameter language models: the x-axis uses saved artifact size as a practical scale proxy, and that size is not peak runtime memory. The saved artifacts do not contain training-step or token checkpoints, so the time chart tracks evaluation snapshots rather than training progress. The report is offline evaluation, not live monitoring of predictions or dispatch outcomes. The routing graph is not scored as a predictive model.
