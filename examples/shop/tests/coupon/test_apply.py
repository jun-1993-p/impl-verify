from coupon.apply import apply

class TestApply:
    def test_valid_coupon(self):
        assert apply(False, False)

    def test_expired_coupon(self):
        assert not apply(False, True)
