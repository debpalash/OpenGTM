"""Offline backup/restore for a stopped OpenGTM Desktop engine."""
import fcntl
import json
import os
from pathlib import Path
import pwd
import sys
import tarfile
import tempfile

ROOT = Path("/var/lib/opengtm-desktop")
ITEMS = {"keys.json", "pg", "redis", "data"}


def restore():
    if any((ROOT / item).exists() for item in ITEMS):
        sys.exit("Restore needs a newly provisioned engine with no user data.")
    with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
        stage = Path(tmp)
        archive = tarfile.open(fileobj=sys.stdin.buffer, mode="r|gz")
        for member in archive:
            parts = Path(member.name).parts
            if not parts or parts[0] not in ITEMS or ".." in parts or not (member.isfile() or member.isdir()):
                sys.exit("Unexpected backup entry")
            archive.extract(member, stage, filter="data")
        if not all((stage / name).exists() for name in ITEMS) or (stage / "pg/PG_VERSION").read_text().strip() != "16":
            sys.exit("Incomplete or incompatible desktop backup.")
        metadata = json.loads((stage / "keys.json").read_text())
        if not all(metadata.get(k) for k in ("secret", "database", "setup", "browser", "internal", "redis")):
            sys.exit("Missing engine secrets.")
        for item, owner in (("pg", "postgres"), ("redis", "redis"), ("data", "opengtm")):
            directory = stage / item
            account = pwd.getpwnam(owner)
            for path in [directory, *directory.rglob("*")]:
                os.chown(path, account.pw_uid, account.pw_gid)
                path.chmod(0o700 if path.is_dir() else 0o600)
        (stage / "keys.json").chmod(0o600)
        # Publish through one rename so an interrupted restore cannot expose partial data.
        destination = ROOT / "restore-pending"
        if destination.exists():
            sys.exit("A restore is already staged.")
        stage.rename(destination)


def apply_pending():
    pending = ROOT / "restore-pending"
    if not pending.exists():
        return
    (ROOT / "jobs-paused").touch(mode=0o600)
    for name in ITEMS:
        source = pending / name
        if source.exists():
            if (ROOT / name).exists():
                sys.exit("Existing state conflicts with staged restore.")
            source.rename(ROOT / name)
    pending.rmdir()


def main():
    os.umask(0o077)
    ROOT.mkdir(mode=0o711, exist_ok=True)
    with (ROOT / "engine.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit("Stop the local engine and wait for it to finish draining first.")
        action = sys.argv[1]
        if action == "restore":
            restore()
        elif action == "resume-restored-jobs":
            apply_pending()
            (ROOT / "jobs-paused").unlink(missing_ok=True)
        elif action == "backup":
            if not all((ROOT / name).exists() for name in ITEMS):
                sys.exit("The local engine has no complete workspace to back up.")
            def regular(member):
                if not (member.isfile() or member.isdir()):
                    raise ValueError("Backup contains an unsupported link or special file: " + member.name)
                return member
            with tarfile.open(fileobj=sys.stdout.buffer, mode="w|gz") as archive:
                for name in sorted(ITEMS):
                    archive.add(ROOT / name, arcname=name, filter=regular)
        else:
            sys.exit("Unsupported maintenance action")


if __name__ == "__main__":
    main()
