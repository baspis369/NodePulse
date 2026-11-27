"""NodePulse agentless collector for Linux systems with Python 3."""
import json
import os
import platform
import re
import stat
import subprocess
import time


def command(argv):
    data = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          timeout=6, check=True)
    raw = data.stdout + (data.stderr if argv[:2] == ["docker", "logs"] else b"")
    return raw[-65536:].decode(errors="replace").strip()


def read(name):
    with open(name, encoding="utf-8") as handle:
        return handle.read()


DIAGNOSTICS = {"uptime": ["uptime"], "kernel": ["uname", "-srmo"],
               "filesystem": ["df", "-hP", "/"], "load": ["cat", "/proc/loadavg"]}


def operate(req):
    op = req["op"]
    action, arg = op["action"], op["arg"]
    modules = req["config"]["modules"]
    if modules["files"] and action == "diagnose" and arg in DIAGNOSTICS:
        return command(DIAGNOSTICS[arg])
    if modules["files"] and req["root"]:
        if action == "list":
            with os.scandir(req["root"]) as entries:
                return "\n".join(e.name for e in entries if e.is_file(follow_symlinks=False))[:65536]
        if action == "tail" and re.fullmatch(r"[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,126}", arg):
            fd = os.open(os.path.join(req["root"], arg), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            try:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode):
                    raise ValueError("regular file required")
                os.lseek(fd, max(0, info.st_size - 32768), os.SEEK_SET)
                return os.read(fd, 32768).decode(errors="replace")
            finally:
                os.close(fd)
    if modules["docker"] and action in ("start", "stop", "restart", "logs") and re.fullmatch(r"[a-f0-9]{12,64}", arg):
        return command(["docker", action] + (["--tail", "100"] if action == "logs" else []) + [arg])
    raise ValueError("unsupported operation")


def counters():
    cpu = list(map(int, read("/proc/stat").splitlines()[0].split()[1:9]))
    rx, tx = 0, 0
    for line in read("/proc/net/dev").splitlines()[2:]:
        name, data = line.split(":")
        if name.strip() != "lo":
            values = data.split()
            rx += int(values[0])
            tx += int(values[8])
    return sum(cpu), cpu[3] + cpu[4], rx, tx, time.monotonic()


def collect(req):
    cfg = req["config"]
    m = cfg["modules"]
    s = {"host": platform.node(), "os": platform.system() + " " + platform.release(),
         "arch": platform.machine(), "uptime": float(read("/proc/uptime").split()[0]), "errors": []}

    def field(name, get):
        try:
            s[name] = get()
        except (ValueError, OSError, subprocess.SubprocessError, KeyError) as exc:
            s["errors"].append({"source": name, "message": type(exc).__name__})

    if m["metrics"]:
        old = counters()
        time.sleep(0.5)
        total, idle, rx, tx, elapsed = [b - a for a, b in zip(old, counters())]
        mem = {k: int(v.split()[0]) * 1024 for k, v in (l.split(":") for l in read("/proc/meminfo").splitlines())}
        disk = os.statvfs("/")
        s.update(cpuPct=100 * (1 - idle / total) if total else None,
                 loadAvg=os.getloadavg(), memTotalBytes=mem["MemTotal"],
                 memUsedBytes=mem["MemTotal"] - mem["MemAvailable"],
                 diskUsedPct=100 * (1 - disk.f_bfree / disk.f_blocks),
                 netRxBps=max(0, rx / elapsed), netTxBps=max(0, tx / elapsed))
    if m["processes"]:
        def processes():
            lines = command(["ps", "-eo", "pid=,pcpu=,pmem=,comm=", "--sort=-pcpu"]).splitlines()
            return [dict(pid=int(pid), cpu=float(cpu), mem=float(mem), name=name)
                    for pid, cpu, mem, name in (line.split(None, 3) for line in lines[:100])]
        def services():
            lines = command(["systemctl", "list-units", "--type=service", "--all", "--plain",
                             "--no-legend", "--no-pager"]).splitlines()
            return [dict(name=p[0], state=p[2], sub=p[3]) for p in (l.split() for l in lines[:150]) if len(p) >= 4]
        field("topProcesses", processes)
        field("services", services)
    if m["docker"]:
        def containers():
            lines = command(["docker", "ps", "-a", "--format", "{{json .}}"]).splitlines()
            return [dict(id=v["ID"], name=v["Names"], state=v["State"], image=v["Image"])
                    for v in (json.loads(l) for l in lines[:150])]
        field("containers", containers)
    if m["plugins"]:
        s["pluginResults"] = {}
        for p in cfg["plugins"]:
            if p["enabled"] and p["commandKey"] in ("load", "uptime", "filesystem"):
                try:
                    s["pluginResults"][p["id"]] = command(DIAGNOSTICS[p["commandKey"]])
                except (OSError, subprocess.SubprocessError):
                    s["pluginResults"][p["id"]] = "取得失敗"
    return s
