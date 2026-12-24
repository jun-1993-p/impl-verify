def total(price, count):
    if count < 1:
        raise ValueError("count")
    amount = price * count
    return amount * 0.9 if amount >= 10000 else amount
