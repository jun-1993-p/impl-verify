def next_state(paid):
    if paid:
        return "PAID"
    return "WAIT"
