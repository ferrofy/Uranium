import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from common_auth import run_cli

if __name__ == "__main__":
    raise SystemExit(run_cli("github", "GitHub_Copilot_Agent_1"))
