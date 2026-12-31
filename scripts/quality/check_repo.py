#!/usr/bin/env python3
"""The parts of the quality standard no linter covers (docs/QUALITY.md).

    python3 scripts/quality/check_repo.py          links, file sizes, stray data files
    python3 scripts/quality/check_repo.py --age    also the age of the dated documents

Settings are in the quality*.json files beside this one, read together.
Standard library only.
"""

from __future__ import annotations

import datetime
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
LINK = re.compile(r"\]\(\s*<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\s*\)")
CODE = re.compile(r"<!--.*?-->|```.*?```|~~~.*?~~~|`[^`\n]*`", re.S)
ELSEWHERE = re.compile(r"[a-z][a-z0-9+.-]*:|#|/", re.I)
UNTIL = re.compile(r"until (\d{4}-\d{2}-\d{2})")
COMMENT = re.compile(r"^\s*(?://+!?|/?\*+|#+)\s(.*)", re.M)
# Words that are Dutch and not English, so one of them names the language.
DUTCH = re.compile(r"\b(het|een|niet|wordt|worden|zijn|deze|naar|maar|ook|geen|voor|moet|alleen|zodat|wel)\b", re.I)
CHECKED = re.compile(r"Last checked: (\d{4}-\d{2}-\d{2})")


def dead_links(root: Path, files: list[str], ignored: list[str]) -> list[str]:
    """Links in Markdown files to a file of this repository that is not there."""
    bad = []
    for name in files:
        if not name.endswith(".md") or any(name.startswith(prefix) for prefix in ignored):
            continue
        text = CODE.sub("", (root / name).read_text(encoding="utf-8", errors="replace"))
        for target in LINK.findall(text):
            path = target.split("#")[0].split("?")[0].replace("%20", " ")
            if path and not ELSEWHERE.match(target) and not ((root / name).parent / path).exists():
                bad.append(f"{name}: the link {target} leads nowhere")
    return bad


def oversized(sizes: dict[str, int], limit: int, caps: dict[str, int]) -> list[str]:
    """Files past the limit, or past the cap an older large file has of its own."""
    bad = [
        f"{name}: {lines} lines, the most allowed is {caps.get(name, limit)}. Move the new code into its own file"
        for name, lines in sorted(sizes.items())
        if lines > caps.get(name, limit)
    ]
    bad += [
        f"{name}: take its cap out of quality.json, the file is gone or within {limit} lines"
        for name in sorted(caps)
        if sizes.get(name, 0) <= limit
    ]
    return bad


def stray_data(files: list[str], kinds: list[str], allowed: list[str]) -> list[str]:
    """Drawings, spreadsheets and databases: how a customer's job gets into a repository."""
    return [
        f"{name}: job data stays out of the repository. If it is made up, add it to allowed_data in quality.json"
        for name in files
        if name.lower().endswith(tuple(kinds)) and not any(name.startswith(prefix) for prefix in allowed)
    ]


def out_of_date(root: Path, dated: dict[str, int], today: datetime.date) -> list[str]:
    """Documents whose "Last checked: YYYY-MM-DD" line is missing or older than allowed."""
    bad = []
    for name, days in sorted(dated.items()):
        found = CHECKED.search((root / name).read_text(encoding="utf-8")) if (root / name).is_file() else None
        if not found:
            bad.append(f"{name}: needs a line that reads Last checked: YYYY-MM-DD")
        elif (today - datetime.date.fromisoformat(found[1])).days > days:
            bad.append(f"{name}: last checked {found[1]}, more than {days} days ago")
    return bad


def expired_exceptions(text: str, today: datetime.date) -> list[str]:
    """Exceptions in deny.toml past their end date, or without one."""
    bad = []
    for line in text.splitlines():
        if line.lstrip().startswith("#") or "reason" not in line:
            continue
        end = UNTIL.search(line)
        if not end:
            bad.append(f"deny.toml: an exception needs an end date, until YYYY-MM-DD: {line.strip()}")
        elif today > datetime.date.fromisoformat(end[1]):
            bad.append(f"deny.toml: this exception has ended: {line.strip()}")
    return bad


def refused_licences(lock: dict, allowed: list[str], known: dict[str, str]) -> list[str]:
    """npm packages that ship with the app under a licence nobody agreed to."""
    bad = []
    for path, package in lock["packages"].items():
        name = path.rpartition("node_modules/")[2]
        if not path or package.get("dev"):
            continue
        licence = package.get("license") or known.get(name, "none stated")
        choices = licence.strip("()").split(" OR ")
        if not any(all(part in allowed for part in choice.split(" AND ")) for choice in choices):
            bad.append(f"{name}: its licence is {licence}. Read what it asks before adding it to quality.json")
    return bad


def dutch_comments(text: str) -> int:
    """Comment lines still in Dutch, the language this editor was first written in."""
    return sum(1 for words in COMMENT.findall(text) if len(DUTCH.findall(words)) > 1)


def read_settings(folder: Path) -> dict:
    """Every quality*.json together: lists and tables are joined."""
    joined: dict = {}
    for file in sorted(folder.glob("quality*.json")):
        for key, value in json.loads(file.read_text(encoding="utf-8")).items():
            if isinstance(value, list):
                joined[key] = joined.get(key, []) + value
            elif isinstance(value, dict):
                joined[key] = {**joined.get(key, {}), **value}
            else:
                joined[key] = value
    return joined


def main(arguments: list[str]) -> int:
    root = HERE.parent.parent
    settings = read_settings(HERE)
    listed = subprocess.check_output(["git", "ls-files", "-z"], cwd=root).decode("utf-8", "replace").split("\0")
    files = [name for name in listed if name and (root / name).is_file()]
    skipped = re.compile(settings["size_skipped"])
    sizes = {
        name: (root / name).read_bytes().count(b"\n")
        for name in files
        if name.endswith(tuple(settings["code"])) and not skipped.search(name)
    }
    bad = dead_links(root, files, settings["links_skipped"])
    bad += oversized(sizes, settings["size_limit"], settings["size_caps"])
    bad += stray_data(files, settings["data"], settings["allowed_data"])
    bad += expired_exceptions((root / "deny.toml").read_text(encoding="utf-8"), datetime.date.today())
    lock = json.loads((root / settings["npm_lock"]).read_text(encoding="utf-8"))
    bad += refused_licences(lock, settings["npm_licences"], settings["npm_licences_known"])
    dutch = sum(
        dutch_comments((root / name).read_text(encoding="utf-8", errors="replace"))
        for name in files
        if name.endswith(tuple(settings["code"]))
    )
    if dutch > settings["dutch_comments"]:
        bad.append(f"{dutch} comment lines are in Dutch, the most allowed is {settings['dutch_comments']}. Write new ones in English")
    if "--age" in arguments:
        bad += out_of_date(root, settings["dated"], datetime.date.today())
    for line in bad:
        print(line, file=sys.stderr)
    print(f"Quality check: {len(bad)} problems in {len(files)} files.")
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
