#!/usr/bin/env python3
"""
Navigraph-style Personal EFB Server (Zero external dependencies)
- Serves the EFB web app on 0.0.0.0:8080 (accessible from OPPO Pad Mini over LAN)
- Proxies SimBrief & AviationWeather METAR APIs to avoid browser CORS issues
- Uses Server-Sent Events (/api/events) for live MSFS 2024 telemetry push
"""

import base64
import json
import mimetypes
import os
import queue
import re
import socket
import threading
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE_DIR = Path(__file__).parent
PUBLIC_DIR = BASE_DIR / "public"
CHARTS_DIR = BASE_DIR / "charts"
DATA_DIR = BASE_DIR / "data"
CHARTS_DIR.mkdir(exist_ok=True)

# Load global OurAirports dataset (~5,000 large & medium airports + runways & frequencies)
AIRPORTS_FILE = DATA_DIR / "airports.json"
AIRPORT_DETAILS_FILE = DATA_DIR / "airport_details.json"
AIRPORTS_LIST = []
AIRPORTS_BY_ICAO = {}
AIRPORT_DETAILS = {}
AIRPORTS_GEOJSON_BYTES = b'{"type":"FeatureCollection","features":[]}'

if AIRPORT_DETAILS_FILE.exists():
    AIRPORT_DETAILS = json.loads(AIRPORT_DETAILS_FILE.read_text(encoding="utf-8"))

# Free public official European & community eAIP chart portals by ICAO prefix
EURO_EAIP_PORTALS = {
    "EG": ("英国 NATS 官方免费 eAIP", "https://www.aurora.nats.co.uk/htmlAIP/Publications/Current/html/index-en-GB.html"),
    "LF": ("法国 SIA 官方免费 eAIP", "https://www.sia.aviation-civile.gouv.fr/eaip"),
    "ED": ("德国 DFS 官方免费 Basic IFR AIP", "https://aip.dfs.de/BasicIFR/"),
    "EH": ("荷兰 LVNL 官方免费 eAIP", "https://eaip.lvnl.nl/"),
    "LE": ("西班牙 ENAIRE 官方免费 AIP", "https://aip.enaire.es/AIP/"),
    "LO": ("奥地利 Austro Control 免费 eAIP", "https://eaip.austrocontrol.at/"),
    "EB": ("比利时 skeyes 免费 eAIP", "https://ops.skeyes.be/html/belgocontrol_static/eaip/eAIP_Main/html/index-en-GB.html"),
    "EK": ("丹麦 Naviair 免费 eAIP", "https://aim.naviair.dk/"),
    "ES": ("瑞典 LFV 免费 eAIP", "https://aro.lfv.se/Editorial/View/IAIP"),
    "EN": ("挪威 Avinor 免费 eAIP", "https://aim-prod.avinor.no/"),
    "EF": ("芬兰 Fintraffic 免费 eAIP", "https://www.ais.fi/eaip/"),
    "EP": ("波兰 PANSA 免费 eAIP", "https://www.ais.pansa.pl/aip/"),
    "LK": ("捷克 ANS CR 免费 eAIP", "https://aim.rlp.cz/"),
    "LP": ("葡萄牙 NAV 免费 eAIP", "https://ais.nav.pt/"),
    "EI": ("爱尔兰 AirNav 免费 eAIP", "https://www.airnav.ie/air-traffic-management/aeronautical-information-management/aip-package"),
}

def get_public_chart_links(icao: str) -> list[dict]:
    links = []
    prefix = icao[:2]
    if prefix in EURO_EAIP_PORTALS:
        title, url = EURO_EAIP_PORTALS[prefix]
        links.append({"title": title, "url": url, "tag": "欧洲官方免费"})
    links.append({"title": f"ChartFox 社区免费航图 ({icao})", "url": f"https://chartfox.org/{icao}", "tag": "社区聚合"})
    links.append({"title": f"SkyVector 航图与机场资料 ({icao})", "url": f"https://skyvector.com/airport/{icao}", "tag": "公开资料"})
    return links

