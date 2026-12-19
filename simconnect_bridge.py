#!/usr/bin/env python3
"""
MSFS 2024 SimConnect Bridge
在运行 MSFS 2024 的 Windows 电脑上运行此脚本：
  pip install SimConnect
  python simconnect_bridge.py

它会每 0.4 秒从 MSFS 2024 读取飞机实时经纬度、高度、航向、地速，
推送给本地 server.py，从而实时同步到 OPPO Pad Mini 上的 EFB 地图。
"""

import json
import math
import time
import urllib.request

SERVER_URL = "http://127.0.0.1:8080/api/telemetry"
INTERVAL_SEC = 0.4


def push_telemetry(payload: dict):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        SERVER_URL,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=2):
        pass


def main():
    try:
        from SimConnect import SimConnect, AircraftRequests
    except ImportError:
        print("未安装 SimConnect 库。请在 Windows 上运行: pip install SimConnect")
        return

    print("正在连接 MSFS 2024 (SimConnect)...")
    while True:
        try:
            sm = SimConnect()
            aq = AircraftRequests(sm, _time=200)
            print("已连接到 MSFS 2024！开始向 EFB 推送飞机位置...")
            while True:
                lat = aq.get("PLANE_LATITUDE")
                lon = aq.get("PLANE_LONGITUDE")
                alt = aq.get("PLANE_ALTITUDE")
                hdg = aq.get("PLANE_HEADING_DEGREES_TRUE")
                gs = aq.get("GROUND_VELOCITY")
                vs = aq.get("VERTICAL_SPEED")

                if lat is not None and lon is not None:
                    # SimConnect 某些版本返回弧度，若绝对值较小则按需处理
                    hdg_deg = hdg if hdg is not None else 0
                    if abs(hdg_deg) <= 2 * math.pi + 0.01 and hdg_deg != 0:
                        hdg_deg = math.degrees(hdg_deg)

                    payload = {
                        "lat": float(lat),
                        "lon": float(lon),
                        "alt": float(alt or 0),
                        "hdg": float(hdg_deg) % 360,
                        "gs": float(gs or 0),
                        "vs": float(vs or 0),
                        "source": "msfs2024",
                    }
                    try:
                        push_telemetry(payload)
                    except Exception:
                        pass
                time.sleep(INTERVAL_SEC)
        except Exception as e:
            print(f"SimConnect 连接中断或 MSFS 2024 未启动 ({e})，3 秒后重试...")
            time.sleep(3)


if __name__ == "__main__":
    main()
