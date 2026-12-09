"""
TRAFFIQ-AI - Nearby Public Traffic Cameras API
Queries global OpenStreetMap Overpass mirrors with exponential-backoff endpoint cooldowns,
strict JSON validation, safe URL filtering, and cached last-successful-search tracking.
"""

from __future__ import annotations

from datetime import datetime, timezone
import time
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Query

router = APIRouter(
    prefix="/api/cameras",
    tags=["Cameras"],
)

# Global public Overpass mirrors ordered by observed reliability and freshness.
# Regional mirrors (e.g. overpass.osm.ch) are excluded because they return 0 outside Europe.
OVERPASS_ENDPOINTS = (
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
)

WEBCAM_URL_KEYS = (
    "contact:webcam",
    "webcam",
    "url",
    "website",
    "contact:website",
)

_CACHE_TTL_SECONDS = 300.0
_BASE_COOLDOWN_SECONDS = 30.0
_MAX_COOLDOWN_SECONDS = 300.0

_CAMERA_CACHE: dict[tuple[float, float, int], tuple[float, dict]] = {}
_ENDPOINT_HEALTH: dict[str, dict] = {}
_LAST_SUCCESS_SEARCH: dict | None = None


def _is_valid_public_url(raw_url: str | None) -> str | None:
    """Validate that a camera URL is a clean http/https link without scripts or whitespace."""
    if not raw_url or not isinstance(raw_url, str):
        return None
    cleaned = raw_url.strip()
    try:
        parsed = urlparse(cleaned)
    except ValueError:
        return None
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        return None
    return cleaned


def _extract_camera_record(item: dict) -> dict | None:
    """Parse a single Overpass element into a verified camera dict, or None if invalid."""
    tags = item.get("tags") or {}
    lat = item.get("lat")
    lon = item.get("lon")
    if "center" in item and isinstance(item["center"], dict):
        lat = item["center"].get("lat", lat)
        lon = item["center"].get("lon", lon)

    if lat is None or lon is None:
        return None

    camera_url = None
    for key in WEBCAM_URL_KEYS:
        camera_url = _is_valid_public_url(tags.get(key))
        if camera_url:
            break

    if not camera_url:
        return None

    name = (
        tags.get("name")
        or tags.get("description")
        or tags.get("operator")
        or "Public webcam"
    )
    return {
        "name": str(name).strip(),
        "latitude": float(lat),
        "longitude": float(lon),
        "camera_url": camera_url,
        "source": "OpenStreetMap",
    }


def _build_overpass_query(latitude: float, longitude: float, radius: int) -> str:
    """Build a lightweight indexed Overpass QL query for public webcam tags."""
    return (
        f"[out:json][timeout:10];\n"
        f"(\n"
        f'  node(around:{radius},{latitude},{longitude})["contact:webcam"];\n'
        f'  way(around:{radius},{latitude},{longitude})["contact:webcam"];\n'
        f'  node(around:{radius},{latitude},{longitude})["webcam"];\n'
        f");\n"
        f"out center tags;"
    )


def _record_endpoint_failure(endpoint: str, reason: str, retry_after_header: str | None = None) -> float:
    """Apply exponential backoff cooldown to a failing Overpass endpoint."""
    now = time.monotonic()
    entry = _ENDPOINT_HEALTH.get(endpoint, {"failures": 0, "cooldown_until": 0.0, "last_error": ""})
    failures = int(entry["failures"]) + 1
    cooldown = min(_MAX_COOLDOWN_SECONDS, _BASE_COOLDOWN_SECONDS * (2 ** (failures - 1)))
    if retry_after_header and retry_after_header.strip().isdigit():
        cooldown = max(cooldown, min(_MAX_COOLDOWN_SECONDS, float(retry_after_header.strip())))
    _ENDPOINT_HEALTH[endpoint] = {
        "failures": failures,
        "cooldown_until": now + cooldown,
        "last_error": reason,
    }
    return cooldown


def _record_endpoint_success(endpoint: str) -> None:
    """Reset failure counter and cooldown after a verified JSON response."""
    _ENDPOINT_HEALTH[endpoint] = {"failures": 0, "cooldown_until": 0.0, "last_error": ""}


