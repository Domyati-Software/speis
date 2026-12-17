"""Export the catalog's icon keys and the example values for the icon studio."""

from pathlib import Path

import msgspec

from speis.foods.catalog import CATALOG_PATH, load_catalog


def icon_examples(path: Path = CATALOG_PATH) -> dict[str, list[str]]:
    catalog = load_catalog(path)
    examples: dict[str, list[str]] = {category.icon: [] for category in catalog.categories}
    for food in catalog.foods:
        values = examples.setdefault(food.icon, [])
        values.extend(value for value in food.variants if value not in values)
    return dict(sorted(examples.items()))


if __name__ == "__main__":
    print(msgspec.json.encode(icon_examples()).decode())
