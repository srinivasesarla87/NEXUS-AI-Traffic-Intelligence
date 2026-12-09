
"""
NEXUS AI - Integrated vehicle detection + road-wise signal timing simulation.
This is a separate runner; it does not modify vehicle_detection.py.
"""

import gc
import json
import os
from urllib.request import Request, urlopen
from urllib.error import URLError, HTTPError
from pathlib import Path
from math import floor

import cv2
import numpy as np
from ultralytics import YOLO


BACKEND_DIR = Path(__file__).resolve().parent
PROJECT_DIR = BACKEND_DIR.parent

MODEL_PATH = PROJECT_DIR / "models" / "vehicle_detection_best.pt"
NEW_MODEL_PATH = PROJECT_DIR / "models" / "best_vehicle_model.pt"


def resolve_active_model_path() -> tuple[Path, str]:
    """Select active vehicle YOLO weights while preserving the original checkpoint."""
    override = os.getenv("YOLO_MODEL_PATH", "").strip()
    if override:
        custom_path = Path(override)
        if custom_path.exists():
            return custom_path, f"custom-{custom_path.stem}"
    use_new = os.getenv("USE_NEW_VEHICLE_MODEL", "").strip().lower() == "true"
    if use_new and NEW_MODEL_PATH.exists():
        return NEW_MODEL_PATH, f"retrained-{NEW_MODEL_PATH.stem}"
    return MODEL_PATH, f"baseline-{MODEL_PATH.stem}"

VIDEO_PATH = (
    PROJECT_DIR / "results" / "vehicle_tracking"
    / "19166359-uhd_3840_2160_24fps.avi"
)

CONFIDENCE = 0.15
IMAGE_SIZE = 1920

VEHICLE_CLASSES = {
    "bicycle",
    "bus",
    "car",
    "motorcycle",
    "truck"
}


# Provisional road zones (normalized coordinates).
ZONE_POLYGONS = {
    "Road A - Left approach": [
        (0.00, 0.47), (0.18, 0.51), (0.40, 0.57),
        (0.62, 0.63), (0.76, 0.66), (0.79, 0.71),
        (0.63, 0.69), (0.40, 0.63), (0.18, 0.58),
        (0.00, 0.55),
    ],

    "Road B - Right approach": [
        (0.78, 0.66), (0.84, 0.68), (1.00, 0.73),
        (1.00, 0.84), (0.86, 0.78), (0.76, 0.73),
    ],

    "Road C - North approach": [
        (0.77, 0.00), (0.86, 0.00), (0.84, 0.36),
        (0.83, 0.49), (0.82, 0.58), (0.78, 0.65),
        (0.74, 0.63), (0.77, 0.54), (0.78, 0.40),
    ],
}


# Signal simulation settings.
# These timings are simulated, not field-ready traffic control.
CYCLE_SECONDS = 90
CLEARANCE_SECONDS = 15
MIN_GREEN_SECONDS = 10
MAX_GREEN_SECONDS = 60


def density_label(avg_count):
    if avg_count <= 5:
        return "LOW"
    if avg_count <= 15:
        return "MODERATE"
    return "HIGH"


def suggest_green_times(demand):
    roads = list(demand)
    green_budget = CYCLE_SECONDS - CLEARANCE_SECONDS

    if not roads or green_budget < len(roads) * MIN_GREEN_SECONDS:
        raise ValueError("Invalid roads or cycle settings.")

    greens = {
        road: MIN_GREEN_SECONDS
        for road in roads
    }

    remaining = green_budget - sum(greens.values())

    total = sum(max(0.0, value) for value in demand.values())

    if total == 0:
        weights = {
            road: 1 / len(roads)
            for road in roads
        }
    else:
        weights = {
            road: max(0.0, demand[road]) / total
            for road in roads
        }

    raw = {
        road: remaining * weights[road]
        for road in roads
    }

    whole = {
        road: floor(raw[road])
        for road in roads
    }

    for road in roads:
        greens[road] += whole[road]

    leftover = green_budget - sum(greens.values())

    for road in sorted(
        roads,
        key=lambda road: raw[road] - whole[road],
        reverse=True
    )[:leftover]:
        greens[road] += 1

    for road in roads:
        greens[road] = min(
            greens[road],
            MAX_GREEN_SECONDS
        )

    remaining = green_budget - sum(greens.values())

    while remaining > 0:
        eligible = [
            road for road in roads
            if greens[road] < MAX_GREEN_SECONDS
        ]

        if not eligible:
            break

        chosen = max(
            eligible,
            key=lambda road: demand[road]
        )

        greens[chosen] += 1
        remaining -= 1

    return greens


