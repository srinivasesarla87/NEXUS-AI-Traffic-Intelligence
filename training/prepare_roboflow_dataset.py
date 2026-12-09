"""
TRAFFIQ-AI - Phase 1 & Phase 2 Dataset Discovery, Inspection, Cleaning, and Class Balancing.
Accepts a Roboflow YOLO dataset (directory or .zip), never modifies the original dataset,
prevents train/valid/test leakage, preserves small/distant vehicles, and outputs a cleaned copy.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import zipfile
from collections import Counter
from pathlib import Path

import cv2
import numpy as np
import yaml

TARGET_CLASSES = ["Bicycle", "Bus", "Car", "Motorcycle", "Truck"]
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}


def compute_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def compute_dhash(img: np.ndarray, hash_size: int = 8) -> str:
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    resized = cv2.resize(gray, (hash_size + 1, hash_size), interpolation=cv2.INTER_AREA)
    diff = resized[:, 1:] > resized[:, :-1]
    bits = "".join("1" if b else "0" for b in diff.flatten())
    return f"{int(bits, 2):016x}"


def resolve_split_dir(base_dir: Path, raw_entry: str | None, fallback_names: tuple[str, ...]) -> Path | None:
    if raw_entry:
        candidate = (base_dir / raw_entry).resolve()
        if not candidate.exists():
            # Handle Roboflow relative '../train/images' paths when data.yaml sits at dataset root.
            cleaned = str(raw_entry).lstrip("./\\")
            while cleaned.startswith("../") or cleaned.startswith("..\\"):
                cleaned = cleaned[3:]
            candidate = (base_dir / cleaned).resolve()
        if candidate.exists():
            return candidate
    for name in fallback_names:
        cand = base_dir / name / "images"
        if cand.exists():
            return cand
        cand2 = base_dir / name
        if cand2.exists():
            return cand2
    return None


def label_path_for_image(img_path: Path) -> Path:
    parts = list(img_path.parts)
    for idx in range(len(parts) - 1, -1, -1):
        if parts[idx].lower() == "images":
            parts[idx] = "labels"
            return Path(*parts).with_suffix(".txt")
    return img_path.parent.parent / "labels" / f"{img_path.stem}.txt"


def inspect_and_clean(
    dataset_root: Path,
    output_dir: Path,
    min_box_norm_area: float = 0.00008,
    balance_minority: bool = True,
    max_oversample_factor: int = 3,
) -> dict:
    data_yaml_path = dataset_root / "data.yaml"
    if not data_yaml_path.exists():
        raise FileNotFoundError(f"data.yaml not found in {dataset_root}")

    with data_yaml_path.open("r", encoding="utf-8") as fh:
        data_cfg = yaml.safe_load(fh) or {}

    raw_names = data_cfg.get("names", TARGET_CLASSES)
    if isinstance(raw_names, dict):
        class_names = [str(raw_names[k]) for k in sorted(raw_names.keys())]
    else:
        class_names = [str(x) for x in raw_names]

    class_map: dict[int, int] = {}
    canonical_lower = [c.lower() for c in TARGET_CLASSES]
    for idx, cname in enumerate(class_names):
        low = cname.strip().lower()
        if low in canonical_lower:
            class_map[idx] = canonical_lower.index(low)

    split_map = {
        "valid": resolve_split_dir(dataset_root, data_cfg.get("val"), ("valid", "val")),
        "test": resolve_split_dir(dataset_root, data_cfg.get("test"), ("test",)),
        "train": resolve_split_dir(dataset_root, data_cfg.get("train"), ("train",)),
    }

    report: dict = {
        "source_dataset": str(dataset_root),
        "cleaned_dataset": str(output_dir),
        "source_classes": class_names,
        "target_classes": TARGET_CLASSES,
        "splits": {},
        "leakage_duplicates_removed_from_train": 0,
        "within_split_duplicates_skipped": 0,
    }

    seen_eval_sha: set[str] = set()
    seen_eval_dhash: set[str] = set()
    cleaned_records: dict[str, list[dict]] = {"valid": [], "test": [], "train": []}

    # Inspect valid & test first so train duplicates of eval splits can be removed without leakage.
    for split in ("valid", "test", "train"):
        img_dir = split_map.get(split)
        split_stats = {
            "images_found": 0,
            "corrupted_images": 0,
            "missing_label_files": 0,
            "empty_label_files": 0,
            "invalid_boxes_dropped": 0,
            "tiny_boxes_dropped": 0,
            "valid_boxes_kept": 0,
            "small_vehicle_boxes": 0,
            "night_or_low_light_images": 0,
            "day_or_normal_images": 0,
            "class_counts": {c: 0 for c in TARGET_CLASSES},
            "images_kept": 0,
        }

        if img_dir is None or not img_dir.exists():
            report["splits"][split] = split_stats
            continue

        seen_split_sha: set[str] = set()
        img_files = sorted(p for p in img_dir.rglob("*") if p.is_file() and p.suffix.lower() in IMAGE_EXTS)
        split_stats["images_found"] = len(img_files)

        for img_path in img_files:
            img = cv2.imread(str(img_path))
            if img is None or img.size == 0:
                split_stats["corrupted_images"] += 1
                continue

            sha = compute_sha256(img_path)
            dhash = compute_dhash(img)

            if split in ("valid", "test"):
                if sha in seen_split_sha:
                    report["within_split_duplicates_skipped"] += 1
                    continue
                seen_split_sha.add(sha)
                seen_eval_sha.add(sha)
                seen_eval_dhash.add(dhash)
            else:
                if sha in seen_eval_sha or dhash in seen_eval_dhash:
                    report["leakage_duplicates_removed_from_train"] += 1
                    continue
                if sha in seen_split_sha:
                    report["within_split_duplicates_skipped"] += 1
                    continue
                seen_split_sha.add(sha)

            lbl_path = label_path_for_image(img_path)
            if not lbl_path.exists():
                split_stats["missing_label_files"] += 1
                continue

            raw_lines = [ln.strip() for ln in lbl_path.read_text(encoding="utf-8", errors="ignore").splitlines() if ln.strip()]
            if not raw_lines:
                split_stats["empty_label_files"] += 1

            clean_lines: list[str] = []
            img_classes: set[str] = set()
            for ln in raw_lines:
                parts = ln.split()
                if len(parts) < 5:
                    split_stats["invalid_boxes_dropped"] += 1
                    continue
                try:
                    raw_cls = int(float(parts[0]))
                    cx, cy, bw, bh = map(float, parts[1:5])
                except ValueError:
                    split_stats["invalid_boxes_dropped"] += 1
                    continue

                if raw_cls not in class_map:
                    split_stats["invalid_boxes_dropped"] += 1
                    continue

                if not (0.0 <= cx <= 1.0 and 0.0 <= cy <= 1.0 and bw > 0.0 and bh > 0.0):
                    split_stats["invalid_boxes_dropped"] += 1
                    continue

                # Clamp minor boundary overshoot while preserving genuine edge vehicles.
                x1 = max(0.0, cx - bw / 2.0)
                y1 = max(0.0, cy - bh / 2.0)
                x2 = min(1.0, cx + bw / 2.0)
                y2 = min(1.0, cy + bh / 2.0)
                nbw = x2 - x1
                nbh = y2 - y1
                if nbw <= 0.0 or nbh <= 0.0:
                    split_stats["invalid_boxes_dropped"] += 1
                    continue

                area = nbw * nbh
                if area < min_box_norm_area:
                    split_stats["tiny_boxes_dropped"] += 1
                    continue

                if area < 0.01:
                    split_stats["small_vehicle_boxes"] += 1

                mapped_cls = class_map[raw_cls]
                cls_name = TARGET_CLASSES[mapped_cls]
                split_stats["class_counts"][cls_name] += 1
                split_stats["valid_boxes_kept"] += 1
                img_classes.add(cls_name)
                ncx = (x1 + x2) / 2.0
                ncy = (y1 + y2) / 2.0
                clean_lines.append(f"{mapped_cls} {ncx:.6f} {ncy:.6f} {nbw:.6f} {nbh:.6f}")

            mean_luma = float(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY).mean())
            if mean_luma < 75.0:
                split_stats["night_or_low_light_images"] += 1
            else:
                split_stats["day_or_normal_images"] += 1

            cleaned_records[split].append(
                {
                    "img_path": img_path,
                    "labels": clean_lines,
                    "classes": img_classes,
                }
            )
            split_stats["images_kept"] += 1

        report["splits"][split] = split_stats

    # Write separate cleaned dataset without modifying original files.
    if output_dir.exists():
        shutil.rmtree(output_dir)
    for split in ("train", "valid", "test"):
        (output_dir / split / "images").mkdir(parents=True, exist_ok=True)
        (output_dir / split / "labels").mkdir(parents=True, exist_ok=True)

        records = cleaned_records[split]
        for idx, rec in enumerate(records):
            stem = f"{split}_{idx:06d}_{rec['img_path'].stem}"
            dst_img = output_dir / split / "images" / f"{stem}{rec['img_path'].suffix.lower()}"
            dst_lbl = output_dir / split / "labels" / f"{stem}.txt"
            shutil.copy2(rec["img_path"], dst_img)
            dst_lbl.write_text("\n".join(rec["labels"]) + ("\n" if rec["labels"] else ""), encoding="utf-8")

        # Justified minority-class oversampling in train split only (never touches valid/test).
        if split == "train" and balance_minority and records:
            train_counts = Counter()
            for rec in records:
                for ln in rec["labels"]:
                    cls_idx = int(ln.split()[0])
                    train_counts[TARGET_CLASSES[cls_idx]] += 1
            nonzero = [v for v in train_counts.values() if v > 0]
            if nonzero:
                target_count = int(np.median(nonzero))
                oversampled = 0
                for cls_name in TARGET_CLASSES:
                    cur = train_counts.get(cls_name, 0)
                    if 0 < cur < target_count:
                        candidates = [r for r in records if cls_name in r["classes"] and len(r["classes"]) <= 2]
                        if not candidates:
                            candidates = [r for r in records if cls_name in r["classes"]]
                        needed = min(target_count - cur, cur * (max_oversample_factor - 1))
                        c_idx = 0
                        while needed > 0 and candidates and oversampled < len(records):
                            rec = candidates[c_idx % len(candidates)]
                            stem = f"bal_{cls_name.lower()}_{oversampled:06d}_{rec['img_path'].stem}"
                            dst_img = output_dir / "train" / "images" / f"{stem}{rec['img_path'].suffix.lower()}"
                            dst_lbl = output_dir / "train" / "labels" / f"{stem}.txt"
                            shutil.copy2(rec["img_path"], dst_img)
                            dst_lbl.write_text("\n".join(rec["labels"]) + "\n", encoding="utf-8")
                            needed -= sum(1 for ln in rec["labels"] if TARGET_CLASSES[int(ln.split()[0])] == cls_name)
                            oversampled += 1
                            c_idx += 1
                report["train_minority_oversampled_copies"] = oversampled

    cleaned_yaml = {
        "path": str(output_dir.resolve()),
        "train": "train/images",
        "val": "valid/images",
        "test": "test/images",
        "nc": len(TARGET_CLASSES),
        "names": TARGET_CLASSES,
    }
    with (output_dir / "data.yaml").open("w", encoding="utf-8") as fh:
        yaml.safe_dump(cleaned_yaml, fh, sort_keys=False)

    (output_dir / "dataset_inspection_report.json").write_text(
        json.dumps(report, indent=2),
        encoding="utf-8",
    )
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Inspect and clean a Roboflow YOLO vehicle dataset.")
    parser.add_argument("--dataset-dir", type=Path, help="Path to extracted Roboflow dataset containing data.yaml")
    parser.add_argument("--zip", type=Path, help="Path to Roboflow dataset .zip archive")
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=Path(__file__).resolve().parent.parent / "datasets" / "Vehicles-1-cleaned",
        help="Separate output directory for cleaned dataset",
    )
    parser.add_argument("--no-balance", action="store_true", help="Disable minority-class oversampling in train split")
    args = parser.parse_args()

    src_dir = args.dataset_dir
    if args.zip is not None:
        if not args.zip.exists():
            raise FileNotFoundError(f"Zip archive not found: {args.zip}")
        extract_dir = args.output_dir.parent / "_raw_extracted_vehicles"
        extract_dir.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(args.zip, "r") as zf:
            zf.extractall(extract_dir)
        yaml_hits = list(extract_dir.rglob("data.yaml"))
        if not yaml_hits:
            raise FileNotFoundError("Extracted zip does not contain data.yaml")
        src_dir = yaml_hits[0].parent

    if src_dir is None or not src_dir.exists():
        raise FileNotFoundError("Provide --dataset-dir or --zip pointing to your Roboflow Vehicles-1 dataset.")

    report = inspect_and_clean(
        dataset_root=src_dir,
        output_dir=args.output_dir,
        balance_minority=not args.no_balance,
    )
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
