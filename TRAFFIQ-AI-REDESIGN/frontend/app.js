/* TRAFFIQ-AI — Enterprise Dashboard Frontend */
(() => {
  "use strict";

  const STORAGE_KEY = "traffiqAiDashboardState_v2";
  const AUTH_KEY = "traffiqAiAuthSession_v1";
  const API_OVERRIDE_KEY = "traffiqAiApiOverride";

  const AP_BOUNDS = [[12.55, 76.75], [19.15, 84.85]];
  const AP_CENTER = [16.5, 80.6];
  const REQUEST_TIMEOUT_MS = 20000;

  const ENDPOINTS = {
    health: "/health",
    openapi: "/openapi.json",
    traffic: "/api/traffic",
    history: "/api/traffic/history",
    forecast: "/api/traffic/forecast",
    latestVideo: "/api/vehicle-analysis/latest",
    videoUpload: "/api/vehicle-analysis/upload",
    camerasNearby: "/api/cameras/nearby"
  };

  const VALID_VIEWS = [
    "overview",
    "live-traffic",
    "traffic-analytics",
    "traffic-forecast",
    "vehicle-detection",
    "road-insights",
    "signal-optimizer",
    "traffic-alerts",
    "monitoring-locations",
    "settings",
    "profile"
  ];

  const CLASS_COLORS = {
    car: "#168BFF",
    motorcycle: "#00D9FF",
    bus: "#42E8FF",
    truck: "#19D6A3",
    bicycle: "#FFB547"
  };

  const $ = (id) => document.getElementById(id);

  const PRODUCTION_API_BASE = "https://nexus-ai-traffic-intelligence.onrender.com";

  function isLocalHostname() {
    const host = window.location.hostname;
    return host === "127.0.0.1" || host === "localhost" || window.location.protocol === "file:";
  }

  function resolveApiBase() {
    const isLocal = isLocalHostname();
    const rawOverride = (localStorage.getItem(API_OVERRIDE_KEY) || "").trim().replace(/\/+$/, "");
    if (rawOverride) {
      const staleDeprecated = /traffiq-ai-backend\.onrender\.com/i.test(rawOverride);
      const unsafeMixedContent =
        window.location.protocol === "https:" && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(rawOverride);
      if (staleDeprecated || unsafeMixedContent) {
        try {
          localStorage.removeItem(API_OVERRIDE_KEY);
        } catch {
          // Ignore storage removal errors.
        }
      } else {
        return rawOverride;
      }
    }
    const configured = typeof window.NEXUS_API_BASE === "string" ? window.NEXUS_API_BASE.trim() : "";
    if (configured) return configured.replace(/\/+$/, "");
    if (isLocal) {
      return "http://127.0.0.1:8000";
    }
    return PRODUCTION_API_BASE;
  }

  let API_BASE = resolveApiBase();
  const apiUrl = (path) => `${API_BASE}${path}`;

  function loadJsonStorage(key, fallback = {}) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  const saved = loadJsonStorage(STORAGE_KEY, {});
  const savedAuth = loadJsonStorage(AUTH_KEY, {
    signedIn: true,
    name: "Lavanya Bonagiri",
    email: "operator@traffiq-ai.local"
  });

  const state = {
    activeView: VALID_VIEWS.includes(saved.activeView) ? saved.activeView : "overview",
    location: isValidLocation(saved.location) ? saved.location : null,
    traffic: saved.traffic || null,
    history: Array.isArray(saved.history) ? saved.history : [],
    forecast: saved.forecast || null,
    video: saved.video || null,
    videoCreatedAt: saved.videoCreatedAt || null,
    videoAnalysisId: saved.videoAnalysisId ?? null,
    cameras: Array.isArray(saved.cameras) ? saved.cameras : [],
    lastCameraSearch: saved.lastCameraSearch && typeof saved.lastCameraSearch === "object" ? saved.lastCameraSearch : null,
    activityMode: "timeline",
    tileMode: saved.tileMode === "osm" ? "osm" : "dark",
    videoFile: null,
    videoPreviewUrl: null,
    showingOriginalPreview: false,
    auth: savedAuth,
    isRegisterMode: false,
    backend: {
      healthy: false,
      tomtomConfigured: false,
      uploadRoute: null
    }
  };

  function persistState() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          activeView: state.activeView,
          location: state.location,
          traffic: state.traffic,
          history: state.history,
          forecast: state.forecast,
          video: state.video,
          videoCreatedAt: state.videoCreatedAt,
          videoAnalysisId: state.videoAnalysisId,
          cameras: state.cameras,
          lastCameraSearch: state.lastCameraSearch,
          tileMode: state.tileMode
        })
      );
    } catch {
      // Ignore storage quota restrictions.
    }
  }

  function persistAuth() {
    try {
      localStorage.setItem(AUTH_KEY, JSON.stringify(state.auth));
    } catch {
      // Ignore storage quota restrictions.
    }
  }

  function setText(id, val) {
    const el = $(id);
    if (el) el.textContent = val ?? "—";
  }

  function fmt(value, digits = 1) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toFixed(digits) : "—";
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[ch]));
  }

  function insideAP(lat, lon) {
    return (
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      lat >= AP_BOUNDS[0][0] &&
      lat <= AP_BOUNDS[1][0] &&
      lon >= AP_BOUNDS[0][1] &&
      lon <= AP_BOUNDS[1][1]
    );
  }

  function isValidLocation(loc) {
    return Boolean(loc && typeof loc === "object" && insideAP(Number(loc.lat), Number(loc.lon)));
  }

  function formatTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function showBanner(id, message, tone = "info") {
    const el = $(id);
    if (!el) return;
    if (!message) {
      el.textContent = "";
      el.className = "banner hidden";
      return;
    }
    el.textContent = message;
    el.className = tone === "info" ? "banner" : `banner ${tone}`;
  }

  async function fetchJson(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...options, signal: controller.signal });
      const text = await res.text();
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { detail: text || `HTTP ${res.status}` };
      }
      if (!res.ok) {
        throw new Error(data.detail || data.message || `HTTP ${res.status}`);
      }
      return data;
    } catch (err) {
      if (err.name === "AbortError") {
        throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /* ---------- Navigation & Shell ---------- */

  function switchView(viewName) {
    const target = VALID_VIEWS.includes(viewName) ? viewName : "overview";
    state.activeView = target;
    persistState();

    document.querySelectorAll(".nav-item[data-view]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === target);
    });
    document.querySelectorAll(".view-page").forEach((page) => {
      page.classList.toggle("active", page.id === `view-${target}`);
    });

    $("appShell")?.classList.remove("mobile-nav-open");

    if (target === "live-traffic" && map) {
      setTimeout(() => map.invalidateSize(), 120);
    }
    if (target === "overview") {
      renderOverview();
      if (overviewMap) {
        setTimeout(() => {
          overviewMap.invalidateSize();
          if (state.location) {
            overviewMap.setView([state.location.lat, state.location.lon], 13, { animate: false });
          }
        }, 120);
      }
    }
  }

  /* ---------- Charts Registry ---------- */
  const charts = {
    kpiVehicles: null,
    kpiSpeed: null,
    kpiLocations: null,
    donut: null,
    activity: null,
    efficiency: null,
    speed: null,
    history: null,
    forecast: null,
    vehicleTimeline: null,
    vehicleClass: null
  };

  function makeSparkline(key, canvasId, values, borderColor, fillTop, fillBottom) {
    const canvas = $(canvasId);
    if (!canvas || !window.Chart) return;
    const pts = values.length ? values : [0, 0, 0, 0];
    const labels = pts.map((_, idx) => String(idx + 1));

    const ctx = canvas.getContext("2d");
    const gradient = ctx.createLinearGradient(0, 0, 0, 54);
    gradient.addColorStop(0, fillTop);
    gradient.addColorStop(1, fillBottom);

    if (charts[key]) {
      charts[key].data.labels = labels;
      charts[key].data.datasets[0].data = pts;
      charts[key].data.datasets[0].borderColor = borderColor;
      charts[key].data.datasets[0].backgroundColor = gradient;
      charts[key].update("none");
      return;
    }

    charts[key] = new Chart(canvas, {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            data: pts,
            borderColor,
            backgroundColor: gradient,
            borderWidth: 2,
            fill: true,
            tension: 0.4,
            pointRadius: values.length && values.length <= 12 ? 2 : 0,
            pointBackgroundColor: borderColor
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: {
          x: { display: false },
          y: { display: false, beginAtZero: true }
        }
      }
    });
  }

  function renderCongestionMatrix(congestion, ratio) {
    const container = $("kpiCongestionMatrix");
    if (!container) return;
    const totalDots = 48; // 4 x 12 grid
    let activeDots = 0;
    let toneClass = "active-cyan";

    if (congestion) {
      const normalized = String(congestion).toLowerCase();
      if (normalized === "high") {
        activeDots = 42;
        toneClass = "active-danger";
      } else if (normalized === "moderate") {
        activeDots = 28;
        toneClass = "active-warn";
      } else {
        activeDots = Number.isFinite(ratio) ? Math.max(12, Math.round((1 - ratio + 0.35) * 32)) : 16;
        toneClass = "active-cyan";
      }
    }

    container.replaceChildren();
    for (let i = 0; i < totalDots; i++) {
      const dot = document.createElement("span");
      const isLit = i < activeDots;
      const cls = isLit ? (i % 3 === 0 && toneClass === "active-cyan" ? "active-violet" : toneClass) : "";
      dot.className = `dot-cell ${cls}`.trim();
      container.appendChild(dot);
    }
  }

  function baseAxisOptions(yTitle) {
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { labels: { color: "#9BAEC4", font: { size: 11 } } },
        tooltip: {
          backgroundColor: "#0B1730",
          borderColor: "rgba(0, 212, 255, 0.35)",
          borderWidth: 1,
          titleColor: "#F4F7FF",
          bodyColor: "#9BAEC4"
        }
      },
      scales: {
        x: {
          ticks: { color: "#9BAEC4", font: { size: 11 }, maxRotation: 0, autoSkip: true },
          grid: { color: "rgba(155, 174, 196, 0.08)" }
        },
        y: {
          beginAtZero: true,
          title: { display: Boolean(yTitle), text: yTitle, color: "#9BAEC4", font: { size: 11 } },
          ticks: { color: "#9BAEC4", font: { size: 11 } },
          grid: { color: "rgba(155, 174, 196, 0.08)" }
        }
      }
    };
  }

  /* ---------- Overview Dashboard Rendering ---------- */

  function buildDerivedAlerts() {
    const alerts = [];
    const t = state.traffic;
    const v = state.video;
    const f = state.forecast;

    if (t && t.congestion) {
      const lvl = String(t.congestion);
      if (lvl === "High" || lvl === "Moderate") {
        alerts.push({
          title: `${lvl} congestion at ${state.location?.name || "selected road"}`,
          detail: `${fmt(t.current_speed, 0)} km/h vs ${fmt(t.free_flow_speed, 0)} km/h free-flow`,
          tone: lvl === "High" ? "danger" : "warn",
          time: formatTime(t.fetched_at)
        });
      }
    }

    if (f?.status === "success" && Array.isArray(f.forecast)) {
      const highForecast = f.forecast.find((item) => item.predicted_congestion === "High");
      if (highForecast) {
        alerts.push({
          title: `Forecast alert (+${highForecast.minutes_ahead} min)`,
          detail: `Projected ${fmt(highForecast.predicted_speed, 1)} km/h (High congestion)`,
          tone: "warn",
          time: "Forecast"
        });
      }
    }

    if (v && Array.isArray(v.roads)) {
      v.roads.forEach((road) => {
        if (String(road.density).toUpperCase() === "HIGH" || String(road.density).toUpperCase() === "MODERATE") {
          alerts.push({
            title: `${road.density} YOLO density: ${road.road}`,
            detail: `Avg ${road.average_count} vehicles/frame • Peak ${road.max_count}`,
            tone: String(road.density).toUpperCase() === "HIGH" ? "danger" : "warn",
            time: formatTime(state.videoCreatedAt)
          });
        }
      });
    }

    return alerts;
  }

  function renderOverview() {
    const t = state.traffic;
    const v = state.video;
    const loc = state.location;

    // Topbar location chip
    setText("topLocationLabel", loc ? loc.name : "Select AP Location");

    // KPI 1: Total Vehicles Detected
    const uniqueVehicles = v?.unique_vehicles;
    const totalDetections = v?.total_detections;
    const displayVehicles = uniqueVehicles ?? totalDetections;
    setText("kpiVehiclesValue", displayVehicles != null ? fmt(displayVehicles, 0) : "—");
    setText(
      "kpiVehiclesTrend",
      v
        ? `${fmt(totalDetections ?? 0, 0)} detections across ${v.frames_processed ?? 0} frames (${v.video_name || "clip"})`
        : "No YOLO analysis loaded yet"
    );
    const tlValues = Array.isArray(v?.frame_timeline) ? v.frame_timeline.map((p) => Number(p.count) || 0) : [];
    makeSparkline("kpiVehicles", "kpiVehiclesSpark", tlValues, "#00D4FF", "rgba(0, 212, 255, 0.35)", "rgba(37, 99, 235, 0.0)");

    // KPI 2: Traffic Congestion Level
    const ratio =
      t?.speed_ratio != null
        ? Number(t.speed_ratio)
        : Number(t?.free_flow_speed) > 0
          ? Number(t.current_speed) / Number(t.free_flow_speed)
          : NaN;
    const congestion = t?.congestion || null;
    setText("kpiCongestionValue", congestion || "—");
    setText(
      "kpiCongestionTrend",
      Number.isFinite(ratio) ? `${fmt(ratio * 100, 0)}% of free-flow speed` : "Query a point on Live Traffic"
    );
    const cTag = $("kpiCongestionTag");
    if (cTag) {
      cTag.textContent = congestion || "TomTom";
      cTag.className = `pill-tag ${congestion === "High" ? "danger" : congestion === "Moderate" ? "warn" : congestion ? "live" : ""}`.trim();
    }
    renderCongestionMatrix(congestion, ratio);

    // KPI 3: Average Vehicle Speed
    const speedValEl = $("kpiSpeedValue");
    if (speedValEl) {
      speedValEl.innerHTML =
        t?.current_speed != null ? `${fmt(t.current_speed, 0)} <small>km/h</small>` : "— <small>km/h</small>";
    }
    setText(
      "kpiSpeedTrend",
      t?.free_flow_speed != null ? `Free-flow baseline: ${fmt(t.free_flow_speed, 0)} km/h` : "Free-flow baseline: —"
    );
    const histSpeeds = state.history.slice(-14).map((r) => Number(r.current_speed)).filter(Number.isFinite);
    const speedSparkVals = histSpeeds.length ? histSpeeds : t?.current_speed != null ? [Number(t.current_speed)] : [];
    makeSparkline("kpiSpeed", "kpiSpeedSpark", speedSparkVals, "#20D6A0", "rgba(32, 214, 160, 0.32)", "rgba(32, 214, 160, 0.0)");

    // KPI 4: Active Monitoring Locations
    const activeLocCount = (loc ? 1 : 0) + state.cameras.length;
    setText("kpiLocationsValue", String(activeLocCount));
    setText(
      "kpiLocationsTrend",
      loc
        ? `${loc.name.split(",")[0]} • ${state.cameras.length} nearby webcam(s) • ${state.history.length} reading(s)`
        : "Select a coordinate on Live Traffic"
    );
    const locTrendPts = state.history.slice(-10).map((_, idx) => idx + 1);
    makeSparkline("kpiLocations", "kpiLocationsSpark", locTrendPts, "#7657FF", "rgba(118, 87, 255, 0.28)", "rgba(118, 87, 255, 0.0)");

    // Vehicle Distribution Donut + Legend
    renderOverviewDonut(v);

    // Pipeline 4-Step Strip + Activity Chart
    setText("pipeStepLoc", loc ? loc.name.split(",")[0] : "None");
    setText("pipeBadgeLoc", loc ? `${Number(loc.lat).toFixed(2)}, ${Number(loc.lon).toFixed(2)}` : "AP Bounds");
    setText("pipeStepSpeed", t?.current_speed != null ? `${fmt(t.current_speed, 0)} km/h` : "—");
    setText("pipeBadgeSpeed", congestion || "TomTom");
    setText("pipeStepFrames", v?.frames_processed != null ? `${v.frames_processed}` : "—");
    setText("pipeBadgeFrames", v?.confidence_threshold != null ? `conf ≥ ${v.confidence_threshold}` : "YOLO");
    setText("pipeStepHistory", String(state.history.length));
    renderOverviewActivityChart();

    // Road Insights Bars
    renderOverviewRoadBars();

    // Flow Efficiency Gauge
    renderEfficiencyGauge(ratio, congestion);

    // Recent Activity & Alerts
    const alerts = buildDerivedAlerts();
    renderAlertsAndActivity(alerts);
  }

  function renderOverviewDonut(v) {
    const countsObj = v?.unique_class_counts || v?.class_counts || null;
    const entries = countsObj
      ? Object.entries(countsObj)
          .map(([k, val]) => [k.toLowerCase(), Number(val) || 0])
          .filter(([, val]) => val > 0)
          .sort((a, b) => b[1] - a[1])
      : [];

    const total = entries.reduce((acc, [, val]) => acc + val, 0);
    setText("donutTotalLabel", total > 0 ? String(total) : "—");
    setText(
      "overviewVehicleSubtitle",
      v ? `Clip: ${v.video_name || "processed"} • ${v.frames_processed ?? 0} sampled frames` : "Breakdown from latest YOLO video analysis"
    );

    const legendEl = $("vehicleLegendList");
    if (legendEl) {
      legendEl.replaceChildren();
      if (!entries.length) {
        legendEl.innerHTML = `<div class="legend-row"><span class="legend-swatch" style="background: var(--electric-blue);"></span><div class="legend-info"><b>Awaiting analysis</b><small>Upload a video or load saved YOLO results</small></div><span class="legend-pct">—</span></div>`;
      } else {
        entries.forEach(([clsName, count]) => {
          const pct = total > 0 ? ((count / total) * 100).toFixed(1) : "0.0";
          const color = CLASS_COLORS[clsName] || "#00D4FF";
          const label = clsName.charAt(0).toUpperCase() + clsName.slice(1);
          const row = document.createElement("div");
          row.className = "legend-row";
          row.innerHTML = `<span class="legend-swatch" style="background:${color}; box-shadow: 0 0 8px ${color};"></span>
            <div class="legend-info"><b>${escapeHtml(label)}</b><small>${count} vehicle${count === 1 ? "" : "s"}</small></div>
            <span class="legend-pct">${pct}%</span>`;
          legendEl.appendChild(row);
        });
      }
    }

    const canvas = $("overviewDonutChart");
    if (!canvas || !window.Chart) return;
    const labels = entries.length ? entries.map(([k]) => k.charAt(0).toUpperCase() + k.slice(1)) : ["No Data"];
    const values = entries.length ? entries.map(([, val]) => val) : [1];
    const colors = entries.length ? entries.map(([k]) => CLASS_COLORS[k] || "#00D4FF") : ["rgba(155, 174, 196, 0.14)"];

    if (charts.donut) {
      charts.donut.data.labels = labels;
      charts.donut.data.datasets[0].data = values;
      charts.donut.data.datasets[0].backgroundColor = colors;
      charts.donut.update("none");
      return;
    }

    charts.donut = new Chart(canvas, {
      type: "doughnut",
      data: {
        labels,
        datasets: [{ data: values, backgroundColor: colors, borderWidth: 0, hoverOffset: 6 }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "72%",
        animation: false,
        plugins: { legend: { display: false }, tooltip: { enabled: entries.length > 0 } }
      }
    });
  }

  function renderOverviewActivityChart() {
    const emptyEl = $("overviewActivityEmpty");
    const canvas = $("overviewActivityChart");
    if (!canvas || !window.Chart) return;

    const useTimeline = state.activityMode === "timeline";
    let labels = [];
    let data = [];
    let label = "";
    let color = "#00D4FF";

    if (useTimeline && Array.isArray(state.video?.frame_timeline) && state.video.frame_timeline.length) {
      labels = state.video.frame_timeline.map((pt) => `${Number(pt.time_seconds ?? 0).toFixed(1)}s`);
      data = state.video.frame_timeline.map((pt) => Number(pt.count) || 0);
      label = "Vehicles in Frame";
      color = "#00D4FF";
    } else if (!useTimeline && state.history.length) {
      const recent = state.history.slice(-20);
      labels = recent.map((r) => formatTime(r.recorded_at));
      data = recent.map((r) => Number(r.current_speed) || 0);
      label = "Speed (km/h)";
      color = "#168BFF";
    }

    if (!data.length) {
      emptyEl?.classList.remove("hidden");
      return;
    }
    emptyEl?.classList.add("hidden");

    const ctx = canvas.getContext("2d");
    const grad = ctx.createLinearGradient(0, 0, 0, 220);
    grad.addColorStop(0, useTimeline ? "rgba(0, 217, 255, 0.34)" : "rgba(22, 139, 255, 0.34)");
    grad.addColorStop(1, "rgba(6, 19, 38, 0)");

    if (charts.activity) {
      charts.activity.data.labels = labels;
      charts.activity.data.datasets[0].label = label;
      charts.activity.data.datasets[0].data = data;
      charts.activity.data.datasets[0].borderColor = color;
      charts.activity.data.datasets[0].backgroundColor = grad;
      charts.activity.update("none");
      return;
    }

    charts.activity = new Chart(canvas, {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label,
            data,
            borderColor: color,
            backgroundColor: grad,
            borderWidth: 2.2,
            fill: true,
            tension: 0.32,
            pointRadius: 3,
            pointBackgroundColor: color
          }
        ]
      },
      options: baseAxisOptions(useTimeline ? "Vehicles" : "km/h")
    });
  }

  function renderOverviewRoadBars() {
    const container = $("overviewRoadBars");
    if (!container) return;
    const roads = Array.isArray(state.video?.roads) ? state.video.roads : [];
    const items = [];

    if (state.traffic && state.location) {
      const ratioPct = state.traffic.speed_ratio != null ? Math.round(Number(state.traffic.speed_ratio) * 100) : 0;
      items.push({
        name: `${state.location.name.split(",")[0]} (Live Speed)`,
        metric: `${fmt(state.traffic.current_speed, 0)} / ${fmt(state.traffic.free_flow_speed, 0)} km/h`,
        pct: Math.max(8, Math.min(100, ratioPct))
      });
    }

    roads.forEach((road) => {
      const maxVal = Math.max(1, Number(road.max_count) || 10);
      const pct = Math.max(10, Math.min(100, Math.round((Number(road.average_count) / maxVal) * 100)));
      items.push({
        name: road.road,
        metric: `Avg ${road.average_count} / Peak ${road.max_count} (${road.density})`,
        pct
      });
    });

    if (!items.length) {
      container.innerHTML = `<div class="banner">Run or load a YOLO analysis or check TomTom traffic to populate road bars.</div>`;
      return;
    }

    container.replaceChildren();
    items.forEach((item) => {
      const row = document.createElement("div");
      row.className = "bar-row";
      row.innerHTML = `<div class="bar-meta"><span>${escapeHtml(item.name)}</span><b>${escapeHtml(item.metric)}</b></div>
        <div class="bar-track"><div class="bar-fill" style="width:${item.pct}%;"></div></div>`;
      container.appendChild(row);
    });
  }

  function renderEfficiencyGauge(ratio, congestion) {
    const pct = Number.isFinite(ratio) ? Math.max(0, Math.min(100, Math.round(ratio * 100))) : null;
    setText("efficiencyValue", pct != null ? `${pct}%` : "—");
    setText("efficiencyTag", congestion || "—");
    setText(
      "efficiencyCaption",
      pct != null
        ? `Live road speed is at ${pct}% of expected free-flow velocity.`
        : "Select a location to measure live speed efficiency."
    );

    const canvas = $("overviewEfficiencyChart");
    if (!canvas || !window.Chart) return;
    const filled = pct != null ? pct : 0;
    const remaining = 100 - filled;
    const fillColor = filled >= 75 ? "#20D6A0" : filled >= 40 ? "#FFB547" : filled > 0 ? "#FF5268" : "#2563EB";

    if (charts.efficiency) {
      charts.efficiency.data.datasets[0].data = [filled, remaining];
      charts.efficiency.data.datasets[0].backgroundColor = [fillColor, "rgba(23, 41, 71, 0.8)"];
      charts.efficiency.update("none");
      return;
    }

    charts.efficiency = new Chart(canvas, {
      type: "doughnut",
      data: {
        labels: ["Flow Ratio", "Slowdown"],
        datasets: [{ data: [filled, remaining], backgroundColor: [fillColor, "rgba(23, 41, 71, 0.8)"], borderWidth: 0 }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "76%",
        animation: false,
        plugins: { legend: { display: false }, tooltip: { enabled: false } }
      }
    });
  }

  function renderAlertsAndActivity(alerts) {
    const tbody = $("overviewActivityTable");
    const alertsList = $("alertsListContainer");
    const popList = $("notifPopoverList");
    const badge = $("notifBadgeCount");
    const sideBadge = $("sidebarAlertBadge");

    if (badge) {
      badge.textContent = String(alerts.length);
      badge.classList.toggle("hidden", alerts.length === 0);
    }
    if (sideBadge) {
      sideBadge.textContent = String(alerts.length);
      sideBadge.classList.toggle("hidden", alerts.length === 0);
    }

    // Update Traffic Density Alerts KPI summary strip
    const firstRoad = Array.isArray(state.video?.roads) && state.video.roads.length ? state.video.roads[0] : null;
    const densityText = firstRoad?.density ? String(firstRoad.density).toUpperCase() : null;
    const avgVehicles = firstRoad?.average_count ?? state.video?.average_visible_vehicles ?? null;
    const peakVehicles = firstRoad?.max_count ?? state.video?.peak_visible_vehicles ?? null;
    const congText = state.traffic?.congestion ? String(state.traffic.congestion) : null;

    setText("alertSummaryDensity", densityText || "No Video");
    setText("alertDensitySource", firstRoad ? (state.video?.video_name || "YOLO video density") : "Upload a road video");
    setText("alertSummaryAvgVehicles", avgVehicles != null ? `${fmt(avgVehicles, 1)} / frame` : "—");
    setText("alertSummaryPeakVehicles", peakVehicles != null ? `${fmt(peakVehicles, 0)} peak` : "—");

    let levelLabel = "No Data";
    let levelTone = "";
    let levelNote = "Load Live Traffic or Video";
    if (alerts.some((a) => a.tone === "danger")) {
      levelLabel = "High Alert";
      levelTone = "danger";
      levelNote = `${alerts.length} active warning(s)`;
    } else if (alerts.some((a) => a.tone === "warn")) {
      levelLabel = "Moderate Alert";
      levelTone = "warn";
      levelNote = `${alerts.length} advisory warning(s)`;
    } else if (state.traffic || state.video) {
      levelLabel = "Normal Flow";
      levelTone = "live";
      levelNote = congText ? `TomTom: ${congText}` : `YOLO: ${densityText || "LOW"}`;
    }
    setText("alertSummaryLevel", levelLabel);
    setText("alertSummaryStatus", levelNote);
    const alertBadgeEl = $("alertHeaderBadge");
    if (alertBadgeEl) {
      alertBadgeEl.textContent = levelLabel;
      alertBadgeEl.className = levelTone ? `pill-tag ${levelTone}` : "pill-tag";
    }

    const rows = [];
    if (state.traffic && state.location) {
      rows.push({
        event: state.location.name.split(",")[0],
        metric: `${fmt(state.traffic.current_speed, 0)} km/h`,
        status: state.traffic.congestion || "Live",
        tone: state.traffic.congestion === "High" ? "danger" : state.traffic.congestion === "Moderate" ? "warn" : "live"
      });
    }
    if (state.video) {
      rows.push({
        event: state.video.video_name || "YOLO Clip",
        metric: `${state.video.unique_vehicles_passed ?? state.video.unique_vehicles ?? state.video.total_detections ?? 0} vehicles`,
        status: `${state.video.frames_processed ?? 0} frames`,
        tone: "live"
      });
    }

    if (tbody) {
      tbody.replaceChildren();
      if (!rows.length) {
        tbody.innerHTML = `<tr><td colspan="3" style="color: var(--text-secondary);">No backend events recorded in this session yet.</td></tr>`;
      } else {
        rows.forEach((r) => {
          const tr = document.createElement("tr");
          tr.innerHTML = `<td>${escapeHtml(r.event)}</td><td>${escapeHtml(r.metric)}</td><td><span class="pill-tag ${r.tone}">${escapeHtml(r.status)}</span></td>`;
          tbody.appendChild(tr);
        });
      }
    }

    if (alertsList) {
      alertsList.replaceChildren();
      if (alerts.length) {
        alerts.forEach((a) => {
          const card = document.createElement("div");
          card.className = "road-item";
          card.innerHTML = `<div><b>${escapeHtml(a.title)}</b><div style="font-size:12px;color:var(--text-secondary);">${escapeHtml(a.detail)}</div></div>
            <span class="pill-tag ${a.tone}">${escapeHtml(a.time)}</span>`;
          alertsList.appendChild(card);
        });
      } else if (state.traffic || state.video) {
        alertsList.innerHTML = `<div class="banner"><b>Traffic Flow Normal — No Active Congestion Alerts</b><br>Current TomTom congestion (${escapeHtml(congText || "not queried")}) and YOLO video density (${escapeHtml(densityText || "not analyzed")}) are within normal operating limits. Warnings appear automatically when congestion reaches Moderate/High.</div>`;
      } else {
        alertsList.innerHTML = `<div class="banner"><b>No Traffic Data Loaded Yet</b><br>Alerts trigger automatically from high TomTom congestion or high YOLO vehicle density. Use the shortcuts below to analyze a road or video.
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
            <button type="button" class="btn btn-secondary btn-sm" data-goto-view="live-traffic">Select Road on Live Traffic</button>
            <button type="button" class="btn btn-primary btn-sm" data-goto-view="vehicle-detection">Analyze Road Video</button>
          </div></div>`;
      }
    }
    if (popList) {
      popList.replaceChildren();
      if (!alerts.length) {
        popList.innerHTML = `<div class="notif-item"><strong>All monitored corridors nominal</strong><span>No high congestion thresholds triggered.</span></div>`;
      } else {
        alerts.forEach((a) => {
          const item = document.createElement("div");
          item.className = "notif-item";
          item.innerHTML = `<strong>${escapeHtml(a.title)}</strong><span>${escapeHtml(a.detail)}</span>`;
          popList.appendChild(item);
        });
      }
    }
  }

  /* ---------- Live Traffic Map (Dark Tiles Default + OSM Toggle) ---------- */
  let map = null;
  let marker = null;
  let darkLayer = null;
  let osmLayer = null;
  let cameraMarkersLayer = null;
  let overviewMap = null;
  let overviewMarker = null;
  let overviewDarkLayer = null;
  let overviewOsmLayer = null;

  function initMap() {
    if (!window.L || !$("map")) return;

    map = L.map("map", {
      zoomControl: true,
      maxBounds: AP_BOUNDS,
      maxBoundsViscosity: 0.75
    }).setView(AP_CENTER, 7);

    darkLayer = L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
      maxZoom: 19,
      subdomains: "abcd",
      attribution: "&copy; OpenStreetMap &copy; CARTO"
    });

    osmLayer = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap contributors"
    });

    if ($("overviewMap")) {
      overviewMap = L.map("overviewMap", {
        zoomControl: true,
        attributionControl: false,
        maxBounds: AP_BOUNDS,
        maxBoundsViscosity: 0.75
      }).setView(AP_CENTER, 7);

      overviewDarkLayer = L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
        maxZoom: 19,
        subdomains: "abcd"
      });
      overviewOsmLayer = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19
      });
    }

    applyTileLayer(state.tileMode);
    cameraMarkersLayer = L.layerGroup().addTo(map);

    // Subtle Andhra Pradesh boundary overlay from existing ap-boundary.geojson
    fetch("ap-boundary.geojson")
      .then((res) => (res.ok ? res.json() : null))
      .then((geojson) => {
        if (!geojson) return;
        const style = {
          color: "#00D9FF",
          weight: 1.2,
          opacity: 0.35,
          fillColor: "#168BFF",
          fillOpacity: 0.05
        };
        if (map) L.geoJSON(geojson, { style, interactive: false }).addTo(map);
        if (overviewMap) L.geoJSON(geojson, { style, interactive: false }).addTo(overviewMap);
      })
      .catch(() => {});

    map.on("click", async (e) => {
      const lat = Number(e.latlng.lat);
      const lon = Number(e.latlng.lng);
      if (!insideAP(lat, lon)) {
        showBanner("locationMessage", "Please select a point inside Andhra Pradesh.", "warn");
        return;
      }
      showBanner("locationMessage", "Resolving selected road name…");
      const name = await reverseGeocode(lat, lon);
      showBanner("locationMessage", "");
      selectLocation(lat, lon, name);
    });

    if (state.location) {
      syncMapMarker(state.location);
    }
  }

  function applyTileLayer(mode) {
    state.tileMode = mode === "osm" ? "osm" : "dark";
    persistState();
    document.querySelectorAll(".tile-opt").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tile === state.tileMode);
    });
    if (map && darkLayer && osmLayer) {
      if (state.tileMode === "osm") {
        if (map.hasLayer(darkLayer)) map.removeLayer(darkLayer);
        if (!map.hasLayer(osmLayer)) osmLayer.addTo(map);
      } else {
        if (map.hasLayer(osmLayer)) map.removeLayer(osmLayer);
        if (!map.hasLayer(darkLayer)) darkLayer.addTo(map);
      }
    }
    if (overviewMap && overviewDarkLayer && overviewOsmLayer) {
      if (state.tileMode === "osm") {
        if (overviewMap.hasLayer(overviewDarkLayer)) overviewMap.removeLayer(overviewDarkLayer);
        if (!overviewMap.hasLayer(overviewOsmLayer)) overviewOsmLayer.addTo(overviewMap);
      } else {
        if (overviewMap.hasLayer(overviewOsmLayer)) overviewMap.removeLayer(overviewOsmLayer);
        if (!overviewMap.hasLayer(overviewDarkLayer)) overviewDarkLayer.addTo(overviewMap);
      }
    }
  }

  function syncMapMarker(loc) {
    if (!loc || !window.L) return;
    const icon = L.divIcon({ className: "traffiq-pin", iconSize: [18, 18], iconAnchor: [9, 9] });
    if (map) {
      if (marker) {
        marker.setLatLng([loc.lat, loc.lon]);
      } else {
        marker = L.marker([loc.lat, loc.lon], { icon }).addTo(map);
      }
      marker.bindPopup(`<b>${escapeHtml(loc.name)}</b><br>${Number(loc.lat).toFixed(4)}, ${Number(loc.lon).toFixed(4)}`);
      map.setView([loc.lat, loc.lon], 13, { animate: false });
    }
    if (overviewMap) {
      if (overviewMarker) {
        overviewMarker.setLatLng([loc.lat, loc.lon]);
      } else {
        overviewMarker = L.marker([loc.lat, loc.lon], { icon }).addTo(overviewMap);
      }
      overviewMarker.bindPopup(`<b>${escapeHtml(loc.name)}</b>`);
      overviewMap.setView([loc.lat, loc.lon], 12, { animate: false });
      setText("overviewMapCaption", `Monitoring: ${loc.name} (${Number(loc.lat).toFixed(4)}, ${Number(loc.lon).toFixed(4)})`);
    }
  }

  async function reverseGeocode(lat, lon) {
    try {
      const data = await fetchJson(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}`, {}, 8000);
      const a = data.address || {};
      return a.road || a.suburb || a.city || a.town || a.village || data.display_name || `Location (${lat.toFixed(4)}, ${lon.toFixed(4)})`;
    } catch {
      return `Location (${lat.toFixed(4)}, ${lon.toFixed(4)})`;
    }
  }

  async function queryNominatimAP(qText) {
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.search = new URLSearchParams({
      q: qText,
      format: "jsonv2",
      limit: "6",
      viewbox: "76.75,19.15,84.85,12.55",
      bounded: "1"
    });
    const res = await fetchJson(url.toString(), {}, 10000);
    return Array.isArray(res) ? res : [];
  }

  async function searchPlaces(queryInput) {
    const query = (queryInput ?? $("placeSearch")?.value ?? "").trim();
    const resultsEl = $("searchResults");
    if (!query || !resultsEl) return;
    resultsEl.innerHTML = `<div class="banner">Searching Andhra Pradesh…</div>`;
    try {
      let items = await queryNominatimAP(`${query}, Andhra Pradesh, India`);
      if (!items.length) {
        // Normalize joined Indian place words (e.g. "Madhuranagar" -> "Madhura Nagar").
        const spaced = query.replace(/([a-z])(nagar|puram|pur|peta|palli|colony|circle|pet)/gi, "$1 $2");
        if (spaced.toLowerCase() !== query.toLowerCase()) {
          items = await queryNominatimAP(`${spaced}, Andhra Pradesh, India`);
        }
      }
      if (!items.length) {
        const rawFallback = await queryNominatimAP(query);
        items = rawFallback.filter(
          (item) =>
            insideAP(Number(item.lat), Number(item.lon)) &&
            /andhra pradesh/i.test(String(item.display_name || ""))
        );
      }

      resultsEl.replaceChildren();
      if (!items.length) {
        resultsEl.innerHTML = `<div class="banner warn">No Andhra Pradesh results found for "${escapeHtml(query)}". Try adding a city (e.g. "Madhura Nagar, Vijayawada") or click a preset chip above.</div>`;
        return;
      }
      items.forEach((item) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "search-result-btn";
        btn.textContent = item.display_name;
        btn.addEventListener("click", () => {
          resultsEl.replaceChildren();
          selectLocation(Number(item.lat), Number(item.lon), item.display_name);
        });
        resultsEl.appendChild(btn);
      });
    } catch (err) {
      resultsEl.innerHTML = `<div class="banner error">Place search failed: ${escapeHtml(err.message)}</div>`;
    }
  }

  function selectLocation(lat, lon, name) {
    if (!insideAP(lat, lon)) {
      showBanner("locationMessage", "Selected coordinate is outside Andhra Pradesh bounds.", "warn");
      return;
    }
    state.location = { lat, lon, name };
    state.traffic = null;
    state.history = [];
    state.forecast = null;
    state.cameras = [];
    persistState();

    setText("selectedPlace", name);
    setText("selectedCoordinates", `${lat.toFixed(5)}, ${lon.toFixed(5)}`);
    syncMapMarker(state.location);
    renderRoadTrafficConditions();
    renderCamerasView();
    renderOverview();
    loadTraffic();
  }

  /* ---------- Backend API Queries ---------- */

  function setHealthBadge(id, text, tone) {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.className = tone ? `pill-tag ${tone}` : "pill-tag";
  }

  let healthCheckInFlight = false;

  async function checkBackend() {
    if (healthCheckInFlight) return;
    healthCheckInFlight = true;
    const pill = $("backendStatusPill");
    const dot = $("backendStatusDot");
    const isLocalHost = isLocalHostname();
    const healthTimeoutMs = isLocalHost ? 12000 : 45000;

    if (!state.backend.healthy) {
      setText("connectionStatus", isLocalHost ? "Checking Backend…" : "Waking Render Backend…");
      if (pill) pill.className = "status-pill warn";
      if (dot) dot.className = "live-dot warn";
    }

    try {
      let health = null;
      const isValidTraffiqHealth = (h) =>
        Boolean(h && typeof h === "object" && "tomtom_key_configured" in h && "history_database" in h);

      try {
        health = await fetchJson(apiUrl(ENDPOINTS.health), { cache: "no-store" }, healthTimeoutMs);
      } catch (primaryErr) {
        health = null;
      }

      // On Render free tier, retry once if the first cold-start request timed out while spinning up.
      if (!isValidTraffiqHealth(health) && !isLocalHost) {
        setText("connectionStatus", "Waking Render Server…");
        try {
          health = await fetchJson(apiUrl(ENDPOINTS.health), { cache: "no-store" }, 35000);
        } catch {
          health = null;
        }
      }

      // If default port 8000 is offline or occupied by another app locally, auto-check isolated port 8001.
      const hasExplicitOverride = Boolean(
        (localStorage.getItem(API_OVERRIDE_KEY) || "").trim() ||
          (typeof window.NEXUS_API_BASE === "string" && window.NEXUS_API_BASE.trim())
      );

      if (!isValidTraffiqHealth(health) && isLocalHost && !hasExplicitOverride && API_BASE === "http://127.0.0.1:8000") {
        const altBase = "http://127.0.0.1:8001";
        const altHealth = await fetchJson(`${altBase}${ENDPOINTS.health}`, { cache: "no-store" }, 12000);
        if (isValidTraffiqHealth(altHealth)) {
          API_BASE = altBase;
          health = altHealth;
          if ($("settingsApiUrl")) $("settingsApiUrl").value = API_BASE;
        }
      }

      if (!isValidTraffiqHealth(health)) {
        throw new Error("TRAFFIQ-AI backend /health schema not found");
      }

      state.backend.healthy = health?.status === "ok" || health?.status === "degraded";
      state.backend.tomtomConfigured = Boolean(health?.tomtom_key_configured);
      const dbConnected = health?.history_database === "connected";
      const yoloReady = Boolean(health?.yolo_model_ready);

      setHealthBadge("sysBackendBadge", "Backend Online", "live");
      setHealthBadge(
        "sysTomTomBadge",
        state.backend.tomtomConfigured ? "TomTom Connected" : "TomTom Key Missing",
        state.backend.tomtomConfigured ? "live" : "warn"
      );
      setHealthBadge(
        "sysDbBadge",
        dbConnected ? "Database Connected" : "Database Error",
        dbConnected ? "live" : "danger"
      );
      setHealthBadge(
        "sysYoloBadge",
        health?.yolo_model_ready === false ? "YOLO Weights Missing" : "YOLO Model Ready",
        health?.yolo_model_ready === false ? "danger" : "live"
      );
      if ($("kpiVehiclesTag")) {
        $("kpiVehiclesTag").textContent = health?.yolo_model_ready === false ? "YOLO Missing" : "YOLO Ready";
        $("kpiVehiclesTag").className = `pill-tag ${health?.yolo_model_ready === false ? "danger" : "live"}`;
      }

      if (health?.status === "ok" && state.backend.tomtomConfigured) {
        setText("connectionStatus", "Backend Online • TomTom Ready");
        if (pill) pill.className = "status-pill";
        if (dot) dot.className = "live-dot";
      } else {
        setText("connectionStatus", "Backend Degraded • Check Strip");
        if (pill) pill.className = "status-pill warn";
        if (dot) dot.className = "live-dot warn";
      }
    } catch {
      state.backend.healthy = false;
      setText("connectionStatus", "Backend Offline");
      if (pill) pill.className = "status-pill error";
      if (dot) dot.className = "live-dot error";
      setHealthBadge("sysBackendBadge", "Backend Offline", "danger");
      setHealthBadge("sysTomTomBadge", "TomTom Unavailable", "danger");
      setHealthBadge("sysDbBadge", "Database Unreachable", "danger");
      setHealthBadge("sysYoloBadge", "YOLO Unreachable", "danger");
      if ($("kpiVehiclesTag")) {
        $("kpiVehiclesTag").textContent = "Offline";
        $("kpiVehiclesTag").className = "pill-tag danger";
      }
      return;
    } finally {
      healthCheckInFlight = false;
    }

    try {
      const schema = await fetchJson(apiUrl(ENDPOINTS.openapi), { cache: "no-store" }, 15000);
      const paths = schema?.paths ? Object.keys(schema.paths) : [];
      state.backend.uploadRoute = paths.includes(ENDPOINTS.videoUpload) ? ENDPOINTS.videoUpload : null;
      showBanner(
        "videoIntegrationNotice",
        state.backend.uploadRoute
          ? `YOLO + ByteTrack video upload endpoint active (${state.backend.uploadRoute}).`
          : "Video upload endpoint unreachable. Check backend status.",
        state.backend.uploadRoute ? "info" : "warn"
      );
    } catch {
      showBanner("videoIntegrationNotice", "Could not inspect backend OpenAPI schema.", "warn");
    }
  }

  async function loadTraffic() {
    if (!state.location) {
      showBanner("trafficStatusBanner", "Select a road or junction on Live Traffic first.", "warn");
      return;
    }
    showBanner("trafficStatusBanner", "Querying TomTom live speed & history…");
    try {
      const body = JSON.stringify({ latitude: state.location.lat, longitude: state.location.lon });
      const headers = { "Content-Type": "application/json" };
      const data = await fetchJson(apiUrl(ENDPOINTS.traffic), { method: "POST", headers, body }, REQUEST_TIMEOUT_MS);
      state.traffic = { ...data, fetched_at: new Date().toISOString() };

      setText("mapCurrentSpeed", `${fmt(data.current_speed, 0)} km/h`);
      setText("mapFreeFlowSpeed", `${fmt(data.free_flow_speed, 0)} km/h`);
      setText("mapSpeedRatio", `${fmt((data.speed_ratio || 0) * 100, 0)}%`);
      setText("mapSourceLabel", data.source || "TomTom Traffic Flow");
      setText("mapCongestionBadge", data.congestion || "—");
      showBanner(
        "mapTrafficInsight",
        `Current speed is ${fmt(data.current_speed, 0)} km/h vs ${fmt(data.free_flow_speed, 0)} km/h free-flow (${data.congestion}).`
      );
      showBanner("trafficStatusBanner", "");

      const [histRes, fcRes] = await Promise.allSettled([
        fetchJson(apiUrl(ENDPOINTS.history), { method: "POST", headers, body }),
        fetchJson(apiUrl(ENDPOINTS.forecast), { method: "POST", headers, body })
      ]);
      if (histRes.status === "fulfilled") {
        state.history = Array.isArray(histRes.value?.readings) ? histRes.value.readings : [];
      }
      if (fcRes.status === "fulfilled") {
        state.forecast = fcRes.value;
      }
      persistState();
      renderTrafficPages();
      renderRoadTrafficConditions();
      renderOverview();
    } catch (err) {
      showBanner("trafficStatusBanner", `Traffic request failed: ${err.message}`, "error");
    }
  }

  function renderTrafficPages() {
    const t = state.traffic;
    // Speed Comparison Bar Chart
    if (t && $("speedChart") && window.Chart) {
      $("speedChartEmpty")?.classList.add("hidden");
      const vals = [Number(t.current_speed) || 0, Number(t.free_flow_speed) || 0];
      if (charts.speed) {
        charts.speed.data.datasets[0].data = vals;
        charts.speed.update("none");
      } else {
        charts.speed = new Chart($("speedChart"), {
          type: "bar",
          data: {
            labels: ["Current Speed", "Free-Flow Speed"],
            datasets: [{ label: "km/h", data: vals, backgroundColor: ["#168BFF", "#00D9FF"], borderRadius: 10, maxBarThickness: 64 }]
          },
          options: baseAxisOptions("km/h")
        });
      }
    }

    // History Line Chart & Saved Readings Table
    setText("historyCountTag", `${state.history.length} reading${state.history.length === 1 ? "" : "s"}`);
    if (state.history.length && $("historyChart") && window.Chart) {
      $("historyChartEmpty")?.classList.add("hidden");
      const recent = state.history.slice(-25);
      const labels = recent.map((r) => formatTime(r.recorded_at));
      const vals = recent.map((r) => Number(r.current_speed) || 0);
      if (charts.history) {
        charts.history.data.labels = labels;
        charts.history.data.datasets[0].data = vals;
        charts.history.update("none");
      } else {
        charts.history = new Chart($("historyChart"), {
          type: "line",
          data: {
            labels,
            datasets: [{ label: "Speed (km/h)", data: vals, borderColor: "#00D9FF", backgroundColor: "rgba(0,217,255,0.18)", fill: true, tension: 0.3 }]
          },
          options: baseAxisOptions("km/h")
        });
      }
    }

    const histTable = $("analyticsHistoryTable");
    if (histTable) {
      histTable.replaceChildren();
      if (!state.history.length) {
        histTable.innerHTML = `<tr><td colspan="4" style="color: var(--text-secondary);">Query a road on Live Traffic to load historical readings.</td></tr>`;
      } else {
        [...state.history].reverse().slice(0, 12).forEach((row) => {
          const tr = document.createElement("tr");
          const cong = String(row.congestion || "Unavailable");
          const tone = cong === "High" ? "danger" : cong === "Moderate" ? "warn" : "live";
          const ts = row.recorded_at ? new Date(row.recorded_at).toLocaleString() : "Unavailable";
          tr.innerHTML = `<td>${escapeHtml(ts)}</td>
            <td>${fmt(row.current_speed, 1)} km/h</td>
            <td>${fmt(row.free_flow_speed, 1)} km/h</td>
            <td><span class="pill-tag ${tone}">${escapeHtml(cong)}</span></td>`;
          histTable.appendChild(tr);
        });
      }
    }

    // Forecast
    const fc = state.forecast;
    const fcBody = $("forecastBody");
    if (fc && fcBody) {
      if (fc.status === "success" && Array.isArray(fc.forecast) && fc.forecast.length) {
        setText("forecastStatusTag", `${fc.readings_used || 3} readings`);
        fcBody.replaceChildren();
        fc.forecast.forEach((pt) => {
          const card = document.createElement("div");
          card.className = "road-item";
          card.innerHTML = `<div><small style="color:var(--text-secondary);">In ${pt.minutes_ahead} minutes</small><div style="font-size:20px;font-weight:700;">${fmt(pt.predicted_speed, 1)} km/h</div></div>
            <span class="pill-tag ${pt.predicted_congestion === "High" ? "danger" : pt.predicted_congestion === "Moderate" ? "warn" : "live"}">${escapeHtml(pt.predicted_congestion)}</span>`;
          fcBody.appendChild(card);
        });
        if ($("forecastChart") && window.Chart) {
          $("forecastChartEmpty")?.classList.add("hidden");
          const fLabels = ["Now", ...fc.forecast.map((p) => `+${p.minutes_ahead}m`)];
          const fVals = [Number(fc.current_speed) || 0, ...fc.forecast.map((p) => Number(p.predicted_speed) || 0)];
          if (charts.forecast) {
            charts.forecast.data.labels = fLabels;
            charts.forecast.data.datasets[0].data = fVals;
            charts.forecast.update("none");
          } else {
            charts.forecast = new Chart($("forecastChart"), {
              type: "line",
              data: {
                labels: fLabels,
                datasets: [{ label: "Projected Speed (km/h)", data: fVals, borderColor: "#00D9FF", backgroundColor: "rgba(0,217,255,0.2)", fill: true, tension: 0.3 }]
              },
              options: baseAxisOptions("km/h")
            });
          }
        }
      } else {
        setText("forecastStatusTag", `${fc.readings_available ?? 0}/${fc.required_readings ?? 3} readings`);
        fcBody.innerHTML = `<div class="banner">${escapeHtml(fc.message || "Collect at least 3 traffic readings for forecast.")}</div>`;
      }
    }
  }

  function isValidHttpUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return false;
    try {
      const parsed = new URL(rawUrl.trim());
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }

  function formatLastCameraSnapshotHtml(snapshot) {
    if (!snapshot || typeof snapshot !== "object") return "";
    const cams = (Array.isArray(snapshot.cameras) ? snapshot.cameras : []).filter(
      (cam) => cam && Number.isFinite(Number(cam.latitude)) && Number.isFinite(Number(cam.longitude)) && isValidHttpUrl(cam.camera_url)
    );
    const locTitle = snapshot.locationName
      ? snapshot.locationName
      : snapshot.latitude != null && snapshot.longitude != null
        ? `${Number(snapshot.latitude).toFixed(4)}, ${Number(snapshot.longitude).toFixed(4)}`
        : "Previous Location";
    const tsLabel = snapshot.checkedAt
      ? new Date(snapshot.checkedAt).toLocaleString()
      : snapshot.checked_at
        ? new Date(snapshot.checked_at).toLocaleString()
        : "Timestamp unavailable";
    const ep = snapshot.overpassEndpoint || snapshot.overpass_endpoint || "OpenStreetMap Overpass";

    const rowsHtml = cams.length
      ? cams
          .map(
            (cam) => `<div class="road-item"><div><b>${escapeHtml(cam.name)}</b><div style="font-size:12px;color:var(--text-secondary);">Source: ${escapeHtml(cam.source || "OpenStreetMap")} • Coordinates: ${Number(cam.latitude).toFixed(4)}, ${Number(cam.longitude).toFixed(4)}</div></div>
              <a class="btn btn-secondary btn-sm" href="${escapeHtml(cam.camera_url)}" target="_blank" rel="noopener noreferrer">Open Public Webcam ↗</a></div>`
          )
          .join("")
      : `<div class="banner" style="margin:0;">0 verified public webcams were found in OpenStreetMap at this location during that search.</div>`;

    return `<div class="road-item" style="flex-direction:column;align-items:stretch;gap:10px;border-color:rgba(0,217,255,0.28);">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
        <div>
          <b>Last Successful Search (Cached — Not Live)</b>
          <div style="font-size:12px;color:var(--text-secondary);">Location: <b>${escapeHtml(locTitle)}</b> • Checked: ${escapeHtml(tsLabel)} • Mirror: ${escapeHtml(ep)}</div>
        </div>
        <span class="pill-tag">${cams.length} camera${cams.length === 1 ? "" : "s"}</span>
      </div>
      ${rowsHtml}
    </div>`;
  }

  let cameraSearchInFlight = false;

  function renderCamerasView(statusHtml = null) {
    const locEl = $("camerasSelectedLocation");
    const countBadge = $("camerasCountBadge");
    const listEl = $("camerasListContainer");
    const verifiedCameras = (Array.isArray(state.cameras) ? state.cameras : []).filter(
      (cam) => cam && Number.isFinite(Number(cam.latitude)) && Number.isFinite(Number(cam.longitude)) && isValidHttpUrl(cam.camera_url)
    );
    if (locEl) {
      locEl.textContent = state.location
        ? `${state.location.name} (${Number(state.location.lat).toFixed(4)}, ${Number(state.location.lon).toFixed(4)})`
        : "None selected yet — choose a location on Live Traffic first";
    }
    if (countBadge) {
      countBadge.textContent = `${verifiedCameras.length} camera${verifiedCameras.length === 1 ? "" : "s"}`;
      countBadge.className = verifiedCameras.length ? "pill-tag live" : "pill-tag";
    }
    if (!listEl) return;
    if (statusHtml) {
      listEl.innerHTML = statusHtml;
      return;
    }
    listEl.replaceChildren();
    if (!state.location) {
      listEl.innerHTML = `<div class="banner"><b>Step 1 Required: Select a Location</b><br>Open <b>Live Traffic</b>, click any road or search an Andhra Pradesh city, then return here and click <b>Search Nearby Cameras</b>.
        <div style="margin-top:10px;"><button type="button" class="btn btn-secondary btn-sm" data-goto-view="live-traffic">Open Live Traffic Map →</button></div></div>${formatLastCameraSnapshotHtml(state.lastCameraSearch)}`;
      return;
    }
    if (!verifiedCameras.length) {
      listEl.innerHTML = `<div class="banner">No cameras loaded yet for <b>${escapeHtml(state.location.name.split(",")[0])}</b>. Click <b>Search Nearby Cameras</b> above to query public OpenStreetMap webcams within 5 km.</div>${formatLastCameraSnapshotHtml(state.lastCameraSearch)}`;
      return;
    }
    verifiedCameras.forEach((cam) => {
      const item = document.createElement("div");
      item.className = "road-item";
      item.innerHTML = `<div><b>${escapeHtml(cam.name)}</b><div style="font-size:12px;color:var(--text-secondary);">Source: ${escapeHtml(cam.source || "OpenStreetMap")} • Coordinates: ${Number(cam.latitude).toFixed(4)}, ${Number(cam.longitude).toFixed(4)}</div></div>
        <a class="btn btn-secondary btn-sm" href="${escapeHtml(cam.camera_url)}" target="_blank" rel="noopener noreferrer">Open Public Webcam ↗</a>`;
      listEl.appendChild(item);
    });
  }

  async function scanNearbyCameras() {
    if (!state.location) {
      showBanner("locationMessage", "Select a location on Live Traffic before scanning cameras.", "warn");
      renderCamerasView(`<div class="banner warn"><b>No Location Selected Yet</b><br>Please select a city or junction on the <b>Live Traffic</b> map first so we know where to search within a 5 km radius.
        <div style="margin-top:10px;"><button type="button" class="btn btn-secondary btn-sm" data-goto-view="live-traffic">Go to Live Traffic Map →</button></div></div>${formatLastCameraSnapshotHtml(state.lastCameraSearch)}`);
      return;
    }
    if (cameraSearchInFlight) return;
    cameraSearchInFlight = true;
    const scanBtn = $("scanCamerasBtn");
    if (scanBtn) {
      scanBtn.disabled = true;
      scanBtn.textContent = "Searching…";
    }
    renderCamerasView(`<div class="banner">Searching public OpenStreetMap Overpass mirrors for webcams within 5 km of <b>${escapeHtml(state.location.name.split(",")[0])}</b>… (Dashboard remains interactive while checking mirrors)</div>`);
    try {
      const url = `${apiUrl(ENDPOINTS.camerasNearby)}?latitude=${state.location.lat}&longitude=${state.location.lon}&radius=5000`;
      const data = await fetchJson(url, {}, 40000);
      const rawCams = Array.isArray(data.cameras) ? data.cameras : [];
      const verified = rawCams.filter(
        (cam) => cam && Number.isFinite(Number(cam.latitude)) && Number.isFinite(Number(cam.longitude)) && isValidHttpUrl(cam.camera_url)
      );

      if (data.status === "unavailable") {
        state.cameras = [];
        persistState();
        const fallbackSnapshot = state.lastCameraSearch || data.last_successful_search || null;
        const retrySec = data.retry_after_seconds != null ? Number(data.retry_after_seconds) : 30;
        renderCamerasView(`<div class="banner error">
          <b>Overpass API Temporarily Unavailable</b><br>
          ${escapeHtml(data.message || "Public OpenStreetMap Overpass mirrors did not respond.")} Mirrors in exponential backoff cooldown to prevent rate-limiting (~${retrySec}s).
          <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-primary btn-sm" data-retry-cameras="true">↻ Retry Search</button>
            <button type="button" class="btn btn-secondary btn-sm" data-goto-view="live-traffic">Change Location</button>
          </div>
        </div>${formatLastCameraSnapshotHtml(fallbackSnapshot)}`);
      } else {
        state.cameras = verified;
        state.lastCameraSearch = {
          locationName: `${state.location.name} (${Number(state.location.lat).toFixed(4)}, ${Number(state.location.lon).toFixed(4)})`,
          latitude: Number(state.location.lat),
          longitude: Number(state.location.lon),
          cameras: verified,
          overpassEndpoint: data.overpass_endpoint || "OpenStreetMap Overpass",
          checkedAt: data.checked_at || new Date().toISOString()
        };
        persistState();
        if (cameraMarkersLayer && window.L) {
          cameraMarkersLayer.clearLayers();
          const camIcon = L.divIcon({ className: "camera-pin", iconSize: [13, 13], iconAnchor: [6, 6] });
          state.cameras.forEach((cam) => {
            L.marker([cam.latitude, cam.longitude], { icon: camIcon })
              .bindPopup(`<b>${escapeHtml(cam.name)}</b><br><a href="${escapeHtml(cam.camera_url)}" target="_blank" rel="noopener noreferrer">Open public webcam</a>`)
              .addTo(cameraMarkersLayer);
          });
        }
        if (!state.cameras.length) {
          renderCamerasView(`<div class="banner warn"><b>0 Public Webcams Found in OpenStreetMap</b><br>${escapeHtml(data.message || "No verified public OpenStreetMap webcam entries exist within 5 km of this location.")}${data.overpass_endpoint ? ` (Checked live via <code>${escapeHtml(data.overpass_endpoint)}</code>)` : ""}
            <div style="margin-top:10px;"><button type="button" class="btn btn-secondary btn-sm" data-retry-cameras="true">↻ Re-check Mirrors</button></div></div>`);
        } else {
          renderCamerasView();
        }
      }
      renderOverview();
    } catch (err) {
      state.cameras = [];
      persistState();
      renderCamerasView(`<div class="banner error"><b>Network or Backend Error</b><br>Could not reach <code>/api/cameras/nearby</code> (${escapeHtml(err.message)}).
        <div style="margin-top:10px;"><button type="button" class="btn btn-primary btn-sm" data-retry-cameras="true">↻ Retry Search</button></div>
      </div>${formatLastCameraSnapshotHtml(state.lastCameraSearch)}`);
      renderOverview();
    } finally {
      cameraSearchInFlight = false;
      if (scanBtn) {
        scanBtn.disabled = false;
        scanBtn.textContent = "↻ Search Nearby Cameras";
      }
    }
  }

  /* ---------- YOLO Video Detection ---------- */

  function renderVideoAnalysis(payloadWrap) {
    const a = payloadWrap?.analysis || payloadWrap;
    if (!a) return;
    const confirmedUnique = a.unique_confirmed_vehicles ?? a.unique_vehicles;
    const passedCount = a.unique_vehicles_passed;
    const dirs = a.direction_counts || null;
    const inboundVal = dirs && dirs.inbound != null ? dirs.inbound : null;
    const outboundVal = dirs && dirs.outbound != null ? dirs.outbound : null;
    const nmsLabel = a.agnostic_nms === true ? "Agnostic NMS" : a.agnostic_nms === false ? "Class-aware NMS" : "NMS";
    const metaParts = [
      a.video_name || "clip",
      `${a.frames_processed ?? 0} frames${a.frame_stride ? ` (stride ${a.frame_stride})` : ""}`,
      a.confidence_threshold != null ? `conf ≥ ${a.confidence_threshold}` : null,
      a.iou_threshold != null ? `IoU ${a.iou_threshold}` : null,
      nmsLabel,
    ].filter(Boolean);
    setText("videoMeta", metaParts.join(" • "));
    setText("modelVersionBadge", `Model: ${a.model_filename || a.model_version || "vehicle_detection_best.pt"}`);
    setText("uniqueCountBadge", passedCount != null ? `Passed: ${passedCount}` : `Unique: ${confirmedUnique ?? "—"}`);

    setText("currentVisibleCount", String(a.current_visible_vehicles ?? "—"));
    setText("peakVisibleBadge", a.peak_visible_vehicles != null ? `Peak: ${a.peak_visible_vehicles} • Avg: ${a.average_visible_vehicles ?? "—"}` : "Peak: —");
    setText("confirmedActiveTracks", String(a.confirmed_active_tracks ?? "—"));
    setText("passedVehiclesCount", String(passedCount ?? "—"));
    setText("directionSummaryBadge", inboundVal != null && outboundVal != null ? `In: ${inboundVal} • Out: ${outboundVal}` : "Line Crossing");
    setText("totalDetections", String(confirmedUnique ?? "—"));
    setText("incomingCount", String(inboundVal ?? "—"));
    setText("outgoingCount", String(outboundVal ?? "—"));
    setText("rawDetectionsCount", String(a.total_detections ?? "—"));
    setText("duplicatesFilteredCount", a.duplicate_boxes_suppressed != null ? `Dup suppressed: ${a.duplicate_boxes_suppressed}` : "Dup suppressed: —");
    setText("framesProcessed", String(a.frames_processed ?? "—"));
    setText("trackingFilterBadge", a.unconfirmed_filtered != null ? `Noise filtered: ${a.unconfirmed_filtered}` : "Noise filtered: —");

    const annPath = payloadWrap?.annotated_video_url || a.annotated_video_url || (state.videoAnalysisId != null && a.annotated_video_ready ? `/api/vehicle-analysis/video/${state.videoAnalysisId}` : null);
    if (annPath && $("annotatedVideo") && $("annotatedPlayerWrap")) {
      $("annotatedPlayerWrap").classList.remove("hidden");
      $("videoPreview")?.classList.add("hidden");
      $("annotatedVideo").src = `${apiUrl(annPath)}?t=${Date.now()}`;
    }

    // Timeline Chart
    const tl = Array.isArray(a.frame_timeline) ? a.frame_timeline : [];
    if (tl.length && $("vehicleTimelineChart") && window.Chart) {
      $("vehicleTimelineEmpty")?.classList.add("hidden");
      const labels = tl.map((p) => `${Number(p.time_seconds ?? 0).toFixed(1)}s`);
      const vals = tl.map((p) => Number(p.count) || 0);
      if (charts.vehicleTimeline) {
        charts.vehicleTimeline.data.labels = labels;
        charts.vehicleTimeline.data.datasets[0].data = vals;
        charts.vehicleTimeline.update("none");
      } else {
        charts.vehicleTimeline = new Chart($("vehicleTimelineChart"), {
          type: "line",
          data: { labels, datasets: [{ label: "Vehicles in Frame", data: vals, borderColor: "#00D4FF", backgroundColor: "rgba(0,212,255,0.16)", fill: true, tension: 0.25 }] },
          options: baseAxisOptions("Vehicles")
        });
      }
    }

    // Class Breakdown Bar/Donut Chart
    const cc = a.unique_class_counts || a.class_counts || null;
    const entries = cc ? Object.entries(cc).filter(([, c]) => Number(c) > 0) : [];
    if (entries.length && $("vehicleChart") && window.Chart) {
      $("vehicleChartEmpty")?.classList.add("hidden");
      const cLabels = entries.map(([k]) => k.charAt(0).toUpperCase() + k.slice(1));
      const cVals = entries.map(([, v]) => Number(v));
      const cColors = entries.map(([k]) => CLASS_COLORS[k.toLowerCase()] || "#168BFF");
      if (charts.vehicleClass) {
        charts.vehicleClass.data.labels = cLabels;
        charts.vehicleClass.data.datasets[0].data = cVals;
        charts.vehicleClass.data.datasets[0].backgroundColor = cColors;
        charts.vehicleClass.update("none");
      } else {
        charts.vehicleClass = new Chart($("vehicleChart"), {
          type: "bar",
          data: { labels: cLabels, datasets: [{ label: "Count", data: cVals, backgroundColor: cColors, borderRadius: 8 }] },
          options: baseAxisOptions("Vehicles")
        });
      }
    }

    const breakdownEl = $("vehicleClassBreakdownList");
    if (breakdownEl) {
      breakdownEl.replaceChildren();
      const supportedClasses = ["car", "motorcycle", "bus", "truck", "bicycle"];
      supportedClasses.forEach((clsKey) => {
        const countVal = cc && cc[clsKey] != null ? Number(cc[clsKey]) : cc ? 0 : null;
        const item = document.createElement("div");
        item.className = "road-item";
        const label = clsKey.charAt(0).toUpperCase() + clsKey.slice(1);
        item.innerHTML = `<span>${escapeHtml(label)}</span><strong>${countVal != null ? countVal : "Unavailable"}</strong>`;
        breakdownEl.appendChild(item);
      });
    }

    // Render separated Road Traffic Conditions and Smart Signal Timing tabs
    renderRoadTrafficConditions();
    renderSmartSignalTiming();
  }

  function renderRoadTrafficConditions() {
    const t = state.traffic;
    const loc = state.location;
    const ratio = t?.speed_ratio != null
      ? Number(t.speed_ratio)
      : Number(t?.free_flow_speed) > 0
        ? Number(t.current_speed) / Number(t.free_flow_speed)
        : NaN;

    setText("roadCurrentSpeed", t?.current_speed != null ? `${fmt(t.current_speed, 0)} km/h` : "—");
    setText("roadFreeFlowSpeed", t?.free_flow_speed != null ? `${fmt(t.free_flow_speed, 0)} km/h` : "—");
    setText("roadSpeedRatio", Number.isFinite(ratio) ? `${fmt(ratio * 100, 0)}%` : "—");
    setText("roadCongestionVal", t?.congestion || "—");
    setText("roadCongestionSource", t?.source || "TomTom API");

    const tomBadge = $("roadTomTomBadge");
    if (tomBadge) {
      tomBadge.textContent = t ? "Live TomTom Data" : "Awaiting Query";
      tomBadge.className = t ? "pill-tag live" : "pill-tag";
    }

    const tomEl = $("roadTomTomContainer");
    if (tomEl) {
      tomEl.replaceChildren();
      if (t && loc) {
        const cong = String(t.congestion || "Unavailable");
        const tone = cong === "High" ? "danger" : cong === "Moderate" ? "warn" : "live";
        const ratioPct = Number.isFinite(ratio) ? `${fmt(ratio * 100, 0)}%` : "Unavailable";
        const item = document.createElement("div");
        item.className = "road-item";
        item.innerHTML = `<div><b>${escapeHtml(loc.name)}</b><div style="font-size:12px;color:var(--text-secondary);">Current ${fmt(t.current_speed, 0)} km/h vs ${fmt(t.free_flow_speed, 0)} km/h reference speed • Speed Ratio ${ratioPct}</div></div>
          <span class="pill-tag ${tone}">${escapeHtml(cong)} Congestion</span>`;
        tomEl.appendChild(item);
      } else {
        tomEl.innerHTML = `<div class="banner"><b>No Live Road Selected</b><br>Choose any road or city on the Live Traffic map to fetch real-time TomTom speed, reference speed, and congestion level.
          <div style="margin-top:10px;"><button type="button" class="btn btn-secondary btn-sm" data-goto-view="live-traffic">Select Road on Live Traffic →</button></div></div>`;
      }
    }

    const a = state.video;
    const roads = Array.isArray(a?.roads) ? a.roads : [];
    const riEl = $("roadInsightsList");
    const vidBadge = $("roadVideoBadge");
    if (vidBadge) {
      vidBadge.textContent = roads.length ? "Offline Video Estimate" : "No Video Analyzed";
      vidBadge.className = roads.length ? "pill-tag warn" : "pill-tag";
    }
    if (riEl) {
      riEl.replaceChildren();
      if (roads.length) {
        roads.forEach((r) => {
          const item = document.createElement("div");
          item.className = "road-item";
          const note = a?.road_segmentation_available === false
            ? "Offline single-scene video estimate (not live TomTom sensor data)"
            : "Offline multi-zone video estimate";
          item.innerHTML = `<div><b>${escapeHtml(r.road)}</b><div style="font-size:12px;color:var(--text-secondary);">Clip: ${escapeHtml(a?.video_name || "video")} • Avg ${r.average_count} vehicles/frame • Peak ${r.max_count} • ${note}</div></div>
            <span class="pill-tag ${r.density === "HIGH" ? "danger" : r.density === "MODERATE" ? "warn" : "live"}">${escapeHtml(r.density)}</span>`;
          riEl.appendChild(item);
        });
      } else {
        riEl.innerHTML = `<div class="banner"><b>No Video Density Estimate Loaded</b><br>Upload a traffic clip in <b>Vehicle Detection</b> to compare video-derived vehicle density against live TomTom speeds.
          <div style="margin-top:10px;"><button type="button" class="btn btn-primary btn-sm" data-goto-view="vehicle-detection">Open Vehicle Detection →</button></div></div>`;
      }
    }
  }

  function renderSmartSignalTiming() {
    const a = state.video;
    const roads = Array.isArray(a?.roads) ? a.roads : [];
    const primary = roads[0] || null;

    setText("signalGreenVal", primary?.green_seconds != null ? `${primary.green_seconds}s` : "—");
    setText("signalGreenNote", primary ? "Simulated allocation" : "Awaiting YOLO video");
    setText("signalCycleVal", a?.cycle_seconds != null ? `${a.cycle_seconds}s` : "—");
    setText("signalClearanceVal", a?.clearance_seconds != null ? `${a.clearance_seconds}s` : "—");
    setText("signalDensityVal", primary?.density || "—");
    setText("signalDensityNote", primary ? `Avg ${primary.average_count} • Peak ${primary.max_count}` : "From YOLO count");

    const soEl = $("signalOptimizerBody");
    if (!soEl) return;
    soEl.replaceChildren();
    if (roads.length) {
      roads.forEach((r) => {
        const item = document.createElement("div");
        item.className = "road-item";
        item.innerHTML = `<div><b>${escapeHtml(r.road)} (Simulated Plan)</b><div style="font-size:12px;color:var(--text-secondary);">Avg ${r.average_count} vehicles/frame • Peak ${r.max_count} • Total Cycle ${a?.cycle_seconds ?? 90}s • Clearance ${a?.clearance_seconds ?? 15}s • Density ${escapeHtml(r.density)}</div></div>
          <span class="pill-tag live">Recommended Green: ${r.green_seconds}s</span>`;
        soEl.appendChild(item);
      });
    } else {
      soEl.innerHTML = `<div class="banner"><b>How Smart Signal Timing Works</b><br>Upload or load a road video in <b>Vehicle Detection</b>. Using the detected average vehicles and traffic density, TRAFFIQ-AI estimates a recommended green-light duration inside a 90s signal cycle.
        <div style="margin-top:10px;"><button type="button" class="btn btn-primary btn-sm" data-goto-view="vehicle-detection">Upload Road Video →</button></div></div>`;
    }
  }

  async function loadLatestVideo(silent = false) {
    try {
      const data = await fetchJson(apiUrl(ENDPOINTS.latestVideo), { cache: "no-store" }, 45000);
      if (!data.available) {
        if (!silent) showBanner("videoMessage", data.message || "No saved video analysis yet.", "warn");
        return;
      }
      state.video = data.analysis;
      state.videoCreatedAt = data.created_at || null;
      state.videoAnalysisId = data.analysis_id ?? null;
      persistState();
      renderVideoAnalysis(data);
      renderOverview();
      if (!silent) showBanner("videoMessage", `Loaded saved analysis #${state.videoAnalysisId} (${data.analysis?.video_name}).`);
    } catch (err) {
      if (!silent) showBanner("videoMessage", `Could not load latest analysis: ${err.message}`, "error");
    }
  }

  function uploadAndAnalyzeVideo() {
    if (!state.videoFile) return;
    const btn = $("analyzeVideoButton");
    btn.disabled = true;
    $("uploadProgress")?.classList.remove("hidden");

    const xhr = new XMLHttpRequest();
    xhr.open("POST", apiUrl(state.backend.uploadRoute || ENDPOINTS.videoUpload));
    xhr.timeout = 300000;
    let timer = null;

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        const pct = Math.min(90, Math.round((e.loaded / e.total) * 90));
        if ($("progressBar")) $("progressBar").style.width = `${pct}%`;
        setText("progressPercent", `${pct}%`);
        setText("progressText", `Uploading video (${pct}%)…`);
      }
    };

    xhr.upload.onload = () => {
      const t0 = Date.now();
      if ($("progressBar")) $("progressBar").style.width = "95%";
      setText("progressPercent", "95%");
      setText("progressText", "Upload complete — server analyzing with YOLO & ByteTrack… (0s)");
      timer = setInterval(() => {
        const secs = Math.floor((Date.now() - t0) / 1000);
        setText("progressText", `Server analyzing sampled frames with YOLO… (${secs}s)`);
      }, 1000);
    };

    xhr.onload = () => {
      if (timer) clearInterval(timer);
      btn.disabled = false;
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300 && data.analysis) {
        if ($("progressBar")) $("progressBar").style.width = "100%";
        setText("progressPercent", "100%");
        setText("progressText", "YOLO analysis completed");
        state.video = data.analysis;
        state.videoCreatedAt = data.created_at || new Date().toISOString();
        state.videoAnalysisId = data.analysis_id ?? null;
        persistState();
        renderVideoAnalysis(data);
        renderOverview();
        showBanner("videoMessage", `YOLO analysis completed for "${data.analysis.video_name}" (#${state.videoAnalysisId}).`);
      } else {
        showBanner("videoMessage", data.detail || `Analysis failed (HTTP ${xhr.status}).`, "error");
      }
    };

    xhr.onerror = () => {
      if (timer) clearInterval(timer);
      btn.disabled = false;
      showBanner("videoMessage", `Connection lost waiting for ${API_BASE}.`, "error");
    };

    xhr.ontimeout = () => {
      if (timer) clearInterval(timer);
      btn.disabled = false;
      showBanner("videoMessage", "Video analysis timed out after 300s.", "error");
    };

    const form = new FormData();
    form.append("file", state.videoFile, state.videoFile.name);
    xhr.send(form);
  }

  /* ---------- Auth & Events ---------- */

  function syncAuthUI() {
    const initials = (state.auth.name || "OP")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((s) => s[0].toUpperCase())
      .join("") || "OP";
    setText("topAvatarInitials", initials);
    setText("topProfileName", state.auth.name || "Operator");
    setText("profileNameVal", state.auth.name || "Operator");
    setText("profileEmailVal", state.auth.email || "operator@traffiq-ai.local");
  }

  function bindEvents() {
    document.querySelectorAll(".nav-item[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });
    document.addEventListener("click", (e) => {
      const targetBtn = e.target.closest("[data-goto-view]");
      if (targetBtn) {
        switchView(targetBtn.dataset.gotoView);
        return;
      }
      if (e.target.closest("[data-retry-cameras]")) {
        scanNearbyCameras();
      }
    });

    $("sidebarToggle")?.addEventListener("click", () => {
      $("appShell")?.classList.toggle("sidebar-collapsed");
      setTimeout(() => map?.invalidateSize(), 240);
    });
    $("mobileMenuBtn")?.addEventListener("click", () => $("appShell")?.classList.toggle("mobile-nav-open"));
    $("sidebarBackdrop")?.addEventListener("click", () => $("appShell")?.classList.remove("mobile-nav-open"));

    $("topLocationChip")?.addEventListener("click", () => switchView("live-traffic"));
    $("overviewSelectLocBtn")?.addEventListener("click", () => switchView("live-traffic"));
    $("overviewRefreshBtn")?.addEventListener("click", () => {
      checkBackend();
      loadLatestVideo(true);
      if (state.location) loadTraffic();
    });
    $("retryConnectionBtn")?.addEventListener("click", () => {
      checkBackend();
      loadLatestVideo(true);
    });
    $("overviewExportBtn")?.addEventListener("click", () => {
      const report = {
        project: "TRAFFIQ-AI",
        exported_at: new Date().toISOString(),
        location: state.location,
        traffic: state.traffic,
        history_count: state.history.length,
        forecast: state.forecast,
        video_analysis: state.video
      };
      const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "traffiq_ai_report.json";
      a.click();
      URL.revokeObjectURL(url);
    });

    // Global command search (Ctrl+K / Enter jumps to Live Traffic & searches AP)
    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        $("globalSearchInput")?.focus();
      }
    });
    $("globalSearchInput")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const q = e.target.value.trim();
        if (!q) return;
        switchView("live-traffic");
        if ($("placeSearch")) $("placeSearch").value = q;
        searchPlaces(q);
      }
    });

    // Activity chart mode toggle
    $("activityModeTimeline")?.addEventListener("click", () => {
      state.activityMode = "timeline";
      $("activityModeTimeline")?.classList.add("active-toggle");
      $("activityModeSpeed")?.classList.remove("active-toggle");
      renderOverviewActivityChart();
    });
    $("activityModeSpeed")?.addEventListener("click", () => {
      state.activityMode = "speed";
      $("activityModeSpeed")?.classList.add("active-toggle");
      $("activityModeTimeline")?.classList.remove("active-toggle");
      renderOverviewActivityChart();
    });

    // Notification popover
    $("notifBellBtn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      $("notifPopover")?.classList.toggle("hidden");
    });
    document.addEventListener("click", (e) => {
      const pop = $("notifPopover");
      if (pop && !pop.classList.contains("hidden") && !e.target.closest(".notif-wrapper")) {
        pop.classList.add("hidden");
      }
    });
    $("openAlertsFromBell")?.addEventListener("click", () => {
      $("notifPopover")?.classList.add("hidden");
      switchView("traffic-alerts");
    });

    // Live Map controls
    document.querySelectorAll(".tile-opt").forEach((btn) => {
      btn.addEventListener("click", () => applyTileLayer(btn.dataset.tile));
    });
    $("searchButton")?.addEventListener("click", () => searchPlaces());
    $("placeSearch")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") searchPlaces();
    });
    document.querySelectorAll(".preset-chip[data-preset-query]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const q = btn.dataset.presetQuery || "";
        if ($("placeSearch")) $("placeSearch").value = q;
        searchPlaces(q);
      });
    });
    $("refreshTrafficBtn")?.addEventListener("click", loadTraffic);
    $("analyticsRefreshBtn")?.addEventListener("click", loadTraffic);
    $("findNearbyCamerasBtn")?.addEventListener("click", () => {
      scanNearbyCameras();
      switchView("monitoring-locations");
    });
    $("scanCamerasBtn")?.addEventListener("click", scanNearbyCameras);
    $("currentLocationButton")?.addEventListener("click", () => {
      if (!navigator.geolocation) {
        showBanner("locationMessage", "Browser geolocation unavailable.", "error");
        return;
      }
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          const { latitude: lat, longitude: lon } = pos.coords;
          if (!insideAP(lat, lon)) {
            showBanner("locationMessage", "Device GPS is outside Andhra Pradesh bounds. Search an AP city instead.", "warn");
            return;
          }
          const name = await reverseGeocode(lat, lon);
          selectLocation(lat, lon, name);
        },
        () => showBanner("locationMessage", "Location permission denied or unavailable.", "warn")
      );
    });

    // Vehicle Detection upload
    $("videoFile")?.addEventListener("change", (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      state.videoFile = f;
      $("videoSelected")?.classList.remove("hidden");
      setText("videoFilename", f.name);
      setText("videoFilesize", `${(f.size / 1048576).toFixed(2)} MB`);
      $("analyzeVideoButton").disabled = false;
      if (state.videoPreviewUrl) URL.revokeObjectURL(state.videoPreviewUrl);
      state.videoPreviewUrl = URL.createObjectURL(f);
      const pv = $("videoPreview");
      if (pv) {
        pv.src = state.videoPreviewUrl;
        pv.classList.remove("hidden");
      }
      $("annotatedPlayerWrap")?.classList.add("hidden");
      showBanner("videoMessage", `Selected "${f.name}". Ready to upload and run YOLO.`);
    });
    $("removeVideoBtn")?.addEventListener("click", () => {
      state.videoFile = null;
      if ($("videoFile")) $("videoFile").value = "";
      $("videoSelected")?.classList.add("hidden");
      $("videoPreview")?.classList.add("hidden");
      $("analyzeVideoButton").disabled = true;
      showBanner("videoMessage", "No video selected.");
    });
    $("analyzeVideoButton")?.addEventListener("click", uploadAndAnalyzeVideo);
    $("refreshVideoBtn")?.addEventListener("click", () => loadLatestVideo(false));
    $("toggleSourceVideoBtn")?.addEventListener("click", () => {
      if (!state.videoPreviewUrl) return;
      state.showingOriginalPreview = !state.showingOriginalPreview;
      $("annotatedVideo")?.classList.toggle("hidden", state.showingOriginalPreview);
      $("videoPreview")?.classList.toggle("hidden", !state.showingOriginalPreview);
      setText("toggleSourceVideoBtn", state.showingOriginalPreview ? "View YOLO Feed" : "View Original");
    });
    const activePlayer = () => (state.showingOriginalPreview ? $("videoPreview") : $("annotatedVideo"));
    $("stepBackVideoBtn")?.addEventListener("click", () => {
      const v = activePlayer();
      if (v) {
        v.pause();
        v.currentTime = Math.max(0, (v.currentTime || 0) - 0.5);
      }
    });
    $("stepForwardVideoBtn")?.addEventListener("click", () => {
      const v = activePlayer();
      if (v) {
        v.pause();
        v.currentTime = Math.min(v.duration || 9999, (v.currentTime || 0) + 0.5);
      }
    });
    $("playPauseVideoBtn")?.addEventListener("click", () => {
      const v = activePlayer();
      if (!v) return;
      if (v.paused) v.play().catch(() => {});
      else v.pause();
    });

    // Settings
    if ($("settingsApiUrl")) $("settingsApiUrl").value = API_BASE;
    $("saveSettingsBtn")?.addEventListener("click", () => {
      const val = ($("settingsApiUrl")?.value || "").trim().replace(/\/+$/, "");
      if (val) localStorage.setItem(API_OVERRIDE_KEY, val);
      else localStorage.removeItem(API_OVERRIDE_KEY);
      API_BASE = resolveApiBase();
      showBanner("settingsStatusBanner", `Backend URL updated to ${API_BASE}. Reconnecting…`);
      checkBackend();
    });
    $("resetSettingsBtn")?.addEventListener("click", () => {
      localStorage.removeItem(API_OVERRIDE_KEY);
      API_BASE = resolveApiBase();
      if ($("settingsApiUrl")) $("settingsApiUrl").value = API_BASE;
      showBanner("settingsStatusBanner", `Reset to default backend URL (${API_BASE}).`);
      checkBackend();
    });
    $("clearSessionDataBtn")?.addEventListener("click", () => {
      localStorage.removeItem(STORAGE_KEY);
      window.location.reload();
    });

    // Auth / Profile / Logout
    $("topProfileBtn")?.addEventListener("click", () => switchView("profile"));
    $("logoutNavBtn")?.addEventListener("click", () => {
      state.auth.signedIn = false;
      persistAuth();
      $("authScreen")?.classList.remove("hidden");
    });
    $("openAuthFromProfileBtn")?.addEventListener("click", () => $("authScreen")?.classList.remove("hidden"));
    $("guestContinueBtn")?.addEventListener("click", () => {
      state.auth.signedIn = true;
      persistAuth();
      $("authScreen")?.classList.add("hidden");
    });
    $("togglePasswordBtn")?.addEventListener("click", () => {
      const inp = $("authPassword");
      if (!inp) return;
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      setText("togglePasswordBtn", show ? "Hide" : "Show");
    });
    $("toggleAuthModeBtn")?.addEventListener("click", () => {
      state.isRegisterMode = !state.isRegisterMode;
      $("authNameGroup")?.classList.toggle("hidden", !state.isRegisterMode);
      setText("authHeading", state.isRegisterMode ? "Create workspace account" : "Sign in to workspace");
      setText("authSubmitBtn", state.isRegisterMode ? "Create Account" : "Sign In to TRAFFIQ-AI");
      setText("toggleAuthModeBtn", state.isRegisterMode ? "Back to sign in" : "Create account");
    });
    $("authForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const email = ($("authEmail")?.value || "").trim();
      const name = ($("authName")?.value || "").trim() || email.split("@")[0] || "Operator";
      state.auth = { signedIn: true, name, email };
      persistAuth();
      syncAuthUI();
      $("authScreen")?.classList.add("hidden");
    });
  }

  async function init() {
    initMap();
    bindEvents();
    syncAuthUI();
    switchView(state.activeView);
    if (state.video) renderVideoAnalysis(state.video);
    if (state.traffic || state.history.length || state.forecast) renderTrafficPages();
    renderRoadTrafficConditions();
    renderSmartSignalTiming();
    renderCamerasView();
    renderOverview();
    await checkBackend();
    if (state.backend.healthy) {
      loadLatestVideo(true);
    }
    setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      checkBackend();
    }, 60000);
  }

  init();
})();