def upload_analysis(payload):
    url = "http://127.0.0.1:8000/api/vehicle-analysis"

    request = Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json"
        },
        method="POST"
    )

    try:
        with urlopen(request, timeout=15) as response:
            result = json.loads(
                response.read().decode("utf-8")
            )

            print("\nDashboard upload successful!")
            print("Backend response:", result)

    except HTTPError as error:
        print(f"\nUpload failed: HTTP {error.code}")
        print(
            error.read().decode(
                "utf-8",
                errors="replace"
            )
        )

    except URLError as error:
        print("\nCannot connect to backend.")
        print("Make sure FastAPI is running on port 8000.")
        print(error)


UPLOAD_CONFIDENCE = 0.22
UPLOAD_HIGH_CONFIDENCE = 0.28
UPLOAD_IOU = 0.45
DEFAULT_LINE_Y_RATIO = 0.58

# BGR box colors per vehicle class for clear visual distinction on annotated video.
CLASS_BOX_COLORS = {
    "car": (246, 120, 54),         # blue-indigo
    "motorcycle": (80, 180, 255),  # amber-orange
    "bus": (232, 197, 54),         # cyan
    "truck": (255, 140, 155),      # purple-pink
    "bicycle": (160, 214, 57),     # green
}


def parse_positive_int_env(name: str, default: int, minimum: int = 1) -> int:
    """Parse an integer environment override with a safe minimum fallback."""
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        return max(minimum, int(raw))
    except ValueError:
        return default


def parse_float_env(name: str, default: float, minimum: float = 0.01, maximum: float = 1.0) -> float:
    """Parse a bounded float environment override with a safe fallback."""
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
        return max(minimum, min(maximum, value))
    except ValueError:
        return default


def _box_iou(box_a: tuple[int, int, int, int], box_b: tuple[int, int, int, int]) -> float:
    """Compute intersection-over-union between two xyxy bounding boxes."""
    x1 = max(box_a[0], box_b[0])
    y1 = max(box_a[1], box_b[1])
    x2 = min(box_a[2], box_b[2])
    y2 = min(box_a[3], box_b[3])
    inter_w = max(0, x2 - x1)
    inter_h = max(0, y2 - y1)
    inter = inter_w * inter_h
    if inter <= 0:
        return 0.0
    area_a = max(0, box_a[2] - box_a[0]) * max(0, box_a[3] - box_a[1])
    area_b = max(0, box_b[2] - box_b[0]) * max(0, box_b[3] - box_b[1])
    union = area_a + area_b - inter
    return inter / union if union > 0 else 0.0


def _deduplicate_detections(
    detections: list[tuple[int, int, int, int, float, str]],
    iou_thresh: float = 0.60,
) -> tuple[list[tuple[int, int, int, int, float, str]], int]:
    """Suppress duplicate overlapping boxes across all classes, keeping highest confidence."""
    ordered = sorted(detections, key=lambda d: d[4], reverse=True)
    kept: list[tuple[int, int, int, int, float, str]] = []
    suppressed = 0
    for cand in ordered:
        cbox = cand[:4]
        if any(_box_iou(cbox, k[:4]) >= iou_thresh for k in kept):
            suppressed += 1
            continue
        kept.append(cand)
    return kept, suppressed


