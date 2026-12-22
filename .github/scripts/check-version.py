"""Check app manifests and lockfiles before allocating native runners."""
import json
import sys
import tomllib
from pathlib import Path


def read(path):
    return Path(path).read_text(encoding="utf-8")


version = json.loads(read("src-tauri/tauri.conf.json"))["version"]
versions = {"src-tauri/Cargo.toml": tomllib.loads(read("src-tauri/Cargo.toml"))["package"]["version"]}
for prefix in ("", "frontend/"):
    for name in ("package.json", "package-lock.json"):
        path = prefix + name
        manifest = json.loads(read(path))
        versions[path] = manifest["version"]
        if name == "package-lock.json":
            versions[path + ":packages[root]"] = manifest["packages"][""]["version"]
for path in ("Cargo.lock", "src-tauri/Cargo.lock"):
    versions[path], = (p["version"] for p in tomllib.loads(read(path))["package"]
                       if p["name"] == "mcp_inspector" and "source" not in p)
for path, actual in versions.items():
    if actual != version:
        sys.exit(f"{path}: expected {version}, got {actual}")
if sys.argv[1:] and sys.argv[1] != f"v{version}":
    sys.exit(f"Expected tag v{version}, got {sys.argv[1]}")
print(version)
