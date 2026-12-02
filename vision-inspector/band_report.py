import sys
from collections import Counter
from pathlib import Path
from anomalib.engine import Engine
from anomalib.models import Patchcore
from inspection import verdict
from train import datamodule_for

# Usage:  .venv\Scripts\python.exe band_report.py [battery_top | metal_nut]   (metal_nut if left out)
RESULTS = {"battery_top": "results/Patchcore/battery_top", "metal_nut": "results/Patchcore/MVTecAD/metal_nut"}

if __name__ == "__main__":
    dataset = sys.argv[1] if len(sys.argv) > 1 else "metal_nut"
    ckpt = max(Path(RESULTS[dataset]).rglob("model.ckpt"), key=lambda p: p.stat().st_mtime)
    datamodule = datamodule_for(dataset)
    batches = Engine().predict(model=Patchcore(), datamodule=datamodule, ckpt_path=ckpt)

    counts = Counter()
    review = []
    for b in batches:
        for path, score, label in zip(b.image_path, b.pred_score, b.gt_label):
            truth = "defective" if int(label) else "good"
            v = verdict(float(score), dataset)
            counts[(truth, v)] += 1
            if v == "REVIEW":
                p = Path(path)
                review.append(f"{p.parent.name}/{p.name}  score={float(score):.3f}")

    for truth in ["good", "defective"]:
        print(f"{truth:>9}: " + "  ".join(f"{v}={counts[(truth, v)]}" for v in ["PASS", "REVIEW", "REJECT"]))
    print(f"\nSent to manual review ({len(review)}):")
    for line in review:
        print("  " + line)
