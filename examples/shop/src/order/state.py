def next_state(paid):
    return "PAID" if paid else "WAIT"
