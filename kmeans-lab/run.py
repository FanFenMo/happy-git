"""Start the K-Means lab on the requested address."""

import argparse
import sys
from pathlib import Path

import uvicorn


def main():
    parser = argparse.ArgumentParser(description="Start the Happy Git K-Means Lab.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8765, type=int)
    args = parser.parse_args()
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from backend.app import app

    address = f"[{args.host}]" if ":" in args.host else args.host
    print(f"Happy Git K-Means Lab at http://{address}:{args.port}", flush=True)
    uvicorn.run(app, host=args.host, port=args.port)


if __name__ == "__main__":
    main()
