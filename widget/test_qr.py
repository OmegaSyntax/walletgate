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


def matrices(cases):
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    script = ("const w = require(process.argv[1]);"
              "console.log(JSON.stringify(JSON.parse(process.argv[2]).map(([t, v, m]) => w.qr(t, {version: v, mask: m}))))")
    out = subprocess.run([node, "-e", script, str(Path(__file__).with_name("walletgate-widget.js")), json.dumps(cases)],
                         capture_output=True, text=True, check=True).stdout
    return json.loads(out)


def decode(matrix):
    size = len(matrix) + 8
    image = numpy.full((size * 4, size * 4), 255, dtype=numpy.uint8)
    for y, row in enumerate(matrix):
        for x, dark in enumerate(row):
            if dark:
                image[(y + 4) * 4:(y + 5) * 4, (x + 4) * 4:(x + 5) * 4] = 0
    found = zxingcpp.read_barcodes(image)
    return found[0].text if found else None


def test_every_qr_decodes_to_its_text():
    cases = [(t, None, None) for t in TEXTS] + FORCED
    for (text, _, mask), matrix in zip(cases, matrices(cases)):
        assert decode(matrix) == text, (text[:40], mask, len(matrix))
