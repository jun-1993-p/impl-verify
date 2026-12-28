from coupon.apply import apply
from order.state import next_state
from pricing.total import total
from stock.hold import hold


def checkout(price, count, left, coupon, paid):
    amount = total(price, count)
    if apply(coupon.used, coupon.expired):
        amount -= coupon.value
    if not hold(left, count):
        return {"state": "SOLD_OUT"}
    return {"state": next_state(paid), "amount": amount}
