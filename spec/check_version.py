import json
import re
import sys
import tomllib
from pathlib import Path

root = Path(__file__).resolve().parent.parent


def read(path):
    return (root / path).read_text(encoding="utf-8")


def versions():
    return {
        "python/pyproject.toml": tomllib.loads(read("python/pyproject.toml"))["project"]["version"],
        "python/walletgate/__init__.py": re.search(r'__version__ = "([^"]+)"', read("python/walletgate/__init__.py"))[1],
        "tools/pyproject.toml": tomllib.loads(read("tools/pyproject.toml"))["project"]["version"],
        "node/package.json": json.loads(read("node/package.json"))["version"],
        "node/package-lock.json": json.loads(read("node/package-lock.json"))["version"],
        "php/src/Gateway.php": re.search(r"VERSION = '([^']+)'", read("php/src/Gateway.php"))[1],
        "examples/php/wordpress/walletgate-woocommerce/walletgate-woocommerce.php": re.search(
            r"Version: (\S+)", read("examples/php/wordpress/walletgate-woocommerce/walletgate-woocommerce.php"))[1],
    }


def main():
    found = versions()
    wanted = sys.argv[1].removeprefix("v") if len(sys.argv) > 1 else found["python/pyproject.toml"]
    wrong = {path: version for path, version in found.items() if version != wanted}
    if wrong:
        for path, version in wrong.items():
            print(f"{path} says {version}, expected {wanted}")
        sys.exit(1)
    print(f"every package is at {wanted}")


if __name__ == "__main__":
    main()
