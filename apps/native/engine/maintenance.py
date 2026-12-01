"""Offline backup/restore and server import for a stopped OpenGTM Desktop engine."""
import fcntl
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time

ROOT = Path("/var/lib/opengtm-desktop")
ITEMS = {"keys.json", "pg", "redis", "data"}
BIN = Path("/opt/opengtm")
PG = Path("/usr/lib/postgresql/16/bin")
ENV = {"PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8"}
COUNTS = ("SELECT table_name || '=' || (xpath('/row/c/text()', query_to_xml(format("
          "'SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text "
          "FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1")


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


def import_server():
    """Build a desktop workspace from a Compose server's `pg_dump -Fc` archive.

    Standard input carries one JSON line with the server's encryption keys, then the archive. The
    archive is restored into a new private cluster and brought to this engine's schema version. The
    result is staged like a restored backup, so the first start reviews it with jobs paused.
    """
    if any((ROOT / item).exists() for item in ITEMS) or (ROOT / "restore-pending").exists():
        sys.exit("Import needs a newly provisioned engine with no user data.")
    try:
        header = json.loads(sys.stdin.buffer.readline(65536))
        secret, master = header["secret"], header.get("master") or ""
        if not (isinstance(secret, str) and isinstance(master, str)) or len(secret.encode()) < 32:
            raise ValueError
    except (ValueError, KeyError, TypeError):
        sys.exit("Missing server SECRET_KEY.")
    account = pwd.getpwnam("postgres")
    postgres = dict(cwd="/", user=account.pw_uid, group=account.pw_gid, extra_groups=[])
    # A first start sets this mode. The database user has to reach the stage before one.
    ROOT.chmod(0o711)
    with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
        stage = Path(tmp)
        stage.chmod(0o711)
        work = stage / "work"
        for directory in (stage / "pg", work):
            directory.mkdir(mode=0o700)
            os.chown(directory, account.pw_uid, account.pw_gid)
        dump, log = work / "server.dump", work / "postgres.log"
        with dump.open("wb") as out:
            shutil.copyfileobj(sys.stdin.buffer, out)
        os.chown(dump, account.pw_uid, account.pw_gid)
        with dump.open("rb") as archive:
            if archive.read(5) != b"PGDMP":
                sys.exit("Expected a PostgreSQL custom-format archive (pg_dump -Fc).")

        def run(command, failure=None, **env):
            result = subprocess.run([str(part) for part in command], stdin=subprocess.DEVNULL,
                                    capture_output=True, text=True, env=dict(ENV, **env), **postgres)
            if result.returncode:
                sys.exit(f"{failure or Path(command[0]).name + ' failed'}: {result.stderr.strip()[-2000:]}")
            return result.stdout

        def sql(statement):
            return run([PG / "psql", "-h", work, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-AtXq", "-c", statement])

        # The same cluster options as a first start of the engine (engine.py).
        run([PG / "initdb", "-D", stage / "pg", "--encoding=UTF8", "--locale=C.UTF-8",
             "--auth-local=peer", "--auth-host=scram-sha-256"])
        with log.open("ab") as output:
            server = subprocess.Popen([str(PG / "postgres"), "-D", str(stage / "pg"), "-k", str(work),
                                       "-c", "listen_addresses="], env=ENV, stdin=subprocess.DEVNULL,
                                      stdout=output, stderr=output, start_new_session=True, **postgres)
        try:
            until = time.monotonic() + 60
            while subprocess.run([str(PG / "pg_isready"), "-h", str(work)], env=ENV,
                                 stdout=subprocess.DEVNULL, **postgres).returncode:
                if server.poll() is not None or time.monotonic() > until:
                    sys.exit("The import database did not start: " + log.read_text(errors="replace")[-2000:])
                time.sleep(0.25)
            # Roles are cluster-level, so the archive's grants name them without creating them. The
            # migrator below gives the runtime role its login and this engine's password.
            sql("CREATE ROLE yupcha_app NOLOGIN NOSUPERUSER NOBYPASSRLS INHERIT;"
                "CREATE ROLE yupcha_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS INHERIT")
            # Default privileges belong to the server's owner role, which does not exist here. Leave
            # them out and grant the same defaults for this engine's owner after the restore.
            listing = work / "archive.list"
            listing.write_text("".join(line for line in run([PG / "pg_restore", "--list", dump]).splitlines(True)
                                       if not re.match(r"\d+; \d+ \d+ DEFAULT ACL ", line)))
            os.chown(listing, account.pw_uid, account.pw_gid)
            run([PG / "pg_restore", "-h", work, "-d", "postgres", "--no-owner", "--exit-on-error",
                 "--single-transaction", "--use-list", listing, dump])
            if sql("SELECT to_regclass('public.goose_db_version') IS NOT NULL").strip() != "t":
                sys.exit("This archive is not from a current OpenGTM server (no goose_db_version table). "
                         "Upgrade the server to the Go runtime first, then take a new backup.")
            source = int(sql("SELECT coalesce(max(version_id), 0) FROM public.goose_db_version"))
            latest = int(re.search(r"latest=(\d+)", run([BIN / "opengtm-migrate", "version"])).group(1))
            if source < 1:
                sys.exit("This archive has no applied OpenGTM schema version.")
            if source > latest:
                sys.exit(f"The server schema (version {source}) is newer than this OpenGTM Desktop supports "
                         f"(version {latest}). Update OpenGTM Desktop, then import again.")
            sql("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO yupcha_app;"
                "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO yupcha_app")
            before = sql(COUNTS)
            generated = {name: secrets.token_hex(32) for name in ("database", "redis", "internal", "browser", "setup")}
            # Apply the migrations this engine adds now, so an incompatible archive fails before
            # anything is published.
            run([BIN / "opengtm-migrate", "up"], "The schema upgrade failed",
                DATABASE_URL=f"postgresql:///postgres?host={work}", YUPCHA_PROVISION_RUNTIME_ROLE="1",
                YUPCHA_RUNTIME_DB_PASSWORD=generated["database"])
            target = int(sql("SELECT coalesce(max(version_id), 0) FROM public.goose_db_version"))
            run([PG / "pg_ctl", "stop", "-D", stage / "pg", "-m", "fast", "-w", "-t", "120"])
        finally:
            if server.poll() is None:
                os.killpg(server.pid, 9)
            server.wait()
        shutil.rmtree(work)
        for item, owner in (("redis", "redis"), ("data", "opengtm")):
            (stage / item).mkdir(mode=0o700)
            os.chown(stage / item, pwd.getpwnam(owner).pw_uid, pwd.getpwnam(owner).pw_gid)
        # The server's keys keep its saved secrets readable. Every other credential is new.
        keys = dict(generated, secret=secret, **({"master": master} if master else {}))
        (stage / "keys.json").write_text(json.dumps(keys))
        (stage / "keys.json").chmod(0o600)
        stage.chmod(0o700)
        stage.rename(ROOT / "restore-pending")
    # Row counts as restored, before this engine's migrations and before any service starts.
    print(json.dumps({"schema": {"server": source, "desktop": target},
                      "tables": dict(line.rsplit("=", 1) for line in before.splitlines())}))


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
        elif action == "import-server":
            import_server()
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