class _KalmanByteTrackManager:
    """Two-stage motion-predicted ByteTrack-style tracker with confirmation and counting line."""

    def __init__(
        self,
        high_conf: float = UPLOAD_HIGH_CONFIDENCE,
        min_hits: int = 2,
        max_age: int = 6,
        unconfirmed_max_age: int = 2,
        max_center_dist: float = 95.0,
        line_y: float = 200.0,
    ) -> None:
        self.high_conf = high_conf
        self.min_hits = max(1, int(min_hits))
        self.max_age = max(1, int(max_age))
        self.unconfirmed_max_age = max(1, int(unconfirmed_max_age))
        self.max_center_dist = max(25.0, float(max_center_dist))
        self.line_y = float(line_y)
        self._next_id = 1
        self._tracks: dict[int, dict] = {}
        self.confirmed_labels: dict[int, str] = {}
        self.passed_ids: set[int] = set()
        self.direction_counts: dict[str, int] = {"inbound": 0, "outbound": 0}
        self.unconfirmed_filtered: int = 0

    @staticmethod
    def _center_size(box: tuple[int, int, int, int]) -> tuple[float, float, float, float]:
        w = max(1.0, float(box[2] - box[0]))
        h = max(1.0, float(box[3] - box[1]))
        return box[0] + w / 2.0, box[1] + h / 2.0, w, h

    def _predict_box(self, st: dict) -> tuple[int, int, int, int]:
        px = st["cx"] + st["vx"]
        py = st["cy"] + st["vy"]
        hw = st["w"] / 2.0
        hh = st["h"] / 2.0
        return int(px - hw), int(py - hh), int(px + hw), int(py + hh)

    def _match_stage(
        self,
        det_indices: list[int],
        detections: list[tuple[int, int, int, int, float, str]],
        track_ids: list[int],
        dist_limit: float,
    ) -> tuple[dict[int, int], set[int]]:
        if not det_indices or not track_ids:
            return {}, set()

        candidates: list[tuple[float, int, int]] = []
        for det_idx in det_indices:
            det_box = detections[det_idx][:4]
            det_lbl = detections[det_idx][5]
            dcx, dcy, _, _ = self._center_size(det_box)
            for tid in track_ids:
                st = self._tracks[tid]
                pbox = self._predict_box(st)
                pcx = st["cx"] + st["vx"]
                pcy = st["cy"] + st["vy"]
                dist = ((dcx - pcx) ** 2 + (dcy - pcy) ** 2) ** 0.5
                iou = _box_iou(det_box, pbox)
                if iou < 0.10 and dist > dist_limit:
                    continue
                dist_score = max(0.0, 1.0 - dist / dist_limit)
                score = iou * 2.0 + dist_score + (0.08 if st["label"] == det_lbl else 0.0)
                candidates.append((score, det_idx, tid))

        candidates.sort(key=lambda item: item[0], reverse=True)
        assigned: dict[int, int] = {}
        used_tracks: set[int] = set()
        for _score, det_idx, tid in candidates:
            if det_idx in assigned or tid in used_tracks:
                continue
            assigned[det_idx] = tid
            used_tracks.add(tid)
        return assigned, used_tracks

    def _check_line_crossing(self, tid: int, st: dict, curr_cy: float) -> None:
        if not st["confirmed"] or st["counted_dirs"]:
            return
        anchor_y = st["last_counted_y"]
        if anchor_y < self.line_y <= curr_cy:
            st["counted_dirs"].add("inbound")
            self.direction_counts["inbound"] += 1
            self.passed_ids.add(tid)
            st["last_counted_y"] = curr_cy
        elif anchor_y > self.line_y >= curr_cy:
            st["counted_dirs"].add("outbound")
            self.direction_counts["outbound"] += 1
            self.passed_ids.add(tid)
            st["last_counted_y"] = curr_cy

    def confirmed_active_count(self) -> int:
        """Return confirmed tracks active on the latest frame or within 1-frame occlusion grace."""
        return sum(1 for st in self._tracks.values() if st["confirmed"] and st["age"] <= 1)

    def update(self, detections: list[tuple[int, int, int, int, float, str]]) -> list[tuple[int, bool, str]]:
        """Update tracker state and return [(track_id, confirmed, best_label)] matching detections."""
        high_indices = [i for i, d in enumerate(detections) if d[4] >= self.high_conf]
        low_indices = [i for i, d in enumerate(detections) if d[4] < self.high_conf]
        all_tids = list(self._tracks.keys())

        # Stage 1: match high-confidence detections with motion prediction.
        assigned_high, used_tids = self._match_stage(high_indices, detections, all_tids, self.max_center_dist)

        # Stage 2 (ByteTrack): match lower-confidence detections only to unmatched tracks (occlusion recovery).
        rem_tids = [tid for tid in all_tids if tid not in used_tids]
        assigned_low, used_low_tids = self._match_stage(low_indices, detections, rem_tids, self.max_center_dist * 0.85)
        used_tids.update(used_low_tids)

        assigned_all = {**assigned_high, **assigned_low}

        # Age unmatched tracks and prune expired candidates / exited confirmed tracks.
        for tid in all_tids:
            if tid not in used_tids:
                st = self._tracks[tid]
                st["age"] += 1
                st["cx"] += st["vx"] * 0.5
                st["cy"] += st["vy"] * 0.5
                limit = self.max_age if st["confirmed"] else self.unconfirmed_max_age
                if st["age"] > limit:
                    if not st["confirmed"]:
                        self.unconfirmed_filtered += 1
                    del self._tracks[tid]

        out_meta: list[tuple[int, bool, str]] = [(-1, False, "")] * len(detections)

        for det_idx, (x1, y1, x2, y2, conf_val, label) in enumerate(detections):
            cx, cy, w, h = self._center_size((x1, y1, x2, y2))
            tid = assigned_all.get(det_idx)
            if tid is not None:
                st = self._tracks[tid]
                dx = cx - st["cx"]
                dy = cy - st["cy"]
                st["vx"] = 0.65 * st["vx"] + 0.35 * dx
                st["vy"] = 0.65 * st["vy"] + 0.35 * dy
                st["cx"] = cx
                st["cy"] = cy
                st["w"] = 0.7 * st["w"] + 0.3 * w
                st["h"] = 0.7 * st["h"] + 0.3 * h
                st["age"] = 0
                st["hits"] += 1
                if conf_val >= st["best_conf"]:
                    st["best_conf"] = conf_val
                    st["label"] = label
                if not st["confirmed"] and st["hits"] >= self.min_hits:
                    st["confirmed"] = True
                if st["confirmed"]:
                    self.confirmed_labels[tid] = st["label"]
                self._check_line_crossing(tid, st, cy)
                out_meta[det_idx] = (tid, st["confirmed"], st["label"])
            elif conf_val >= self.high_conf:
                tid = self._next_id
                self._next_id += 1
                confirmed = self.min_hits <= 1
                self._tracks[tid] = {
                    "cx": cx,
                    "cy": cy,
                    "w": w,
                    "h": h,
                    "vx": 0.0,
                    "vy": 0.0,
                    "label": label,
                    "best_conf": conf_val,
                    "hits": 1,
                    "age": 0,
                    "confirmed": confirmed,
                    "last_counted_y": cy,
                    "counted_dirs": set(),
                }
                if confirmed:
                    self.confirmed_labels[tid] = label
                out_meta[det_idx] = (tid, confirmed, label)
            else:
                self.unconfirmed_filtered += 1
                out_meta[det_idx] = (0, False, label)

        return out_meta


