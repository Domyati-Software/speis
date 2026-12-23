"""A module constant assigned twice silently replaces the first for every use below it."""

import ast
from collections import Counter
from pathlib import Path

SOURCE = Path(__file__).parents[1] / "src" / "speis"


def _constants(tree: ast.Module) -> list[str]:
    found: list[str] = []
    for node in tree.body:
        if isinstance(node, ast.Assign):
            targets = node.targets
        elif isinstance(node, ast.AnnAssign) and node.value is not None:
            targets = [node.target]
        else:
            continue
        found += [
            target.id
            for target in targets
            if isinstance(target, ast.Name) and target.id.lstrip("_").isupper()
        ]
    return found


def test_no_module_constant_is_assigned_twice() -> None:
    twice = {
        str(path.relative_to(SOURCE)): sorted(name for name, n in counts.items() if n > 1)
        for path in sorted(SOURCE.rglob("*.py"))
        if (counts := Counter(_constants(ast.parse(path.read_text()))))
        and any(n > 1 for n in counts.values())
    }
    assert twice == {}
