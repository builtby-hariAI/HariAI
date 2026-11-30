# Built by Hari - MIT License
"""Entry point: python run_importers.py run [--vault PATH] [--json] [--days 90] [--dry-run]"""
from life_importers.cli import main

if __name__ == "__main__":
    raise SystemExit(main())
