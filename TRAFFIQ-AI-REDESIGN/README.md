# TRAFFIQ-AI Redesign (Isolated Complete Stack)

This folder contains the redesigned **Midnight Blue + Electric Cyan + White** frontend along with an isolated copy of the FastAPI backend, SQLite database, and trained AI models.
The original `NEXUS_AI/` directory, database, and Git repository remain completely untouched.

## Run Locally

### 1. Start the Isolated Backend (port 8000)

```powershell
cd TRAFFIQ-AI-REDESIGN\backend
python -m uvicorn main:app --host 127.0.0.1 --port 8000
```

### 2. Start the Redesigned Frontend (port 5505 or 5500)

```powershell
python -m http.server 5505 --bind 127.0.0.1 --directory TRAFFIQ-AI-REDESIGN\frontend
```

Open `http://127.0.0.1:5505/` in your browser.
