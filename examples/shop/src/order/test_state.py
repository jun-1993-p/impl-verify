import json, pathlib
from order.state import next_state

cases = json.loads((pathlib.Path(__file__).parent / "cases.json").read_text(encoding="utf-8"))

def test_all_cases():
    assert len(cases) == 2
    for case in cases:
        assert next_state(case["paid"]) == case["want"]
