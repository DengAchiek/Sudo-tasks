# RoadLens application

This folder contains the dashboard and local API/authentication entry points.

- `frontend/` — React/Vite client and Cloudflare Worker deployment.
- `backend/` — FastAPI scaffold.
- `app.py` — Flask authentication and local static frontend service.
- `docs/` — API notes.

From the repository root, start the Flask service with `python "Roadlens app/app.py"`. Start Vite from `Roadlens app/frontend/` with `npm install` and `npm run dev`. See the repository root README for data paths and deployment commands.
