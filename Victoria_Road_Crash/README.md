# Victoria Road Crash

Victorian road-crash source data, analysis notebooks, model artifacts, and dashboard preparation code are grouped here. The root-level `Road_Safety_in_australia.ipynb` is the supplied capstone notebook; additional notebooks are in `notebooks/`.

- `data/raw/` — supplied Victorian crash source data.
- `data/processed/` — cleaned and geocoded crash files and ambulance optimization inputs.
- `notebooks/` — cleaning, analysis, and model notebooks.
- `models/` — supplied model archive and offline evaluation utility.
- `outputs/` — locally generated analysis exports, figures, models, and routing graph. This generated folder is excluded from Git; rerun the notebooks to recreate its contents.
- `src/preprocessing/` — scripts that regenerate dashboard and route-graph assets in `../Roadlens app/frontend/`.

Run preprocessing commands from the repository root; see the root README and `docs/methodology.md`.
