import pytest
from pricing.total import total

@pytest.mark.parametrize("price,count,want", [
    pytest.param(1000, 2, 2000, id="정상"),
    pytest.param(5000, 2, 9000, id="경계"),
], )
def test_total(price, count, want):
    assert total(price, count) == want

def test_rejects_zero_count():
    with pytest.raises(ValueError):
        total(1000, 0)
