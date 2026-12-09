"""
TRAFFIQ-AI - Phase 5 Old-vs-New Model & Video Ground-Truth Evaluation Script.
Evaluates two YOLO models on the same independent data.yaml split and/or manually counted videos.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from ultralytics import YOLO

BACKEND_DIR = Path(__file__).resolve().parent.parent / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from nexus_ai_pipeline import analyze_video_file  # noqa: E402


def evaluate_on_dataset(model_path: Path, data_yaml: Path, split: str = "test", imgsz: int = 640) -> dict:
    model = YOLO(str(model_path))
    metrics = model.val(
        data=str(data_yaml),
        split=split,
        imgsz=imgsz,
        conf=0.25,
        iou=0.45,
        agnostic_nms=True,
        verbose=False,
    )
    precision = float(metrics.box.mp)
    recall = float(metrics.box.mr)
    cm = metrics.confusion_matrix.matrix.tolist() if getattr(metrics, "confusion_matrix", None) is not None else None
    per_class_ap50 = {
        str(model.names[idx]): round(float(val), 4)
        for idx, val in enumerate(metrics.box.ap50)
    }
    return {
        "model": str(model_path),
        "split": split,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "false_positive_rate_approx": round(1.0 - precision, 4),
        "false_negative_rate": round(1.0 - recall, 4),
        "mAP50": round(float(metrics.box.map50), 4),
        "mAP50_95": round(float(metrics.box.map), 4),
        "per_class_ap50": per_class_ap50,
        "confusion_matrix": cm,
    }


def evaluate_on_video(model_path: Path, video_path: Path, ground_truth: int | None = None, max_frames: int = 60) -> dict:
    model = YOLO(str(model_path))
    res = analyze_video_file(
        video_path=video_path,
        video_name=video_path.name,
        model=model,
        max_sampled_frames=max_frames,
        annotated_output_path=None,
    )
    predicted_unique = res.get("unique_vehicles_passed") or res.get("unique_vehicles") or 0
    out = {
        "model": model_path.name,
        "video": video_path.name,
        "frames_processed": res["frames_processed"],
        "current_visible_vehicles": res.get("current_visible_vehicles"),
        "average_visible_vehicles": res.get("average_visible_vehicles"),
        "unique_confirmed_vehicles": res.get("unique_confirmed_vehicles"),
        "unique_vehicles_passed": res.get("unique_vehicles_passed"),
        "duplicate_boxes_suppressed": res.get("duplicate_boxes_suppressed", 0),
        "unconfirmed_filtered": res.get("unconfirmed_filtered", 0),
        "class_counts": res.get("class_counts"),
    }
    if ground_truth is not None and ground_truth > 0:
        abs_err = abs(predicted_unique - ground_truth)
        acc = max(0.0, (1.0 - abs_err / ground_truth) * 100.0)
        out["ground_truth_count"] = ground_truth
        out["absolute_counting_error"] = abs_err
        out["counting_accuracy_pct"] = round(acc, 2)
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="Compare old and new TRAFFIQ-AI YOLO models.")
    parser.add_argument(
        "--old-model",
        type=Path,
        default=Path(__file__).resolve().parent.parent / "models" / "vehicle_detection_best.pt",
    )
    parser.add_argument("--new-model", type=Path, help="Path to retrained best_vehicle_model.pt")
    parser.add_argument("--data", type=Path, help="Path to cleaned dataset data.yaml")
    parser.add_argument("--split", default="test", choices=("val", "valid", "test"))
    parser.add_argument("--video", type=Path, help="Optional video path for pipeline counting test")
    parser.add_argument("--ground-truth", type=int, help="Manually counted vehicle total for --video")
    parser.add_argument("--max-frames", type=int, default=60)
    args = parser.parse_args()

    results: dict = {}
    if args.data:
        results["dataset_comparison"] = {
            "old_model": evaluate_on_dataset(args.old_model, args.data, split=args.split),
        }
        if args.new_model and args.new_model.exists():
            results["dataset_comparison"]["new_model"] = evaluate_on_dataset(args.new_model, args.data, split=args.split)

    if args.video:
        results["video_comparison"] = {
            "old_model": evaluate_on_video(args.old_model, args.video, args.ground_truth, args.max_frames),
        }
        if args.new_model and args.new_model.exists():
            results["video_comparison"]["new_model"] = evaluate_on_video(args.new_model, args.video, args.ground_truth, args.max_frames)

    if not results:
        parser.error("Provide --data and/or --video to run evaluation.")

    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
