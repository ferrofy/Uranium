import json
from pathlib import Path
from urllib.request import urlopen

folder = Path(__file__).resolve().parent
App_Version = json.loads((folder.parent / "package.json").read_text(encoding="utf-8"))["version"]
Url = json.loads((folder / "source.json").read_text(encoding="utf-8"))["manifest"]


def Check_Version(App_Version):
    try:
        with urlopen(Url, timeout=5) as Response:
            Data = json.load(Response)
        return isinstance(Data, dict) and Data.get("Version") == App_Version
    except (OSError, ValueError):
        return False

if __name__ == "__main__":
    print(Check_Version(App_Version))
