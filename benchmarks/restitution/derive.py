"""Generate measured.json from the original High Speed CoR Data workbook."""

import argparse
import hashlib
import json
from collections import defaultdict
from io import BytesIO
from pathlib import Path
from statistics import mean

from openpyxl import load_workbook

SHA256 = "21c594780dc035bb872742ea61ff9bf46e4c1fc86576c8bbf82381a2c739dd0b"
HOLDOUT = {"403_1", "406_1", "409_1"}


def derive(data):
    groups = defaultdict(list)
    workbook = load_workbook(BytesIO(data), read_only=True, data_only=True)
    try:
        rows = workbook["High Speed CoR Data"].values
        headers = next(rows)
        for values in rows:
            row = dict(zip(headers, values))
            if row["Type"] == "Full":
                category = int(row["Speed"].split()[0])
                groups[row["Ball No."], category].append(
                    (row["Impact Speed (m/s)"], row["COR"])
                )
    finally:
        workbook.close()

    result = {"fit": [], "holdout": []}
    for (ball, category), trials in sorted(groups.items()):
        speeds, coefficients = zip(*trials)
        split = "holdout" if ball in HOLDOUT else "fit"
        result[split].append({
            "id": f"{ball}-{category:02d}mps",
            "speedMmS": round(mean(speeds) * 1000, 6),
            "restitution": round(mean(coefficients), 6),
        })
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook", type=Path)
    data = parser.parse_args().workbook.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest != SHA256:
        parser.error(f"SHA-256 mismatch: expected {SHA256}, got {digest}")

    output = Path(__file__).with_name("measured.json")
    output.write_bytes((json.dumps(derive(data), indent=2, allow_nan=False) + "\n").encode())


if __name__ == "__main__":
    main()
