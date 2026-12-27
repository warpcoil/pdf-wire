#!/usr/bin/env python3
"""Validate PDF Wire's exports with veraPDF against PDF/UA-1.

    python verapdf-check.py .cache/exports/*.pdf .cache/remediated/*.pdf

Runs `verapdf` if it's on the PATH (as in CI), otherwise the official
verapdf/cli Docker image. The rule each file must meet:

- A file that claims PDF/UA (pdfuaid:part in its XMP) must pass every rule.
- A file that doesn't claim it (tag in place, when the original's fonts aren't
  embedded) may fail only the rules that explain why it doesn't: the missing
  PDF/UA identification (clause 5) and the unembedded fonts (7.21.4.1).
  Any other failure is a fault in what PDF Wire wrote.

Exits 1 if any file breaks its rule. --json FILE also keeps veraPDF's report.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys

VERAPDF_IMAGE = "verapdf/cli:v1.30.4"
EXPLAINED_WITHOUT_CLAIM = {"5", "7.21.4.1"}


def run_verapdf(files):
    args = ["-f", "ua1", "--format", "json", "--maxfailuresdisplayed", "5"]
    if shutil.which("verapdf"):
        cmd = ["verapdf", *args, *files]
    else:
        root = os.path.commonpath([os.path.dirname(os.path.abspath(f)) for f in files])
        rel = [os.path.relpath(os.path.abspath(f), root) for f in files]
        cmd = ["docker", "run", "--rm", "-v", f"{root}:/data:ro", "-w", "/data", VERAPDF_IMAGE, *args, *rel]
    p = subprocess.run(cmd, capture_output=True, text=True)
    if not p.stdout.strip():
        sys.exit(f"veraPDF produced no report (exit {p.returncode}):\n{p.stderr[-2000:]}")
    return json.loads(p.stdout)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("files", nargs="+")
    ap.add_argument("--json", help="also write veraPDF's JSON report here")
    a = ap.parse_args()
    report = run_verapdf(a.files)
    if a.json:
        with open(a.json, "w") as f:
            json.dump(report, f, indent=1)
    jobs = report["report"]["jobs"]
    bad = 0
    for job in jobs:
        name = os.path.basename(job["itemDetails"]["name"])
        vr = job.get("validationResult")
        vr = vr[0] if isinstance(vr, list) and vr else vr
        if not vr:
            bad += 1
            print(f"FAIL  {name}: veraPDF couldn't validate it ({job.get('taskException') or 'no result'})")
            continue
        rules = vr["details"].get("ruleSummaries", [])
        failed = {r["clause"] for r in rules}
        claims = "5" not in failed
        if vr["compliant"]:
            print(f"pass  {name}: PDF/UA-1 compliant")
            continue
        unexplained = [r for r in rules if claims or r["clause"] not in EXPLAINED_WITHOUT_CLAIM]
        if not unexplained:
            print(f"pass  {name}: no PDF/UA claim; fails only {', '.join(sorted(failed))} as expected")
            continue
        bad += 1
        print(f"FAIL  {name}: {'claims PDF/UA but ' if claims else ''}fails {len(unexplained)} rule(s)")
        for r in unexplained:
            print(f"        {r['clause']}-{r['testNumber']}: {r['description']}")
            for c in r.get("checks", [])[:2]:
                print(f"          {c.get('errorMessage') or ''}  [{(c.get('context') or '')[:120]}]")
    print(f"{len(jobs) - bad}/{len(jobs)} files passed veraPDF {report['report'].get('buildInformation', {}).get('releaseDetails', [{}])[0].get('version', '')} (PDF/UA-1)".rstrip())
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
