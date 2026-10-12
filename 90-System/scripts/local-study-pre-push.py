#!/usr/bin/env python3
"""Prevent local intake from triggering the old automatic website publisher."""
import re
import subprocess
import sys


def git(*args):
    result = subprocess.run(
        ["git", *args], capture_output=True, text=True, timeout=10, check=False
    )
    if result.returncode:
        raise RuntimeError("Cannot verify the target main publication policy")
    return result.stdout


def website_source(name):
    return name in {
        "00-首页.md",
        "金句.md",
        "90-System/courses.md",
        "90-System/academic-calendar.md",
        "90-System/pending-items.md",
        ".github/workflows/publish-site.yml",
    } or name.startswith(
        ("10-Semester-1/", "11-Semester-2/", "90-System/Notion-Inbox/", "90-System/workbench/")
    )


def main():
    for line in sys.stdin:
        local_ref, local_sha, remote_ref, remote_sha = line.split()
        if remote_ref != "refs/heads/main":
            continue
        if set(local_sha) == {"0"} or set(remote_sha) == {"0"}:
            raise RuntimeError("Cannot verify a new or deleted main")
        policy = git("show", remote_sha + ":.github/workflows/publish-site.yml")
        if not re.search(r"^  push\s*:", policy, re.MULTILINE):
            continue
        names = git("diff", "--name-only", "-z", remote_sha, local_sha).split("\0")
        if any(website_source(name) for name in names):
            raise RuntimeError(
                "远端 main 仍会自动发布学习资料，已停止本次推送。"
                "Notion 和日历流程继续；先把学习记录推送到当前隔离分支。"
                "待网站发布策略经确认合并后再恢复 main 推送。"
            )
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (RuntimeError, ValueError, subprocess.TimeoutExpired) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
