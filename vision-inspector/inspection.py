"""Pass / review / reject decision for the vision inspector.

Scores are anomalib's normalized anomaly scores, where 0.5 is the model's default threshold.
Each trained model gets its own band, chosen from its band report (band_report.py):

  metal_nut    chosen on the MVTec AD metal_nut test set.
  battery_top  first training: good tops scored 0.44 to 0.51, every scratch, dent and rim ding scored
               above 0.55. PASS below 0.52 keeps all good tops; 0.52 to 0.55 goes to a person.
"""

BANDS = {
    "metal_nut": (0.35, 0.55),
    "battery_top": (0.52, 0.55),
}

# Kept for older scripts that import these names: the metal nut band.
PASS_BELOW, REJECT_ABOVE = BANDS["metal_nut"]


def verdict(score: float, dataset: str = "metal_nut") -> str:
    pass_below, reject_above = BANDS[dataset]
    if score < pass_below:
        return "PASS"
    if score > reject_above:
        return "REJECT"
    return "REVIEW"
