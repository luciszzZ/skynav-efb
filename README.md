# SkyNav EFB

A free, open-source, lightweight Electronic Flight Bag (EFB) web application for **Microsoft Flight Simulator 2024 (MSFS 2024)**, designed for compact tablets (such as OPPO Pad Mini) and desktop browsers.

## Features
- **Bilingual Dark Aviation & Satellite Map**: Powered by MapLibre GL, OpenFreeMap vector tiles, and Esri World Imagery, featuring bilingual city labels (Chinese on top, smaller English underneath).
- **European Aeronautical Overlay**: Integrates free **OpenFlightmaps (OFM)** airspace, CTR/TMA, and navaid overlays.
- **Global Airport Database**: Built-in OurAirports dataset (~5,000 large & medium airports) with real runway dimensions, radio frequencies, and live METAR weather.
- **SimBrief Flight Plan Integration**: One-click import of active SimBrief OFP routes, waypoints, and flight metrics.
- **MSFS 2024 Live Tracking**: Lightweight Python `SimConnect` bridge (`simconnect_bridge.py`) streaming live aircraft position, altitude, heading, and ground speed over LAN.
- **In-App Chart Viewer**: Categorized `SID / STAR / APP / TAXI` viewer with local PDF/image upload support.

## Quick Start

### 1. Start the EFB Server (Zero external dependencies)
```bash
python3 server.py
```
Open `http://localhost:8080` on your PC, or `http://<YOUR_LAN_IP>:8080` on your tablet over the same Wi-Fi network.

### 2. Connect to MSFS 2024 (Windows)
```bash
pip install SimConnect
python simconnect_bridge.py
```

## Disclaimer
For flight simulation use only. Not for real-world navigation.
