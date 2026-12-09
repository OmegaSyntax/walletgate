import re

_DECIMAL = re.compile(r"^\s*(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?\s*$")


def parse(text):
    match = _DECIMAL.match(str(text))
    if not match or not (match.group(1) or match.group(2)):
        raise ValueError(f"not a positive decimal number: {text!r}")
    whole, frac, exp = match.group(1) or "", match.group(2) or "", int(match.group(3) or 0)
    value, scale = int(whole + frac or "0"), len(frac) - exp
    if scale < 0:
        return value * 10 ** -scale, 0
    return value, scale


def ceil_div(a, b):
    return -(-a // b)


def scaled_amount(usd, rate, places):
    u, us = parse(usd)
    if rate is None:
        return ceil_div(u * 10 ** places, 10 ** us)
    r, rs = parse(rate)
    if r == 0:
        raise ValueError("rate is zero")
    return ceil_div(u * 10 ** (rs + places), r * 10 ** us)


def fixed(scaled, places):
    text = str(scaled).rjust(places + 1, "0")
    return f"{text[:-places]}.{text[-places:]}" if places else text


def order_amount(usd, rate, places, decimals):
    scaled = scaled_amount(usd, rate, places)
    return fixed(scaled, places), str(scaled * 10 ** (decimals - places))


def tolerance_bp(percent):
    value, scale = parse(percent)
    return max(0, min(5000, value * 100 // 10 ** scale))


def enough(units, bp):
    units = int(units)
    return units - units * bp // 10000


def remaining(units, received, decimals, places):
    left = max(0, int(units) - int(received))
    return fixed(ceil_div(left, 10 ** (decimals - places)), places)


def display(units, decimals):
    text = fixed(int(units), decimals) if decimals else str(int(units))
    return text.rstrip("0").rstrip(".") if "." in text else text


def normalize(text):
    value, scale = parse(text)
    return display(value, scale)
