#!/usr/bin/env python3
"""MIT `icon_detect_v3` TorchScript inference helper (Lane 5 icon detector).

CLI:
    python infer_icons.py --model model.pt --image frame.png \
        [--imgsz 1280] [--conf 0.05] [--iou 0.45]

Emits one JSON array to stdout, in **original image pixel coordinates**:

    [{"x": 12, "y": 30, "width": 24, "height": 24, "score": 0.82}, ...]

Letterbox details: the input is resized preserving aspect into a square
`imgsz` canvas with 114-gray padding; boxes are mapped back through the exact
inverse letterbox transform (undo centering pad, then divide by scale).

Real inference needs `torch`, `opencv-python` and `numpy` installed. This
helper is never called by the offline bench tests; it runs only when the
user/Lane 5 invokes it against downloaded weights.

Only the MIT `icon_detect_v3` weights are used; no AGPL YOLOv8 weights are
referenced.
"""
import argparse
import json
import sys


def letterbox_geom(width, height, imgsz):
    """Return scale, padded size, and center pad offsets for a square canvas."""
    scale = min(imgsz / width, imgsz / height)
    nw, nh = round(width * scale), round(height * scale)
    pad_x = (imgsz - nw) / 2.0
    pad_y = (imgsz - nh) / 2.0
    return scale, nw, nh, pad_x, pad_y


def inverse_letterbox(x1, y1, x2, y2, scale, pad_x, pad_y):
    """Map letterboxed-box coordinates back to original image pixels."""
    ox1 = (x1 - pad_x) / scale
    oy1 = (y1 - pad_y) / scale
    ox2 = (x2 - pad_x) / scale
    oy2 = (y2 - pad_y) / scale
    return ox1, oy1, ox2, oy2


def decode_predictions(raw, conf_thresh, iou_thresh):
    """Flatten model output to [x1,y1,x2,y2,score] and apply per-class NMS.

    Tolerates output shaped [N,6], [1,N,6], or a tuple/list whose first
    element is the box tensor. Columns: x1, y1, x2, y2, confidence, class.
    """
    import torch

    if isinstance(raw, (list, tuple)):
        raw = raw[0]
    if hasattr(raw, "detach"):
        raw = raw.detach().cpu()
    if raw.ndim == 3:
        raw = raw[0]
    boxes, scores, classes = [], [], []
    for row in raw.tolist():
        if len(row) < 5:
            continue
        x1, y1, x2, y2, score = row[0], row[1], row[2], row[3], row[4]
        cls = row[5] if len(row) > 5 else 0
        if score < conf_thresh:
            continue
        boxes.append([x1, y1, x2, y2])
        scores.append(score)
        classes.append(cls)
    if not boxes:
        return []

    try:
        from torchvision.ops import nms
        keep = []
        for cls in set(classes):
            idx = [i for i, c in enumerate(classes) if c == cls]
            b = torch.tensor([boxes[i] for i in idx])
            s = torch.tensor([scores[i] for i in idx])
            keep += [idx[i] for i in nms(b, s, iou_thresh).tolist()]
        boxes = [boxes[i] for i in keep]
        scores = [scores[i] for i in keep]
    except ImportError:
        # No torchvision: keep every above-threshold box (NMS done upstream).
        pass
    return [[*b, s] for b, s in zip(boxes, scores)]


def main():
    ap = argparse.ArgumentParser(description="icon_detect_v3 TorchScript icon inference")
    ap.add_argument("--model", required=True, help="Path to model.pt")
    ap.add_argument("--image", required=True, help="Input frame PNG/JPG")
    ap.add_argument("--imgsz", type=int, default=1280)
    ap.add_argument("--conf", type=float, default=0.05)
    ap.add_argument("--iou", type=float, default=0.45)
    args = ap.parse_args()

    try:
        import torch
        import cv2
        import numpy as np
    except ImportError as e:
        print(json.dumps({"error": f"torch/opencv-python/numpy required: {e}"}))
        sys.exit(1)

    img = cv2.imread(args.image)
    if img is None:
        print(json.dumps({"error": f"cannot read image: {args.image}"}))
        sys.exit(1)
    height, width = img.shape[:2]
    scale, nw, nh, pad_x, pad_y = letterbox_geom(width, height, args.imgsz)

    resized = cv2.resize(img, (nw, nh))
    canvas = np.full((args.imgsz, args.imgsz, 3), 114, dtype=np.uint8)
    canvas[int(pad_y):int(pad_y) + nh, int(pad_x):int(pad_x) + nw] = resized
    tensor = torch.from_numpy(canvas).permute(2, 0, 1).float() / 255.0

    model = torch.jit.load(args.model, map_location="cpu")
    model.eval()
    with torch.no_grad():
        raw = model(tensor.unsqueeze(0))

    detections = decode_predictions(raw, args.conf, args.iou)
    results = []
    for x1, y1, x2, y2, score in detections:
        ox1, oy1, ox2, oy2 = inverse_letterbox(x1, y1, x2, y2, scale, pad_x, pad_y)
        results.append({
            "x": round(ox1),
            "y": round(oy1),
            "width": round(max(0, ox2 - ox1)),
            "height": round(max(0, oy2 - oy1)),
            "score": round(float(score), 4),
        })
    print(json.dumps(results))


if __name__ == "__main__":
    main()