if AIRPORTS_FILE.exists():
    AIRPORTS_LIST = json.loads(AIRPORTS_FILE.read_text(encoding="utf-8"))
    AIRPORTS_BY_ICAO = {a["icao"].upper(): a for a in AIRPORTS_LIST}
    features = [
        {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [a["lon"], a["lat"]]},
            "properties": {
                "icao": a["icao"],
                "iata": a.get("iata", ""),
                "name": a.get("name", ""),
                "elev": a.get("elev", 0),
                "isLarge": a.get("type") == "large_airport",
            },
        }
        for a in AIRPORTS_LIST
    ]
    AIRPORTS_GEOJSON_BYTES = json.dumps(
        {"type": "FeatureCollection", "features": features}, ensure_ascii=False
    ).encode("utf-8")

clients_lock = threading.Lock()
sse_clients: set[queue.Queue] = set()

latest_telemetry = {
    "connected": False,
    "lat": 31.1434,
    "lon": 121.8052,
    "alt": 0,
    "hdg": 350,
    "gs": 0,
    "vs": 0,
    "source": "standby",
}


def get_lan_ip() -> str:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


def broadcast_telemetry(data: dict):
    payload = json.dumps({"type": "telemetry", "data": data})
    with clients_lock:
        for q in list(sse_clients):
            try:
                q.put_nowait(payload)
            except queue.Full:
                pass


def fetch_remote(url: str, timeout: int = 10) -> tuple[int, bytes, str]:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "PersonalEFB/1.0 (MSFS2024)"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        ctype = resp.headers.get("Content-Type", "application/json")
        return resp.status, resp.read(), ctype


class EFBHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _serve_file(self, path: Path):
        if not path.exists() or not path.is_file():
            self.send_error(404, "Not Found")
            return
        ctype, _ = mimetypes.guess_type(str(path))
        data = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        route = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if route == "/api/airports.geojson":
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(AIRPORTS_GEOJSON_BYTES)))
            self.send_header("Cache-Control", "public, max-age=3600")
            self.end_headers()
            self.wfile.write(AIRPORTS_GEOJSON_BYTES)
            return

        if route == "/api/airport":
            icao = (qs.get("icao", [""])[0]).strip().upper()
            ap = AIRPORTS_BY_ICAO.get(icao)
            if not ap:
                return self._send_json({"error": "未找到该机场"}, 404)
            det = AIRPORT_DETAILS.get(icao, {})
            return self._send_json(
                {
                    **ap,
                    "runways": det.get("runways", []),
                    "freqs": det.get("freqs", []),
                    "publicCharts": get_public_chart_links(icao),
                }
            )

        if route == "/api/simbrief":
            username = (qs.get("username", [""])[0]).strip()
            if not username:
                return self._send_json({"error": "请提供 SimBrief 用户名"}, 400)
            url = f"https://www.simbrief.com/api/xml.fetcher.php?username={urllib.parse.quote(username)}&json=1"
            try:
                status, body, ctype = fetch_remote(url)
                self.send_response(status)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except urllib.error.HTTPError as e:
                self._send_json({"error": f"SimBrief 返回错误 ({e.code})"}, e.code)
            except Exception as e:
                self._send_json({"error": f"请求 SimBrief 失败: {e}"}, 502)
            return

        if route == "/api/metar":
            icao = (qs.get("icao", [""])[0]).strip().upper()
            if not icao:
                return self._send_json({"error": "请提供机场 ICAO 代码"}, 400)
            url = f"https://aviationweather.gov/api/data/metar?ids={urllib.parse.quote(icao)}&format=json"
            try:
                status, body, ctype = fetch_remote(url)
                self.send_response(status)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except Exception as e:
                self._send_json({"error": f"获取 METAR 失败: {e}"}, 502)
            return

        if route == "/api/charts":
            icao = (qs.get("icao", [""])[0]).strip().upper()
            airport_dir = CHARTS_DIR / icao if icao else None
            if not airport_dir or not airport_dir.exists() or not airport_dir.is_dir():
                return self._send_json({"charts": []})

            def classify(rel_path: str) -> str:
                u = rel_path.upper()
                if any(k in u for k in ("/SID/", "SID", "DEP", "10-3")):
                    return "sid"
                if any(k in u for k in ("/STAR/", "STAR", "ARR", "10-2")):
                    return "star"
                if any(k in u for k in ("/APP/", "APP", "ILS", "RNAV", "RNP", "VOR", "LOC", "11-", "12-", "13-")):
                    return "app"
                if any(k in u for k in ("/TAXI/", "TAXI", "APT", "GND", "PARK", "10-9")):
                    return "taxi"
                return "app"

            files = []
            for f in sorted(airport_dir.rglob("*")):
                if f.is_file() and f.suffix.lower() in {".pdf", ".png", ".jpg", ".jpeg", ".webp"}:
                    rel = f.relative_to(airport_dir).as_posix()
                    files.append(
                        {
                            "name": f.stem,
                            "filename": f.name,
                            "category": classify("/" + rel),
                            "url": f"/charts/{icao}/{urllib.parse.quote(rel)}",
                        }
                    )
            return self._send_json({"charts": files})

        if route == "/api/events":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.end_headers()

            q: queue.Queue = queue.Queue(maxsize=32)
            with clients_lock:
                sse_clients.add(q)
            try:
                init_msg = json.dumps({"type": "telemetry", "data": latest_telemetry})
                self.wfile.write(f"data: {init_msg}\n\n".encode("utf-8"))
                self.wfile.flush()
                while True:
                    try:
                        msg = q.get(timeout=15)
                        self.wfile.write(f"data: {msg}\n\n".encode("utf-8"))
                        self.wfile.flush()
                    except queue.Empty:
                        self.wfile.write(b": keepalive\n\n")
                        self.wfile.flush()
            except Exception:
                pass
            finally:
                with clients_lock:
                    sse_clients.discard(q)
            return

        if route.startswith("/charts/"):
            rel = urllib.parse.unquote(route[len("/charts/"):])
            target = (CHARTS_DIR / rel).resolve()
            if str(target).startswith(str(CHARTS_DIR.resolve())):
                return self._serve_file(target)
            return self.send_error(403)

        rel_path = "index.html" if route == "/" else route.lstrip("/")
        target = (PUBLIC_DIR / rel_path).resolve()
        if str(target).startswith(str(PUBLIC_DIR.resolve())):
            return self._serve_file(target)
        return self.send_error(404)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/telemetry":
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            try:
                data = json.loads(raw.decode("utf-8"))
                latest_telemetry.update(data)
                latest_telemetry["connected"] = True
                broadcast_telemetry(latest_telemetry)
                return self._send_json({"ok": True})
            except Exception as e:
                return self._send_json({"error": str(e)}, 400)

        if parsed.path == "/api/charts/upload":
            length = int(self.headers.get("Content-Length", "0"))
            if length > 30 * 1024 * 1024:
                return self._send_json({"error": "文件过大（最大 30MB）"}, 413)
            raw = self.rfile.read(length)
            try:
                body = json.loads(raw.decode("utf-8"))
                icao = re.sub(r"[^A-Z0-9]", "", str(body.get("icao", "")).upper())
                cat = str(body.get("category", "app")).upper()
                if cat not in {"SID", "STAR", "APP", "TAXI"}:
                    cat = "APP"
                orig_name = Path(str(body.get("filename", "chart.pdf"))).name
                safe_name = re.sub(r"[^\w.\-\u4e00-\u9fff ]+", "_", orig_name)
                b64 = str(body.get("dataBase64", ""))
                if not icao or not b64:
                    return self._send_json({"error": "缺少机场代码或文件内容"}, 400)
                file_bytes = base64.b64decode(b64)
                dest_dir = CHARTS_DIR / icao / cat
                dest_dir.mkdir(parents=True, exist_ok=True)
                dest_file = dest_dir / safe_name
                dest_file.write_bytes(file_bytes)
                return self._send_json({"ok": True, "saved": f"{icao}/{cat}/{safe_name}"})
            except Exception as e:
                return self._send_json({"error": f"上传失败: {e}"}, 400)

        return self.send_error(404)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8080"))
    lan_ip = get_lan_ip()
    print("=" * 56)
    print("  SkyNav EFB Server (Navigraph-style Prototype)")
    print(f"  本机访问:          http://localhost:{port}")
    print(f"  OPPO Pad Mini访问: http://{lan_ip}:{port}")
    print("=" * 56)
    server = ThreadingHTTPServer(("0.0.0.0", port), EFBHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n服务已停止。")
