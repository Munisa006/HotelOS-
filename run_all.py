"""Start all HotelOS services in subprocesses."""
import os
import signal
import socket
import subprocess
import sys
import time

services = [
    ("broker",       "broker_server/main.py",         9000),
    ("reception",    "services/reception/main.py",    8001),
    ("housekeeping", "services/housekeeping/main.py", 8002),
    ("room_service", "services/room_service/main.py", 8003),
    ("maintenance",  "services/maintenance/main.py",  8004),
    ("dashboard",    "dashboard/main.py",             8000),
]

procs = []


def port_is_busy(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.3)
        return sock.connect_ex(("127.0.0.1", port)) == 0


def pids_for_port(port: int) -> list[str]:
    if os.name == 'nt':
        try:
            result = subprocess.run(
                ["netstat", "-ano"],
                check=False,
                capture_output=True,
                text=True,
            )
            pids = []
            for line in result.stdout.splitlines():
                if f":{port}" in line and "LISTENING" in line:
                    parts = line.split()
                    if len(parts) >= 5:
                        pids.append(parts[-1].strip())
            return pids
        except FileNotFoundError:
            return []
    else:
        try:
            result = subprocess.run(
                ["lsof", "-tiTCP:%s" % port, "-sTCP:LISTEN"],
                check=False,
                capture_output=True,
                text=True,
            )
            return [pid.strip() for pid in result.stdout.splitlines() if pid.strip()]
        except FileNotFoundError:
            return []


def stop_existing_services():
    pids = sorted({pid for _, _, port in services for pid in pids_for_port(port)})
    if not pids:
        return
    print("Stopping existing HotelOS services on required ports...")
    for pid in pids:
        if pid == str(os.getpid()):
            continue
        try:
            os.kill(int(pid), signal.SIGTERM)
        except ProcessLookupError:
            pass
    deadline = time.time() + 5
    while time.time() < deadline:
        if not any(port_is_busy(port) for _, _, port in services):
            return
        time.sleep(0.2)
    for pid in pids:
        if pid == str(os.getpid()):
            continue
        try:
            os.kill(int(pid), signal.SIGKILL)
        except ProcessLookupError:
            pass


if any(port_is_busy(port) for _, _, port in services):
    stop_existing_services()

print("Starting HotelOS services...")
print("")

for name, path, port in services:
    print(f"  -> {name} (port {port})")
    p = subprocess.Popen([sys.executable, path])
    procs.append((name, p))
    time.sleep(1.5)

print("")
print("=" * 55)
print("HotelOS is running!")
print("=" * 55)
print("Dashboard: http://127.0.0.1:8000  (admin / admin123)")
print("Broker:    http://127.0.0.1:9000")
print("Reception: http://127.0.0.1:8001/docs")
print("Housekeep: http://127.0.0.1:8002/docs")
print("RoomServ:  http://127.0.0.1:8003/docs")
print("Maintain:  http://127.0.0.1:8004/docs")
print("")
print("Press Ctrl+C to stop all services.")
print("")

def cleanup(signum=None, frame=None):
    print("")
    print("Stopping all services...")
    for name, p in procs:
        try:
            p.terminate()
        except Exception:
            pass
    for name, p in procs:
        try:
            p.wait(timeout=5)
        except Exception:
            p.kill()
    sys.exit(0)

signal.signal(signal.SIGINT, cleanup)
signal.signal(signal.SIGTERM, cleanup)

try:
    while True:
        time.sleep(2)
        for name, p in procs:
            if p.poll() is not None:
                print(f"!! {name} stopped unexpectedly (exit code {p.returncode})")
except KeyboardInterrupt:
    cleanup()
