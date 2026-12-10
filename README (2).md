# NEXUS AI | Traffic Intelligence Platform

**An AI-powered platform for vehicle detection, road-speed monitoring, and traffic analytics.**

<p align="center">
  <a href="https://nexus-ai-frontend-enik.onrender.com"><strong>Launch Live Application</strong></a>
  &nbsp;·&nbsp;
  <a href="https://nexus-ai-traffic-intelligence.onrender.com/docs">API Documentation</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/srinivasesarla87/NEXUS-AI-Traffic-Intelligence">GitHub Repository</a>
</p>

---

## Project Overview

NEXUS AI brings traffic data and AI-based vehicle analysis together in one web dashboard. It analyzes uploaded road videos, retrieves road-speed information, identifies congestion levels, and presents insights through interactive maps and charts.

## Core Capabilities

| Feature | Description |
|---|---|
| Vehicle Detection | Detects and classifies vehicles in uploaded videos using YOLO. |
| Vehicle Tracking | Tracks detected vehicles and estimates unique vehicle counts. |
| Live Traffic Monitoring | Retrieves road speed and free-flow speed through the TomTom Traffic Flow API. |
| Congestion Analysis | Classifies traffic conditions using speed ratios. |
| Traffic Forecasting | Generates short-term speed projections from stored readings. |
| Interactive Dashboard | Presents maps, charts, traffic history, and density alerts. |
| Signal Timing Simulation | Demonstrates traffic-signal timing recommendations. |
| Nearby Camera Search | Looks up publicly listed webcam links using OpenStreetMap data. |

> **Project scope:** The current system analyzes uploaded videos. It does not process continuous live CCTV streams or control physical traffic signals.

## Technology Stack

| Area | Technologies |
|---|---|
| Frontend | HTML, CSS, JavaScript, Leaflet, Chart.js |
| Backend | Python, FastAPI, Uvicorn |
| Computer Vision | Ultralytics YOLO, PyTorch, OpenCV |
| Vehicle Tracking | ByteTrack-style tracking |
| Database | SQLite |
| External Data | TomTom Traffic Flow API, OpenStreetMap |
| Deployment | Render, GitHub, Git LFS |

## How It Works

```mermaid
flowchart TD
    A[Web Dashboard] -->|API requests| B[FastAPI Backend]
    B --> C[YOLO Vehicle Detection]
    C --> D[Vehicle Tracking and Counting]
    D --> E[Analysis Results]
    E --> F[(SQLite Database)]
    B --> G[TomTom Traffic API]
    B --> H[OpenStreetMap Camera Search]
    F --> I[Traffic History and Forecast]
    G --> A
    I --> A
```

## Repository Structure

```text
NEXUS-AI-Traffic-Intelligence/
├── backend/                 # FastAPI backend and analysis pipeline
├── frontend/                # Web dashboard
├── models/                  # Machine-learning model files (Git LFS)
├── training/                # Training and evaluation resources
├── results/                 # Analysis outputs
├── NEXUS_AI/                # Original application
├── TRAFFIQ-AI-REDESIGN/     # Redesigned application
├── render.yaml              # Render deployment configuration
└── .gitattributes           # Git LFS configuration
```

## Run the Project Locally

### Prerequisites

- Python 3.12
- Git and Git LFS
- TomTom API key

### 1. Clone the repository

```bash
git lfs install
git clone https://github.com/srinivasesarla87/NEXUS-AI-Traffic-Intelligence.git
cd NEXUS-AI-Traffic-Intelligence
git lfs pull
```

### 2. Install dependencies

```bash
python -m venv .venv
```

**Windows**
```powershell
.venv\Scripts\Activate.ps1
```

**macOS / Linux**
```bash
source .venv/bin/activate
```

```bash
pip install -r backend/requirements.txt
```

### 3. Configure the API key

Create `backend/.env` using `backend/.env.example` as a reference and add:

```env
TOMTOM_API_KEY=your_tomtom_api_key
```

Keep API keys private. Do not commit `.env` files.

### 4. Start the backend

```bash
cd backend
uvicorn main:app --host 127.0.0.1 --port 8000
```

### 5. Start the frontend

Open a second terminal from the repository root:

```bash
python -m http.server 5505 --bind 127.0.0.1 --directory frontend
```

Open **http://127.0.0.1:5505** in your browser.

## Live Deployment

| Service | URL |
|---|---|
| Live Application | https://nexus-ai-frontend-enik.onrender.com |
| Backend | https://nexus-ai-traffic-intelligence.onrender.com |
| API Documentation | https://nexus-ai-traffic-intelligence.onrender.com/docs |
| Health Check | https://nexus-ai-traffic-intelligence.onrender.com/health |

The application is hosted on Render. Configure `TOMTOM_API_KEY` in the backend service's environment settings. Free-tier services may take a short time to wake after inactivity.

## Models and Data

- **YOLO model:** Used for vehicle detection. Model files are stored with Git LFS.
- **METR-LA dataset and LSTM artifact:** Retained project resources; the LSTM model is not currently connected to live forecasting.
- Run `git lfs pull` after cloning to retrieve the large model and dataset files.

## Current Limitations

- Video analysis works on uploaded clips, not continuous live-camera streams.
- Short-term forecasting currently uses a linear trend from stored readings; LSTM inference is not connected.
- Vehicle counts are estimates and have not been validated against ground-truth traffic counts.
- Signal timing is a simulation only.
- Nearby camera results depend on publicly available OpenStreetMap/Overpass data.
- Authentication and automated test coverage are not currently implemented.

## Future Enhancements

- Live traffic-camera stream processing
- Integration of the LSTM forecasting model
- Improved vehicle-count validation
- Secure authentication and API protection
- Persistent production database
- Automated testing and continuous integration

## Credits

Built using [FastAPI](https://fastapi.tiangolo.com/), [Ultralytics](https://docs.ultralytics.com/), [OpenCV](https://opencv.org/), [Leaflet](https://leafletjs.com/), [Chart.js](https://www.chartjs.org/), [TomTom](https://developer.tomtom.com/), and [OpenStreetMap](https://www.openstreetmap.org/).

---

* NEXUS AI — Turning traffic data into actionable insights.*
