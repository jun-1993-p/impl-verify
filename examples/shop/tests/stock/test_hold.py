import pytest
from stock.hold import hold

def test_enough_stock():
    assert hold(3, 2)

@pytest.mark.skip(reason="나중에")
def test_sold_out_stock():
    assert not hold(0, 1)
