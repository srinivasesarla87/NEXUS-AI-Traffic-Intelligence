# TRAFFIQ-AI (NEXUS AI) – Traffic Intelligence Platform

AI-powered traffic monitoring, live Andhra Pradesh road conditions, YOLOv8 vehicle detection & ByteTrack counting, traffic density alerts, simulated signal timing, and public webcam discovery.

## Key Capabilities

- **Enterprise Dashboard (`frontend/`):** Midnight Blue + Electric Cyan + White responsive UI with KPI cards, interactive Chart.js analytics, dark/OSM Leaflet traffic map, and guided telemetry states.
- **Road Traffic Conditions (`/api/traffic`, `/api/traffic/history`):** Real-time TomTom speed, free-flow reference speed, speed ratio, congestion level, and SQLite history persistence separated clearly from offline video estimates.
- **Traffic Forecasting (`/api/traffic/forecast`):** Time-series short-horizon projections (+5 min, +10 min) computed from collected historical readings.
- **Vehicle Detection & ByteTrack Counting (`/api/vehicle-analysis/upload`):** YOLOv8 detection with class-agnostic NMS, cross-class overlap deduplication, two-stage motion-predicted ByteTrack tracking (`min_hits >= 2`), virtual counting line (`inbound` / `outbound`), and separate visible, active-track, confirmed-ID, and passed counts.
- **Traffic Density Alerts & Smart Signal Timing:** Threshold-driven congestion/density alerts and simulated green-light cycle calculations (simulation only — does not control physical traffic lights).
- **Nearby Traffic Cameras (`/api/cameras/nearby`):** Multi-mirror public OpenStreetMap Overpass lookup with exponential-backoff cooldowns, URL validation, and cached last-search attribution.
- **Training Pipeline (`training/`):** Roboflow `Vehicles-1` inspection, deduplication/leakage-prevention, class-balancing script (`prepare_roboflow_dataset.py`), model evaluation script (`evaluate_models.py`), and Google Colab GPU training notebook (`TRAFFIQ_AI_YOLOv8s_Colab_Training.ipynb`).

## Local Setup

### 1. Backend (`backend/`)

```bash
cd backend
cp .env.example .env   # Add your TOMTOM_API_KEY locally (never commit .env)
pip install -r requirements.txt
uvicorn main:app --host 127.0.0.1 --port 8000
```

### 2. Frontend (`frontend/`)

```bash
python -m http.server 5505 --bind 127.0.0.1 --directory frontend
```

Open `http://127.0.0.1:5505` in your browser.
