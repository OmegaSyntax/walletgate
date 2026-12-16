import json
import shutil
import subprocess
from pathlib import Path

import pytest

zxingcpp = pytest.importorskip("zxingcpp")
numpy = pytest.importorskip("numpy")

TEXTS = [
    "ton://transfer/UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY?amount=2000000000&text=12345678",
    "ton://transfer/UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY?jetton=EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs&amount=4000000&text=12345678",
    "bitcoin:bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu?amount=0.00002081",
    "0x9858EfFD232B4033E47d90003D41EC34EcaEda94",
    "TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH",
    "litecoin:ltc1qjmxnz78nmc8nq77wuxh25n2es7rzm5c2rkk4wh?amount=0.114613",
    "x" * 700,
    "ünïcödé ✓",
]
FORCED = [("walletgate " * n, None, mask) for n in (1, 6, 20) for mask in range(8)]


def run_node(script, payload):
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    out = subprocess.run([node, "-e", "const w = require(process.argv[1]); const cases = JSON.parse(process.argv[2]);" + script,
                          str(Path(__file__).with_name("walletgate-widget.js")), json.dumps(payload)],
                         capture_output=True, text=True, check=True).stdout
    return json.loads(out)


def matrices(cases):
    return run_node("console.log(JSON.stringify(cases.map(([t, v, m, e]) => w.qr(t, {version: v, mask: m, ecc: e}))))",
                    [list(c) + [None] * (4 - len(c)) for c in cases])


def image_of(matrix):
    size = len(matrix) + 8
    image = numpy.full((size * 4, size * 4), 255, dtype=numpy.uint8)
    for y, row in enumerate(matrix):
        for x, dark in enumerate(row):
            if dark:
                image[(y + 4) * 4:(y + 5) * 4, (x + 4) * 4:(x + 5) * 4] = 0
    return image


def read(matrix):
    found = zxingcpp.read_barcodes(image_of(matrix))
    return found[0] if found else None


def decode(matrix):
    found = read(matrix)
    return found.text if found else None


def test_every_qr_decodes_to_its_text():
    cases = [(t, None, None) for t in TEXTS] + FORCED
    for (text, _, mask), matrix in zip(cases, matrices(cases)):
        assert decode(matrix) == text, (text[:40], mask, len(matrix))


def test_every_version_decodes_at_levels_q_and_h():
    cases = [(f"wg{ecc}{v}", v, None, ecc) for ecc in ("Q", "H") for v in range(1, 41)]
    for (text, version, _, ecc), matrix in zip(cases, matrices(cases)):
        assert len(matrix) == version * 4 + 17
        found = read(matrix)
        assert found and found.text == text, (ecc, version)
        assert found.ec_level == ecc, (ecc, version, found.ec_level)


def test_codes_with_a_logo_hole_still_decode():
    # qrSvg leaves this square blank for the logo; the level H code must still read without it.
    cases = [(t, None, None, "H") for t in TEXTS[:6] + [
        "solana:7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU?amount=0.0071&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&memo=a1b2c3d4",
        "ethereum:0xdAC17F958D2ee523a2206206994597C13D831ec7@1/transfer?address=0x9858EfFD232B4033E47d90003D41EC34EcaEda94&uint256=1000000",
    ]]
    holes = run_node("console.log(JSON.stringify(cases.map(([t]) => w.qrLogoHole(w.qr(t, {ecc: 'H'}).length))))", cases)
    for (text, *_), matrix, hole in zip(cases, matrices(cases), holes):
        start, size = hole["start"], hole["size"]
        assert start > 7 and start + size < len(matrix) - 7, "the logo must stay clear of the corner eyes"
        for y in range(start, start + size):
            for x in range(start, start + size):
                matrix[y][x] = False
        assert decode(matrix) == text, (text[:40], len(matrix))


def test_plain_qr_svg_is_unchanged_without_options():
    svg = run_node("console.log(JSON.stringify(w.qrSvg(cases[0], 200)))", ["0x9858EfFD232B4033E47d90003D41EC34EcaEda94"])
    assert 'shape-rendering="crispEdges"' in svg and "<image" not in svg and 'fill="#000"' in svg
