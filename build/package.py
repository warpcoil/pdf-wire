#!/usr/bin/env python3
"""Pack PDF Wire for a release (CI runs this; see .forgejo/workflows/build.yml).

  python build/package.py VERSION [OUTDIR]

Writes to OUTDIR (default dist/):

  pdf-wire-VERSION.zip             the site: every file git tracks, except
                                   CI and git files, as it is served
  pdf-wire-VERSION-deploy.tar.gz   the same files under code/, for
                                   csm sites deploy SITE --what code
  SHA256SUMS.txt                   SHA-256 of both

Both archives are reproducible: same commit, same bytes. Files are dated with
the commit's time and stored in name order with fixed permissions.
"""

from __future__ import annotations

import gzip
import hashlib
import io
import re
import subprocess
import sys
import tarfile
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# Not part of the site.
EXCLUDE = re.compile(r"^\.forgejo/|(^|/)\.git(ignore|attributes)$")


def git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=ROOT, check=True, capture_output=True, text=True).stdout


def main() -> None:
    if len(sys.argv) not in (2, 3) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", sys.argv[1]):
        raise SystemExit(__doc__)
    version = sys.argv[1]
    out = Path(sys.argv[2] if len(sys.argv) == 3 else ROOT / "dist").resolve()
    if git("status", "--porcelain", "--untracked-files=no").strip():
        raise SystemExit("package.py: the working tree has uncommitted changes; commit them first")
    names = sorted(n for n in git("ls-files", "-z").split("\0") if n and not EXCLUDE.search(n))
    when = int(git("log", "-1", "--format=%ct").strip())
    files = [(n, (ROOT / n).read_bytes(), (ROOT / n).stat().st_mode & 0o111) for n in names]
    if not any(n == "index.html" for n, _, _ in files):
        raise SystemExit("package.py: no index.html")

    out.mkdir(parents=True, exist_ok=True)
    site = out / f"pdf-wire-{version}.zip"
    deploy = out / f"pdf-wire-{version}-deploy.tar.gz"

    stamp = time.gmtime(max(when, 315532800))[:6]  # zip can't store dates before 1980
    with zipfile.ZipFile(site, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for n, data, x in files:
            info = zipfile.ZipInfo(n, stamp)
            info.external_attr = (0o100755 if x else 0o100644) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, data)

    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=tarfile.PAX_FORMAT) as tar:
        dirs = sorted({"code"} | {"code/" + "/".join(n.split("/")[:i]) for n, _, _ in files for i in range(1, n.count("/") + 1)})
        for d in dirs:
            info = tarfile.TarInfo(d)
            info.type, info.mode, info.mtime = tarfile.DIRTYPE, 0o755, when
            tar.addfile(info)
        for n, data, x in files:
            info = tarfile.TarInfo("code/" + n)
            info.size, info.mode, info.mtime = len(data), 0o755 if x else 0o644, when
            tar.addfile(info, io.BytesIO(data))
    with open(deploy, "wb") as f, gzip.GzipFile(filename="", fileobj=f, mode="wb", compresslevel=9, mtime=when) as gz:
        gz.write(buf.getvalue())

    sums = "".join(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in (site, deploy))
    (out / "SHA256SUMS.txt").write_text(sums)
    print(f"{len(files)} files")
    for p in (site, deploy):
        print(f"{p.name}: {p.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
