"""Apply compatible application components from a verified desktop runtime archive."""
import ctypes
import fcntl
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile

LIVE = Path("/opt/opengtm")
DATA = Path("/var/lib/opengtm-desktop")
FILES = {"api", "worker", "opengtm-scheduler", "opengtm-mcp", "opengtm-migrate", "engine.py", "maintenance.py"}


def swap(a, b):
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renameat2(-100, os.fsencode(a), -100, os.fsencode(b), 2):
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))


def apply(archive, expected_sha, expected_bytes, version):
    parts = tuple(int(part) for part in version.split("."))
    if len(parts) != 3 or any(part < 0 for part in parts):
        raise ValueError("Invalid component version")
    if Path("/etc/opengtm-engine").read_text().strip() != "opengtm-desktop-v1":
        raise ValueError("Incompatible desktop runtime")
    version_file = DATA / "pg/PG_VERSION"
    if version_file.exists() and version_file.read_text().strip() != "16":
        raise ValueError("Incompatible database version")
    with Path("/opt/.opengtm-update.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        installed = LIVE / ".components-version"
        if installed.exists() and tuple(map(int, installed.read_text().split("."))) > parts:
            raise ValueError("This runtime needs a newer desktop app")
        with tempfile.TemporaryDirectory(prefix=".opengtm-stage-", dir="/opt") as directory:
            stage = Path(directory)
            # Write only code into staging. Archive paths never select destinations.
            # Hash the full compressed stream before stopping a working engine.
            digest = hashlib.sha256()
            size = 0
            with tempfile.TemporaryFile(dir=stage) as verified:
                while block := archive.read(1024 * 1024):
                    size += len(block)
                    if size > expected_bytes:
                        raise ValueError("Runtime archive is too large")
                    digest.update(block)
                    verified.write(block)
                if size != expected_bytes or digest.hexdigest() != expected_sha:
                    raise ValueError("Runtime archive failed verification")
                marker = LIVE / ".package-sha256"
                if marker.exists() and marker.read_text().strip() == expected_sha:
                    return
                verified.seek(0)
                found = set()
                with tarfile.open(fileobj=verified, mode="r|gz") as contents:
                    for item in contents:
                        path = Path(item.name)
                        if path.parent != Path("opt/opengtm") or path.name not in FILES:
                            continue
                        if path.name in found or not item.isfile() or not 0 < item.size <= 128 << 20:
                            raise ValueError("Invalid runtime component")
                        found.add(path.name)
                        with contents.extractfile(item) as src, (stage / path.name).open("xb") as dst:
                            shutil.copyfileobj(src, dst)
                        (stage / path.name).chmod(0o755)
                if found != FILES:
                    raise ValueError("Runtime archive has missing components")
            live_copy = stage / "components"
            shutil.copytree(LIVE, live_copy, copy_function=os.link, symlinks=True)
            for name in FILES:
                (stage / name).replace(live_copy / name)
            new_marker = stage / "verified-sha256"
            new_marker.write_text(expected_sha)
            new_marker.replace(live_copy / ".package-sha256")
            version_file = stage / "component-version"
            version_file.write_text(version)
            version_file.replace(live_copy / ".components-version")
            control = str(LIVE / "engine.py")
            if subprocess.check_output([control, "status"], text=True).strip() == "ready":
                active = subprocess.check_output(["runuser", "-u", "postgres", "--", "/usr/lib/postgresql/16/bin/psql",
                    "-XqAt", "-h", str(DATA / "socket"), "-p", "43124", "-d", "postgres", "-c",
                    "SELECT EXISTS (SELECT 1 FROM jobs WHERE status='processing')"], text=True).strip()
                if active != "f":
                    raise ValueError("Local work is running. Reopen This computer after it finishes.")
                subprocess.run([control, "stop"], check=True)
            DATA.mkdir(exist_ok=True)
            with (DATA / "engine.lock").open("a") as engine_lock:
                fcntl.flock(engine_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                # Exchange whole directories, retaining the previous code outside
                # temporary storage. Every public live path is always complete.
                previous = Path(tempfile.mkdtemp(prefix="opengtm-before-" + version + "-", dir="/opt")) / "components"
                live_copy.rename(previous)
                try:
                    swap(LIVE, previous)
                except OSError:
                    previous.rename(live_copy)
                    raise


if __name__ == "__main__":
    try:
        apply(sys.stdin.buffer, sys.argv[1], int(sys.argv[2]), sys.argv[3])
    except (OSError, ValueError, subprocess.SubprocessError, tarfile.TarError) as exc:
        sys.exit("Local engine update failed. " + str(exc))
