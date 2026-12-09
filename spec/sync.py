import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FILES = ("chains.json", "vectors.json")
TARGETS = (ROOT / "python" / "walletgate" / "data", ROOT / "node" / "data", ROOT / "php" / "data")


def main():
    check = "--check" in sys.argv
    stale = []
    for target in TARGETS:
        for name in FILES:
            source = (ROOT / "spec" / name).read_bytes()
            dest = target / name
            if dest.exists() and dest.read_bytes() == source:
                continue
            if check:
                stale.append(str(dest.relative_to(ROOT)))
            else:
                target.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(source)
                print(f"updated {dest.relative_to(ROOT)}")
    if stale:
        sys.exit("out of date, run python spec/sync.py: " + ", ".join(stale))


if __name__ == "__main__":
    main()
