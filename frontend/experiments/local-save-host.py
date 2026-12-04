"""Run a disposable, loopback-only Gitea save repository. Requires gitea on PATH."""
import argparse
import base64
import getpass
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
import urllib.error
import urllib.request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gitea", default="gitea")
    parser.add_argument("--port", type=int, default=31749)
    args = parser.parse_args()
    os.umask(0o077)
    origin = f"http://127.0.0.1:{args.port}"
    with tempfile.TemporaryDirectory(prefix="speedreader-git-") as work:
        root = Path(work)
        config = root / "app.ini"
        config.write_text(f"""RUN_USER = {getpass.getuser()}
RUN_MODE = prod
[server]
HTTP_ADDR = 127.0.0.1
HTTP_PORT = {args.port}
ROOT_URL = {origin}/
APP_DATA_PATH = {root}/data
DISABLE_SSH = true
[database]
DB_TYPE = sqlite3
PATH = {root}/git.db
[repository]
ROOT = {root}/repositories
[security]
INSTALL_LOCK = true
[service]
DISABLE_REGISTRATION = true
[cors]
ENABLED = true
ALLOW_DOMAIN = http://localhost:5173,http://127.0.0.1:5173
METHODS = GET,POST,PUT,OPTIONS
HEADERS = Authorization,Content-Type
[log]
LEVEL = Warn
""")
        flags = ["-w", work, "-c", str(config)]
        with (root / "server.log").open("w") as log:
            server = subprocess.Popen([args.gitea, "web", *flags], stdout=log, stderr=log)
            try:
                for _ in range(100):
                    if server.poll() is not None:
                        raise RuntimeError("Gitea failed to start. Check the port and Gitea installation.")
                    try:
                        urllib.request.urlopen(origin + "/api/v1/version", timeout=1).close()
                        break
                    except urllib.error.URLError:
                        time.sleep(0.1)
                else:
                    raise RuntimeError("Gitea startup timed out.")
                password = secrets.token_urlsafe(32)
                user = "syncuser"
                subprocess.run([args.gitea, "admin", "user", "create", *flags, "--username", user,
                                "--email", "sync@localhost.invalid", "--password", password,
                                "--must-change-password=false"], check=True, stdout=log)
                auth = base64.b64encode(f"{user}:{password}".encode()).decode()
                request = urllib.request.Request(origin + "/api/v1/user/repos",
                    data=json.dumps(dict(name="saves", private=True, auto_init=True)).encode(),
                    headers={"Content-Type": "application/json", "Authorization": "Basic " + auth})
                urllib.request.urlopen(request, timeout=15).close()
                key = subprocess.check_output([args.gitea, "admin", "user", "generate-access-token",
                    *flags, "--username", user, "--token-name", "device", "--scopes", "write:repository", "--raw"],
                    text=True).strip().splitlines()[-1]
                (root / "device-token").write_text(key)
                print(f"Repository: {origin}/{user}/saves\nDevice token file: {root}/device-token\n"
                      "Ctrl-C stops the host and removes this disposable repository.", flush=True)
                server.wait()
            except KeyboardInterrupt:
                pass
            finally:
                server.terminate()
                server.wait()


if __name__ == "__main__":
    main()
