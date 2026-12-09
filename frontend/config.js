// Centralized runtime API base configuration.
// Uses local FastAPI automatically during local development and the live Render backend in production.
(function () {
  var host = window.location.hostname;
  var isLocal = host === "127.0.0.1" || host === "localhost" || window.location.protocol === "file:";
  window.NEXUS_API_BASE = window.NEXUS_API_BASE || (isLocal ? "" : "https://nexus-ai-traffic-intelligence.onrender.com");
})();
