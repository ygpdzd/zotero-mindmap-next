from pathlib import Path
import json
import zipfile

root = Path(__file__).resolve().parent
version = json.loads((root / "manifest.json").read_text(encoding="utf-8"))["version"]
output = root.parent / f"zotero-mindmap-next-{version}.xpi"
files = [root / name for name in ("manifest.json", "bootstrap.js", "README.md", "LICENSE")]
for directory in ("chrome", "icons", "locale"):
    files.extend(path for path in (root / directory).rglob("*") if path.is_file())

with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
    for path in sorted(files):
        archive.write(path, path.relative_to(root).as_posix())

with zipfile.ZipFile(output) as archive:
    if archive.testzip() is not None:
        raise SystemExit("XPI integrity check failed")
    for name in archive.namelist():
        if archive.read(name) != (root / name).read_bytes():
            raise SystemExit(f"XPI content mismatch: {name}")
print(output)
