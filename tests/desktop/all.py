"""Run Desktop suites side by side. Each has its own temporary profile, server and repositories.

Usage: python3 tests/desktop/all.py APP CHECKOUT CLI [--jobs N] [SUITE ...]
"""

import argparse
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from time import monotonic, sleep

# Longest first, so a slow suite doesn't start last. "-offline" suites run without a server.
SUITES = [
    "git",
    "dashboard",
    "diff-write",
    "default",
    "search",
    "pr-live",
    "groups",
    "comments",
    "reader",
    "decisions",
    "activity",
    "recovery",
    "review",
    "changes",
    "diff-review",
    "actions",
    "pr-diff",
    "sidebar-offline",
    "moves",
    "sidebar",
    "inbox",
    "settings",
    "bulk-stage",
    "linear",
    "images",
    "groups-offline",
    "activity-offline",
]


def run(suite, args):
    name = suite.removesuffix("-offline")
    command = [sys.executable, Path(__file__).with_name("run.py"), args.app, args.checkout]
    if name == suite:
        command += ["--cli", args.cli]
    if name != "default":
        command.append("--" + name)
    started = monotonic()
    result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, check=False)
    return suite, result, monotonic() - started


parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
parser.add_argument("app", type=Path)
parser.add_argument("checkout", type=Path)
parser.add_argument("cli", type=Path)
parser.add_argument("suites", nargs="*", metavar="SUITE", help="All by default: " + ", ".join(SUITES))
# Some scripts replay in real time, so a busy machine makes them miss their moments.
parser.add_argument("--jobs", type=int, default=max(1, min(12, (os.cpu_count() or 2) - 2)))
args = parser.parse_args()
if unknown := set(args.suites) - set(SUITES):
    parser.error("Unknown suites: " + ", ".join(sorted(unknown)))

chosen = [suite for suite in SUITES if not args.suites or suite in args.suites]
started = monotonic()
failed = []
with ThreadPoolExecutor(max_workers=max(1, args.jobs)) as pool:
    pending = []
    for i, suite in enumerate(chosen):
        # Servers and windows are busiest while they start.
        if 0 < i < args.jobs:
            sleep(1)
        pending.append(pool.submit(run, suite, args))
    for done in as_completed(pending):
        suite, result, seconds = done.result()
        print("FAIL" if result.returncode else "ok  ", f"{suite} ({seconds:.0f}s)", flush=True)
        if result.returncode:
            failed.append(suite)
            print("\n".join(result.stdout.splitlines()[-25:]), flush=True)
print(f"{len(chosen) - len(failed)} passed, {len(failed)} failed in {monotonic() - started:.0f}s", flush=True)
if failed:
    print("Failed:", ", ".join(failed))
    sys.exit(1)
