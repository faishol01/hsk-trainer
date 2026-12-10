"""Optimize and regenerate all runtime JSON, TSV, and ES-module datasets in data/.

Run from any directory:
    python src/optimize_datasets.py
    python src/regenerate_all.py --help
"""

from __future__ import annotations

from regenerate_all import main


if __name__ == "__main__":
    main()