async def _fetch_overpass_json(query: str) -> tuple[dict | None, str | None, list[str], int]:
    """Query eligible Overpass endpoints sequentially, skipping mirrors in exponential cooldown."""
    headers = {
        "User-Agent": "TRAFFIQ-AI-Traffic-Intelligence/1.0",
        "Accept": "application/json",
    }
    failures: list[str] = []
    min_cooldown_remaining: list[float] = []
    eligible_endpoints: list[str] = []
    now = time.monotonic()

    for endpoint in OVERPASS_ENDPOINTS:
        host = urlparse(endpoint).netloc
        health = _ENDPOINT_HEALTH.get(endpoint)
        if health and health.get("cooldown_until", 0.0) > now:
            rem = max(1.0, health["cooldown_until"] - now)
            min_cooldown_remaining.append(rem)
            failures.append(f"{host}: cooldown ({int(round(rem))}s left)")
        else:
            eligible_endpoints.append(endpoint)

    if not eligible_endpoints:
        retry_after = int(round(min(min_cooldown_remaining))) if min_cooldown_remaining else int(_BASE_COOLDOWN_SECONDS)
        return None, None, failures, retry_after

    async with httpx.AsyncClient(timeout=12.0, follow_redirects=True) as client:
        for endpoint in eligible_endpoints:
            host = urlparse(endpoint).netloc

            try:
                response = await client.post(endpoint, data={"data": query}, headers=headers)
            except httpx.TimeoutException:
                cd = _record_endpoint_failure(endpoint, "timeout")
                min_cooldown_remaining.append(cd)
                failures.append(f"{host}: timeout (paused {int(cd)}s)")
                continue
            except httpx.RequestError as exc:
                reason = type(exc).__name__
                cd = _record_endpoint_failure(endpoint, reason)
                min_cooldown_remaining.append(cd)
                failures.append(f"{host}: {reason} (paused {int(cd)}s)")
                continue

            if response.status_code != 200:
                reason = f"HTTP {response.status_code}"
                cd = _record_endpoint_failure(endpoint, reason, response.headers.get("Retry-After"))
                min_cooldown_remaining.append(cd)
                failures.append(f"{host}: {reason} (paused {int(cd)}s)")
                continue

            content_type = (response.headers.get("content-type") or "").lower()
            try:
                payload = response.json()
            except ValueError:
                reason = f"non-JSON ({content_type or 'unknown'})"
                cd = _record_endpoint_failure(endpoint, reason)
                min_cooldown_remaining.append(cd)
                failures.append(f"{host}: {reason} (paused {int(cd)}s)")
                continue

            if not isinstance(payload, dict) or "elements" not in payload:
                reason = "missing elements"
                cd = _record_endpoint_failure(endpoint, reason)
                min_cooldown_remaining.append(cd)
                failures.append(f"{host}: {reason} (paused {int(cd)}s)")
                continue

            remark = str(payload.get("remark") or "")
            if "runtime error" in remark.lower() or "timed out" in remark.lower():
                reason = remark[:80]
                cd = _record_endpoint_failure(endpoint, reason)
                min_cooldown_remaining.append(cd)
                failures.append(f"{host}: {reason} (paused {int(cd)}s)")
                continue

            _record_endpoint_success(endpoint)
            return payload, endpoint, failures, 0

    retry_after = int(round(min(min_cooldown_remaining))) if min_cooldown_remaining else int(_BASE_COOLDOWN_SECONDS)
    return None, None, failures, retry_after


@router.get("/nearby")
async def find_nearby_cameras(
    latitude: float = Query(..., ge=-90, le=90),
    longitude: float = Query(..., ge=-180, le=180),
    radius: int = Query(5000, ge=100, le=25000),
):
    global _LAST_SUCCESS_SEARCH

    cache_key = (round(latitude, 3), round(longitude, 3), int(radius))
    now = time.monotonic()
    cached = _CAMERA_CACHE.get(cache_key)
    if cached and (now - cached[0]) < _CACHE_TTL_SECONDS:
        return {**cached[1], "cached": True}

    query = _build_overpass_query(latitude, longitude, radius)
    data, used_endpoint, failures, retry_after = await _fetch_overpass_json(query)

    if data is None:
        detail = "; ".join(failures[:3]) if failures else "No mirrors responded"
        print(f"CAMERA SEARCH UNAVAILABLE ({latitude}, {longitude}, r={radius}): {detail}")
        return {
            "status": "unavailable",
            "count": 0,
            "radius_meters": radius,
            "cameras": [],
            "overpass_endpoint": None,
            "retry_after_seconds": retry_after,
            "last_successful_search": _LAST_SUCCESS_SEARCH,
            "message": (
                f"Public OpenStreetMap Overpass mirrors temporarily unavailable ({detail}). "
                f"Retry in about {retry_after}s."
            ),
        }

    cameras: list[dict] = []
    seen_keys: set[tuple[float, float, str]] = set()
    for item in data.get("elements", []):
        cam = _extract_camera_record(item)
        if not cam:
            continue
        dedup_key = (round(cam["latitude"], 5), round(cam["longitude"], 5), cam["camera_url"])
        if dedup_key in seen_keys:
            continue
        seen_keys.add(dedup_key)
        cameras.append(cam)

    checked_at = datetime.now(timezone.utc).isoformat()
    endpoint_host = urlparse(used_endpoint).netloc if used_endpoint else None
    result = {
        "status": "success",
        "count": len(cameras),
        "latitude": round(latitude, 5),
        "longitude": round(longitude, 5),
        "radius_meters": radius,
        "cameras": cameras,
        "overpass_endpoint": endpoint_host,
        "checked_at": checked_at,
        "cached": False,
        "message": (
            f"Found {len(cameras)} public OpenStreetMap webcam(s) within {radius / 1000:.1f} km."
            if cameras
            else f"No public OpenStreetMap webcam entries exist within {radius / 1000:.1f} km of this location."
        ),
    }
    _CAMERA_CACHE[cache_key] = (now, result)
    _LAST_SUCCESS_SEARCH = {
        "latitude": result["latitude"],
        "longitude": result["longitude"],
        "radius_meters": radius,
        "count": len(cameras),
        "cameras": cameras,
        "overpass_endpoint": endpoint_host,
        "checked_at": checked_at,
    }
    return result
