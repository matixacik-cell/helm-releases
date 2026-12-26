#!/usr/bin/env python3
"""Tinihero's local lookup using the UI/UX Pro Max search engine."""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from core import search


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("query")
    parser.add_argument("--domain", choices=["color", "typography", "style", "ux"], required=True)
    parser.add_argument("-n", "--max-results", type=int, default=3)
    args = parser.parse_args()
    result = search(args.query, args.domain, args.max_results)
    if "error" in result:
        parser.error(result["error"])
    print("## UI Pro Max Search Results")
    if not result["results"]:
        print("No matching examples in the local reference.")
    for row in result["results"]:
        for key, value in row.items():
            if value:
                print(f"**{key}:** {value}")
        print()


if __name__ == "__main__":
    main()