def analyze_video_file(
    video_path: Path,
    video_name: str | None = None,
    model: YOLO | None = None,
    source: str = "uploaded_video",
    max_sampled_frames: int = 48,
    annotated_output_path: Path | None = None,
) -> dict:
    """Run headless YOLO detection, anti-duplicate filtering, ByteTrack-style tracking, and line counting."""
    active_model_path, model_version = resolve_active_model_path()
    if model is None and not active_model_path.exists():
        raise FileNotFoundError(f"Model missing: {active_model_path}")

    target_path = Path(video_path)
    if not target_path.exists():
        raise FileNotFoundError(f"Video missing: {target_path}")

    yolo_model = model if model is not None else YOLO(str(active_model_path))
    yolo_model.predictor = None

    cap = cv2.VideoCapture(str(target_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video: {target_path}")

    writer = None
    try:
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        src_fps = float(cap.get(cv2.CAP_PROP_FPS) or 24.0)
        if src_fps <= 0 or src_fps > 120:
            src_fps = 24.0
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 0

        if width <= 0 or height <= 0:
            raise RuntimeError("Video has invalid frame dimensions.")

        sampled_frame_limit = max(1, int(max_sampled_frames))
        # Cap stride to keep temporal motion predictable for Kalman/ByteTrack association.
        raw_stride = (
            max(1, total_frames // sampled_frame_limit)
            if total_frames > sampled_frame_limit
            else 1
        )
        stride = min(raw_stride, 6) if total_frames > 0 else 2
        infer_size = parse_positive_int_env(
            "YOLO_UPLOAD_IMGSZ",
            min(IMAGE_SIZE, 1280),
            minimum=320,
        )
        upload_conf = parse_float_env("YOLO_UPLOAD_CONF", UPLOAD_CONFIDENCE, minimum=0.05, maximum=0.95)
        high_conf = parse_float_env("TRACK_HIGH_CONF", max(upload_conf, UPLOAD_HIGH_CONFIDENCE), minimum=upload_conf, maximum=0.95)
        upload_iou = parse_float_env("YOLO_UPLOAD_IOU", UPLOAD_IOU, minimum=0.10, maximum=0.95)
        agnostic_nms = os.getenv("YOLO_AGNOSTIC_NMS", "true").strip().lower() != "false"
        line_y_ratio = parse_float_env("COUNTING_LINE_Y_RATIO", DEFAULT_LINE_Y_RATIO, minimum=0.15, maximum=0.88)
        min_hits = parse_positive_int_env("TRACK_MIN_HITS", 2, minimum=1)
        if total_frames in (1, 2):
            min_hits = 1

        max_out_width = parse_positive_int_env(
            "UPLOAD_ANNOTATED_MAX_WIDTH",
            960,
            minimum=160,
        )
        out_w, out_h = width, height
        if out_w > max_out_width:
            scale = float(max_out_width) / out_w
            out_w = max_out_width
            out_h = max(2, int(round(height * scale)))
        out_w -= out_w % 2
        out_h -= out_h % 2

        proc_max_w = max(infer_size, out_w)
        proc_w, proc_h = width, height
        if proc_w > proc_max_w:
            proc_scale = float(proc_max_w) / proc_w
            proc_w = proc_max_w
            proc_h = max(2, int(round(height * proc_scale)))
        proc_w -= proc_w % 2
        proc_h -= proc_h % 2

        if annotated_output_path is not None:
            annotated_output_path = Path(annotated_output_path)
            annotated_output_path.parent.mkdir(parents=True, exist_ok=True)
            out_fps = max(1.0, min(30.0, src_fps / stride))
            writer = cv2.VideoWriter(
                str(annotated_output_path),
                cv2.VideoWriter_fourcc(*"VP80"),
                out_fps,
                (out_w, out_h),
            )
            if not writer.isOpened():
                writer.release()
                writer = None

        min_box_w = max(8, int(round(proc_w * 0.012)))
        min_box_h = max(8, int(round(proc_h * 0.015)))
        min_box_area = max(90, int(round(proc_w * proc_h * 0.00035)))
        proc_diag = float((proc_w ** 2 + proc_h ** 2) ** 0.5)
        max_track_dist = max(45.0, proc_diag * 0.14 * min(3.5, max(1.0, stride / 2.0)))
        line_y_proc = proc_h * line_y_ratio
        line_y_out = int(round(out_h * line_y_ratio))

        class_counts: dict[str, int] = {}
        tracker = _KalmanByteTrackManager(
            high_conf=high_conf,
            min_hits=min_hits,
            max_age=6,
            unconfirmed_max_age=2,
            max_center_dist=max_track_dist,
            line_y=line_y_proc,
        )
        frame_timeline: list[dict] = []
        total_detections = 0
        duplicate_boxes_suppressed = 0
        max_in_frame = 0
        last_visible_count = 0
        frames_processed = 0
        frame_idx = 0

        while True:
            if frames_processed >= sampled_frame_limit:
                break

            if frame_idx % stride != 0:
                if not cap.grab():
                    break
                frame_idx += 1
                continue

            ok, frame = cap.read()
            if not ok:
                break

            if (proc_w, proc_h) != (width, height):
                # Downscale oversized (e.g. 4K) frames before YOLO/copy to keep RSS below 512 MB.
                frame = cv2.resize(frame, (proc_w, proc_h), interpolation=cv2.INTER_LINEAR)

            frame_idx += 1
            frames_processed += 1

            results = yolo_model.predict(
                frame,
                imgsz=infer_size,
                conf=upload_conf,
                iou=upload_iou,
                agnostic_nms=agnostic_nms,
                max_det=150,
                verbose=False,
            )

            raw_detections: list[tuple[int, int, int, int, float, str]] = []
            for result in results:
                if result.boxes is None:
                    continue

                for box in result.boxes:
                    class_id = int(box.cls[0])
                    if isinstance(yolo_model.names, dict):
                        raw_name = yolo_model.names.get(class_id)
                    elif 0 <= class_id < len(yolo_model.names):
                        raw_name = yolo_model.names[class_id]
                    else:
                        raw_name = None

                    if not raw_name:
                        continue

                    label = str(raw_name).strip().lower()
                    if label not in VEHICLE_CLASSES:
                        continue

                    x1, y1, x2, y2 = map(int, box.xyxy[0].tolist())
                    bw = x2 - x1
                    bh = y2 - y1
                    if bw < min_box_w or bh < min_box_h or (bw * bh) < min_box_area:
                        continue
                    conf_val = float(box.conf[0])
                    raw_detections.append((x1, y1, x2, y2, conf_val, label))

            del results
            frame_detections_list, suppressed_here = _deduplicate_detections(raw_detections, iou_thresh=0.60)
            duplicate_boxes_suppressed += suppressed_here

            track_meta = tracker.update(frame_detections_list)
            frame_detections = len(frame_detections_list)
            last_visible_count = frame_detections

            if writer is not None:
                # Downscale before copying/drawing so full-resolution buffers are never duplicated.
                annotated = (
                    cv2.resize(frame, (out_w, out_h), interpolation=cv2.INTER_AREA)
                    if (out_w, out_h) != (proc_w, proc_h)
                    else frame.copy()
                )
            else:
                annotated = None
            del frame

            scale_x = out_w / proc_w
            scale_y = out_h / proc_h
            box_thickness = max(2, out_w // 480)
            label_thickness = 1 if out_w <= 720 else 2
            font_scale = max(0.45, out_w / 1400.0)

            if annotated is not None:
                cv2.line(annotated, (0, line_y_out), (out_w, line_y_out), (255, 217, 0), 2)
                cv2.putText(
                    annotated,
                    f"COUNT LINE ({int(line_y_ratio * 100)}%)",
                    (12, max(16, line_y_out - 6)),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    font_scale,
                    (255, 217, 0),
                    label_thickness,
                    cv2.LINE_AA,
                )

            for (x1, y1, x2, y2, conf_val, _raw_label), (track_id, confirmed, stable_label) in zip(frame_detections_list, track_meta):
                total_detections += 1
                class_counts[stable_label] = class_counts.get(stable_label, 0) + 1

                if annotated is not None:
                    dx1 = max(0, min(out_w - 1, int(round(x1 * scale_x))))
                    dy1 = max(0, min(out_h - 1, int(round(y1 * scale_y))))
                    dx2 = max(0, min(out_w - 1, int(round(x2 * scale_x))))
                    dy2 = max(0, min(out_h - 1, int(round(y2 * scale_y))))
                    color = CLASS_BOX_COLORS.get(stable_label, (246, 120, 54))
                    cv2.rectangle(annotated, (dx1, dy1), (dx2, dy2), color, box_thickness)

                    id_prefix = f"#{track_id} " if track_id > 0 and confirmed else ""
                    tag = f"{id_prefix}{stable_label} {conf_val:.2f}"
                    (tw, th), baseline = cv2.getTextSize(
                        tag, cv2.FONT_HERSHEY_SIMPLEX, font_scale, label_thickness
                    )
                    text_y = max(dy1, th + 8)
                    cv2.rectangle(
                        annotated,
                        (dx1, text_y - th - 6),
                        (min(out_w - 1, dx1 + tw + 8), min(out_h - 1, text_y + baseline - 1)),
                        color,
                        -1,
                    )
                    cv2.putText(
                        annotated,
                        tag,
                        (dx1 + 4, text_y - 3),
                        cv2.FONT_HERSHEY_SIMPLEX,
                        font_scale,
                        (255, 255, 255),
                        label_thickness,
                        cv2.LINE_AA,
                    )

            if annotated is not None and writer is not None:
                hud = (
                    f"Visible: {frame_detections} | Active: {tracker.confirmed_active_count()} | "
                    f"Passed: {len(tracker.passed_ids)} "
                    f"(In:{tracker.direction_counts['inbound']} Out:{tracker.direction_counts['outbound']})"
                )
                hud_scale = max(0.50, out_w / 1200.0)
                (hw, hh), _ = cv2.getTextSize(hud, cv2.FONT_HERSHEY_SIMPLEX, hud_scale, label_thickness)
                cv2.rectangle(annotated, (10, 10), (min(out_w - 1, 22 + hw), 24 + hh), (15, 27, 45), -1)
                cv2.putText(
                    annotated,
                    hud,
                    (16, 18 + hh),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    hud_scale,
                    (232, 197, 54),
                    label_thickness,
                    cv2.LINE_AA,
                )
                writer.write(annotated)

            max_in_frame = max(max_in_frame, frame_detections)
            frame_timeline.append(
                {
                    "frame": frame_idx,
                    "time_seconds": round((frame_idx - 1) / src_fps, 2),
                    "count": frame_detections,
                }
            )
            del annotated
    finally:
        cap.release()
        if writer is not None:
            writer.release()
        gc.collect()

    if frames_processed == 0:
        raise RuntimeError("No video frames could be read from the uploaded file.")

    unique_class_counts: dict[str, int] = {}
    for cls_label in tracker.confirmed_labels.values():
        unique_class_counts[cls_label] = unique_class_counts.get(cls_label, 0) + 1

    avg_per_frame = total_detections / frames_processed
    estimated_green = min(CYCLE_SECONDS - CLEARANCE_SECONDS, MAX_GREEN_SECONDS)
    confirmed_count = len(tracker.confirmed_labels)
    confirmed_active_tracks = tracker.confirmed_active_count()
    passed_count = len(tracker.passed_ids)

    return {
        "source": source,
        "video_name": video_name or target_path.name,
        "model_version": model_version,
        "model_filename": active_model_path.name,
        "frames_processed": frames_processed,
        "total_video_frames": total_frames if total_frames > 0 else frames_processed,
        "frame_stride": stride,
        "confidence_threshold": upload_conf,
        "iou_threshold": upload_iou,
        "agnostic_nms": agnostic_nms,
        "counting_line_y_ratio": line_y_ratio,
        "current_visible_vehicles": last_visible_count,
        "average_visible_vehicles": round(avg_per_frame, 2),
        "peak_visible_vehicles": max_in_frame,
        "total_detections": total_detections,
        "confirmed_active_tracks": confirmed_active_tracks,
        "unique_vehicles": confirmed_count,
        "unique_confirmed_vehicles": confirmed_count,
        "unique_vehicles_passed": passed_count,
        "direction_counts": tracker.direction_counts,
        "duplicate_boxes_suppressed": duplicate_boxes_suppressed,
        "unconfirmed_filtered": tracker.unconfirmed_filtered,
        "unique_class_counts": unique_class_counts if tracker.confirmed_labels else class_counts,
        "class_counts": class_counts,
        "frame_timeline": frame_timeline,
        "annotated_video_ready": writer is not None,
        "road_segmentation_available": False,
        "scene_mode": "single_road_estimate",
        "cycle_seconds": CYCLE_SECONDS,
        "clearance_seconds": CLEARANCE_SECONDS,
        "roads": [
            {
                "road": "Uploaded video scene (single-road estimate)",
                "average_count": round(avg_per_frame, 2),
                "max_count": max_in_frame,
                "density": density_label(avg_per_frame),
                "green_seconds": estimated_green,
            }
        ],
    }


def run():
    if not MODEL_PATH.exists():
        raise FileNotFoundError(
            f"Model missing: {MODEL_PATH}"
        )

    if not VIDEO_PATH.exists():
        raise FileNotFoundError(
            f"Video missing: {VIDEO_PATH}"
        )

    model = YOLO(str(MODEL_PATH))

    cap = cv2.VideoCapture(str(VIDEO_PATH))

    if not cap.isOpened():
        raise RuntimeError(
            f"Could not open video: {VIDEO_PATH}"
        )

    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))

    zones = {
        name: np.array(
            [
                [int(x * width), int(y * height)]
                for x, y in points
            ],
            dtype=np.int32
        )
        for name, points in ZONE_POLYGONS.items()
    }

    sums = {
        name: 0
        for name in zones
    }

    maxima = {
        name: 0
        for name in zones
    }

    frames = 0

    print("NEXUS AI: detection -> road demand -> signal timing")
    print("Press Q in the video window to stop early.")

    while True:
        ok, frame = cap.read()

        if not ok:
            break

        frames += 1

        results = model.predict(
            frame,
            imgsz=IMAGE_SIZE,
            conf=CONFIDENCE,
            iou=0.50,
            verbose=False
        )

        counts = {
            name: 0
            for name in zones
        }

        for result in results:
            if result.boxes is None:
                continue

            for box in result.boxes:
                class_id = int(box.cls[0])
                label = str(model.names[class_id]).lower()

                if label not in VEHICLE_CLASSES:
                    continue

                x1, y1, x2, y2 = map(
                    int,
                    box.xyxy[0].tolist()
                )

                cx = (x1 + x2) // 2
                cy = (y1 + y2) // 2

                for road, polygon in zones.items():
                    inside = cv2.pointPolygonTest(
                        polygon,
                        (float(cx), float(cy)),
                        False
                    )

                    if inside >= 0:
                        counts[road] += 1
                        break

                cv2.rectangle(
                    frame,
                    (x1, y1),
                    (x2, y2),
                    (0, 255, 0),
                    2
                )

                cv2.putText(
                    frame,
                    label,
                    (x1, max(20, y1 - 6)),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.5,
                    (0, 255, 0),
                    2
                )

        for road, polygon in zones.items():
            cv2.polylines(
                frame,
                [polygon],
                True,
                (255, 0, 0),
                3
            )

            sums[road] += counts[road]
            maxima[road] = max(
                maxima[road],
                counts[road]
            )

        y = 45

        for road, count in counts.items():
            cv2.putText(
                frame,
                f"{road}: {count} | {density_label(count)}",
                (20, y),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.7,
                (0, 255, 255),
                2
            )

            y += 40

        display_frame = cv2.resize(
            frame,
            (1280, 720)
        )

        cv2.imshow(
            "NEXUS AI - Integrated pipeline",
            display_frame
        )

        if cv2.waitKey(1) & 0xFF == ord("q"):
            break

    cap.release()
    cv2.destroyAllWindows()

    if frames == 0:
        raise RuntimeError(
            "No video frames were processed."
        )

    averages = {
        road: sums[road] / frames
        for road in zones
    }

    green = suggest_green_times(averages)

    print("\n=== AUTOMATIC ROAD DEMAND ===")
    print(f"Frames processed: {frames}")

    for road in zones:
        print(
            f"{road}: avg {averages[road]:.2f} vehicles/frame; "
            f"max {maxima[road]}; "
            f"density {density_label(averages[road])}"
        )

    print("\n=== SIGNAL TIMING SIMULATION ===")
    print(
        f"Cycle: {CYCLE_SECONDS}s | "
        f"clearance: {CLEARANCE_SECONDS}s"
    )

    for road in zones:
        print(
            f"{road}: suggested green "
            f"{green[road]} seconds"
        )

    print(
        f"Total green: {sum(green.values())} seconds"
    )

    print(
        "Prototype only: validate detections, zone boundaries, "
        "and timing before real-world use."
    )

    # Prepare actual YOLO results for the dashboard.
    payload = {
        "source": "processed_video",
        "video_name": VIDEO_PATH.name,
        "frames_processed": frames,
        "cycle_seconds": CYCLE_SECONDS,
        "clearance_seconds": CLEARANCE_SECONDS,
        "roads": [
            {
                "road": road,
                "average_count": round(
                    averages[road],
                    2
                ),
                "max_count": maxima[road],
                "density": density_label(
                    averages[road]
                ),
                "green_seconds": green[road]
            }
            for road in zones
        ]
    }

    # Upload the completed analysis to FastAPI.
    upload_analysis(payload)


if __name__ == "__main__":
    run()
