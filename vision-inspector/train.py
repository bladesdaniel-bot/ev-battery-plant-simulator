r"""Trains the vision inspector's PatchCore model.

  .\.venv\Scripts\python.exe train.py             battery cell tops (the default): scratches, dents and rim dings
  .\.venv\Scripts\python.exe train.py metal_nut   the original MVTec AD metal nut set

Make the battery top images first with make_battery_tops.py.
"""
import sys

from anomalib.data import Folder, MVTecAD
from anomalib.engine import Engine
from anomalib.models import Patchcore


def datamodule_for(dataset: str):
    if dataset == "metal_nut":
        return MVTecAD(root="./datasets/MVTecAD", category="metal_nut", num_workers=0)
    if dataset == "battery_top":
        return Folder(
            name="battery_top",
            root="./datasets/BatteryTop",
            normal_dir="train/good",                 # the model only ever learns from good tops
            normal_test_dir="test/good",
            abnormal_dir=["test/scratch", "test/dent", "test/rim_ding"],
            normal_split_ratio=0,                    # keep all 200 good tops for training
            num_workers=0,
        )
    raise SystemExit(f"Unknown dataset {dataset!r}: use battery_top or metal_nut")


if __name__ == "__main__":
    dataset = sys.argv[1] if len(sys.argv) > 1 else "battery_top"
    datamodule = datamodule_for(dataset)
    model = Patchcore()
    engine = Engine()
    engine.fit(datamodule=datamodule, model=model)
    engine.test(datamodule=datamodule, model=model)
