"""Package the three Obsidian runtime files in a reproducible ZIP."""
from hashlib import sha256
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

root = Path(__file__).resolve().parent
manifest = json.loads((root / "manifest.json").read_text())
package = json.loads((root / "package.json").read_text())
if (manifest["id"], manifest["version"]) != (package["name"], package["version"]):
    raise SystemExit("Версии и идентификаторы плагина должны совпадать")

out = root / "dist"
out.mkdir(exist_ok=True)
archive = out / f'{manifest["id"]}-{manifest["version"]}.zip'
files = ("main.js", "styles.css", "manifest.json")
with ZipFile(archive, "w") as bundle:
    for name in files:
        entry = ZipInfo(f'{manifest["id"]}/{name}')
        entry.external_attr = 0o100644 << 16
        bundle.writestr(entry, (root / name).read_bytes(), compress_type=ZIP_DEFLATED)
with ZipFile(archive) as bundle:
    for name in files:
        if bundle.read(f'{manifest["id"]}/{name}') != (root / name).read_bytes():
            raise SystemExit(f"Ошибка проверки {name}")
digest = sha256(archive.read_bytes()).hexdigest()
archive.with_suffix(".zip.sha256").write_text(f"{digest}  {archive.name}\n")
print(archive, digest)
