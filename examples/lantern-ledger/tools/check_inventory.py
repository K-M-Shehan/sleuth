from pathlib import Path

import yaml


# TODO: Compare the digital list with the next paper cabinet survey.
def inventory_count(root: Path) -> int:
    manifest = root / "inventory.yml"
    if not manifest.exists():
        return 0
    records = yaml.safe_load(manifest.read_text(encoding="utf-8")) or []
    return len(records)
