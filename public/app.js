(() => {
  // --- State ---
  const state = {
    satelliteMode: true,
    ofmEnabled: true,
    radarEnabled: false,
    followAircraft: false,
    trackUp: false,
    bilingualLabels: true,
    showWaypointLabels: true,
    demoMode: false,
    demoTimer: null,
    demoProgress: 0,
    routeWaypoints: [],
    wptMarkers: [],
    currentAirportIcao: "",
    currentProcCat: "sid",
    currentLocalCharts: [],
    activeOverlayId: null,
    aircraft: {
      lat: 31.1434,
      lon: 121.8052,
      alt: 0,
      hdg: 335,
      gs: 0,
      connected: false,
    },
  };

  // --- Map Initialization (OpenFreeMap Dark Vector + Satellite Terrain Layer) ---
  const map = new maplibregl.Map({
    container: "map",
    style: "https://tiles.openfreemap.org/styles/dark",
    center: [119.5, 35.6],
    zoom: 5.5,
    pitch: 0,
    attributionControl: false,
  });

  map.addControl(new maplibregl.NavigationControl({ showCompass: true, showZoom: true }), "bottom-right");

  // --- Navigraph-style Pink Aircraft Pointer ---
  const acEl = document.createElement("div");
  acEl.className = "aircraft-marker";
  acEl.innerHTML = `
    <svg viewBox="0 0 36 36" width="34" height="34" style="filter: drop-shadow(0 2px 6px rgba(0,0,0,0.75));">
      <polygon points="18,3 30,30 18,24 6,30" fill="#ec4899" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/>
    </svg>
  `;
  const aircraftMarker = new maplibregl.Marker({
    element: acEl,
    rotationAlignment: "map",
    pitchAlignment: "map",
  })
    .setLngLat([state.aircraft.lon, state.aircraft.lat])
    .addTo(map);

  // --- Insert Satellite / Terrain Basemap Below Labels & Boundaries ---
  function initSatelliteTerrainLayer() {
    if (map.getSource("esri-satellite")) return;
    map.addSource("esri-satellite", {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 18,
    });

    // Insert right below the first boundary or symbol layer so borders & Chinese/English city names stay on top
    const layers = map.getStyle().layers || [];
    let beforeId = undefined;
    for (const l of layers) {
      const id = l.id.toLowerCase();
      if (l.type === "symbol" || id.includes("boundary") || id.includes("admin")) {
        beforeId = l.id;
        break;
      }
    }

    map.addLayer(
      {
        id: "esri-satellite-layer",
        type: "raster",
        source: "esri-satellite",
        layout: {
          visibility: state.satelliteMode ? "visible" : "none",
        },
        paint: {
          "raster-brightness-min": 0.04,
          "raster-brightness-max": 0.78,
          "raster-contrast": 0.12,
          "raster-saturation": -0.1,
        },
      },
      beforeId
    );

    // OpenFlightmaps (OFM) Free European Aeronautical Overlay (Airspace, CTR/TMA, VOR/NDB)
    if (!map.getSource("ofm-aero")) {
      map.addSource("ofm-aero", {
        type: "raster",
        tiles: [
          "https://nwy-tiles-api.prod.newaydata.com/tiles/{z}/{x}/{y}.png?path=latest/aero/latest",
        ],
        tileSize: 256,
        minzoom: 4,
        maxzoom: 12,
      });

      map.addLayer(
        {
          id: "ofm-aero-layer",
          type: "raster",
          source: "ofm-aero",
          layout: {
            visibility: state.ofmEnabled ? "visible" : "none",
          },
          paint: {
            "raster-opacity": 0.78,
          },
        },
        beforeId
      );
    }
  }

  // --- Live Weather Radar (RainViewer Free Public API) ---
  async function setRadarVisible(enabled) {
    state.radarEnabled = enabled;
    document.getElementById("btn-radar").classList.toggle("active", enabled);
    document.getElementById("toggle-radar").checked = enabled;

    if (!enabled) {
      if (map.getLayer("rainviewer-radar")) {
        map.setLayoutProperty("rainviewer-radar", "visibility", "none");
      }
      return;
    }

    if (map.getLayer("rainviewer-radar")) {
      map.setLayoutProperty("rainviewer-radar", "visibility", "visible");
      return;
    }

    try {
      const resp = await fetch("https://api.rainviewer.com/public/weather-maps.json");
      const data = await resp.json();
      const past = data?.radar?.past || [];
      if (!past.length) return;
      const latest = past[past.length - 1];
      const tileUrl = `${data.host}${latest.path}/256/{z}/{x}/{y}/2/1_1.png`;

      map.addSource("rainviewer-src", {
        type: "raster",
        tiles: [tileUrl],
        tileSize: 256,
      });

      const beforeId = map.getLayer("flight-route-glow") ? "flight-route-glow" : undefined;
      map.addLayer(
        {
          id: "rainviewer-radar",
          type: "raster",
          source: "rainviewer-src",
          paint: { "raster-opacity": 0.6 },
        },
        beforeId
      );
    } catch (_) {}
  }

  // --- Apply Bilingual Chinese + Small English Labels ---
  function applyBilingualCityLabels(enabled) {
    const style = map.getStyle();
    if (!style || !style.layers) return;

    const zhExpr = ["coalesce", ["get", "name:zh-Hans"], ["get", "name:zh"], ["get", "name"]];
    const enExpr = ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]];

    const bilingualField = [
      "case",
      ["all", ["!=", zhExpr, ""], ["!=", enExpr, ""], ["!=", zhExpr, enExpr]],
      [
        "format",
        zhExpr, { "font-scale": 1.0, "text-color": "#f8fafc" },
        "\n", {},
        enExpr, { "font-scale": 0.72, "text-color": "#cbd5e1" },
      ],
      zhExpr,
    ];

    for (const layer of style.layers) {
      if (layer.type !== "symbol") continue;
      const id = layer.id.toLowerCase();
      const isPlace =
        id.includes("place") ||
        id.includes("city") ||
        id.includes("town") ||
        id.includes("village") ||
        id.includes("country") ||
        id.includes("state") ||
        id.includes("label");

      if (isPlace && layer.layout && layer.layout["text-field"]) {
        try {
          map.setLayoutProperty(layer.id, "text-field", enabled ? bilingualField : zhExpr);
          map.setLayoutProperty(layer.id, "text-line-height", 1.15);
          map.setPaintProperty(layer.id, "text-halo-color", "#020617");
          map.setPaintProperty(layer.id, "text-halo-width", 1.8);
        } catch (_) {}
      }
    }
  }

  // --- Navigraph-style Planned Route Layers ---
  function initRouteLayers() {
    if (!map.getSource("flight-route")) {
      map.addSource("flight-route", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      map.addLayer({
        id: "flight-route-glow",
        type: "line",
        source: "flight-route",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#a855f7",
          "line-width": 10,
          "line-opacity": 0.28,
        },
      });

      map.addLayer({
        id: "flight-route-line",
        type: "line",
        source: "flight-route",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#c084fc",
          "line-width": 4.5,
          "line-opacity": 0.95,
        },
      });
    }

    if (!map.getSource("flight-waypoints")) {
      map.addSource("flight-waypoints", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      map.addLayer({
        id: "flight-waypoints-dots",
        type: "circle",
        source: "flight-waypoints",
        paint: {
          "circle-radius": ["case", ["get", "isAirport"], 6.5, 4.5],
          "circle-color": ["case", ["get", "isAirport"], "#10b981", "#ffffff"],
          "circle-stroke-width": 2,
          "circle-stroke-color": ["case", ["get", "isAirport"], "#ffffff", "#7c3aed"],
        },
      });
    }

    if (!map.getSource("proc-overlay")) {
      map.addSource("proc-overlay", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      map.addLayer({
        id: "proc-overlay-line",
        type: "line",
        source: "proc-overlay",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#38bdf8",
          "line-width": 4,
          "line-dasharray": [2.2, 1.4],
          "line-opacity": 0.95,
        },
      });
    }
  }

  // --- Demo Route (ZSPD -> ZBAA) ---
  const DEMO_OFP = {
    callsign: "CCA1502",
    orig: "ZSPD",
    dest: "ZBAA",
    aircraft: "A320N",
    cruiseAlt: "FL341",
    distance: "612",
    ete: "01:45",
    routeString: "ZSPD LAMEN A593 PIX W557 DOVIV W565 PANKI B208 VYK ZBAA",
    waypoints: [
      { ident: "ZSPD", lat: 31.1434, lon: 121.8052, alt: 13 },
      { ident: "LAMEN", lat: 31.985, lon: 121.215, alt: 18500 },
      { ident: "PIX", lat: 33.42, lon: 120.13, alt: 34100 },
      { ident: "DOVIV", lat: 35.12, lon: 119.05, alt: 34100 },
      { ident: "PANKI", lat: 37.25, lon: 117.65, alt: 34100 },
      { ident: "VYK", lat: 39.28, lon: 116.88, alt: 12000 },
      { ident: "ZBAA", lat: 40.0799, lon: 116.6031, alt: 116 },
    ],
  };

  const globalAirportsByIcao = {};

  async function initDefaultAirportsLayer() {
    if (map.getSource("default-airports")) return;

    let geojson = { type: "FeatureCollection", features: [] };
    try {
      const resp = await fetch("/api/airports.geojson");
      if (resp.ok) {
        geojson = await resp.json();
        for (const f of geojson.features || []) {
          const p = f.properties;
          const [lon, lat] = f.geometry.coordinates;
          globalAirportsByIcao[p.icao] = { ...p, lat, lon };
        }
      }
    } catch (_) {}

    map.addSource("default-airports", {
      type: "geojson",
      data: geojson,
    });

    // Large airports visible from zoom 4; medium airports (like ZSSS & regional) from zoom 6
    map.addLayer({
      id: "airports-medium-dots",
      type: "circle",
      source: "default-airports",
      minzoom: 6,
      filter: ["==", ["get", "isLarge"], false],
      paint: {
        "circle-radius": 4,
        "circle-color": "#0369a1",
        "circle-stroke-width": 1.6,
        "circle-stroke-color": "#7dd3fc",
      },
    });

    map.addLayer({
      id: "airports-large-dots",
      type: "circle",
      source: "default-airports",
      minzoom: 4,
      filter: ["==", ["get", "isLarge"], true],
      paint: {
        "circle-radius": 5.5,
        "circle-color": "#0284c7",
        "circle-stroke-width": 1.8,
        "circle-stroke-color": "#7dd3fc",
      },
    });

    map.addLayer({
      id: "airports-medium-labels",
      type: "symbol",
      source: "default-airports",
      minzoom: 6.2,
      filter: ["==", ["get", "isLarge"], false],
      layout: {
        "text-field": ["get", "icao"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 10.5,
        "text-offset": [0, 1.05],
        "text-anchor": "top",
        "text-padding": 1,
        "text-allow-overlap": false,
      },
      paint: {
        "text-color": "#bae6fd",
        "text-halo-color": "#020617",
        "text-halo-width": 1.8,
      },
    });

    map.addLayer({
      id: "airports-large-labels",
      type: "symbol",
      source: "default-airports",
      minzoom: 4.5,
      filter: ["==", ["get", "isLarge"], true],
      layout: {
        "text-field": ["get", "icao"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 12,
        "text-offset": [0, 1.05],
        "text-anchor": "top",
        "text-padding": 1,
        "text-allow-overlap": false,
      },
      paint: {
        "text-color": "#7dd3fc",
        "text-halo-color": "#020617",
        "text-halo-width": 1.8,
      },
    });

    const onAirportClick = (e) => {
      const f = e.features && e.features[0];
      if (f && f.properties && f.properties.icao) {
        openAirportPanel(f.properties.icao);
      }
    };
    ["airports-large-dots", "airports-medium-dots", "airports-large-labels", "airports-medium-labels"].forEach(
      (layerId) => {
        map.on("click", layerId, onAirportClick);
        map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
        map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
      }
    );
  }

  map.on("style.load", () => {
    initSatelliteTerrainLayer();
    applyBilingualCityLabels(state.bilingualLabels);
    initDefaultAirportsLayer();
    initRouteLayers();
    // Auto-load planned route on startup so terrain + route are immediately visible
    renderRoute(DEMO_OFP);
  });

  map.on("dragstart", () => {
    if (state.followAircraft) {
      state.followAircraft = false;
      document.getElementById("btn-follow").classList.remove("active");
    }
  });

  // --- Update Aircraft UI & Position ---
  function updateAircraftDisplay(data) {
    state.aircraft = { ...state.aircraft, ...data };
    const { lat, lon, alt, hdg, gs, connected } = state.aircraft;

    aircraftMarker.setLngLat([lon, lat]);
    aircraftMarker.setRotation(hdg || 0);

    document.getElementById("val-alt").textContent = `${Math.round(alt || 0)} ft`;
    document.getElementById("val-gs").textContent = `${Math.round(gs || 0)} kt`;
    document.getElementById("val-hdg").textContent = `${String(Math.round(hdg || 0) % 360).padStart(3, "0")}°`;

    const dot = document.getElementById("sim-dot");
    const statusText = document.getElementById("msfs-status-text");
    if (state.demoMode) {
      dot.className = "badge-live demo";
      statusText.textContent = "演示飞行模式运行中（虚拟位置）";
    } else if (connected) {
      dot.className = "badge-live live";
      statusText.textContent = "已连接 MSFS 2024 (SimConnect 实时同步)";
    } else {
      dot.className = "badge-live";
      statusText.textContent = "等待本地 SimConnect 桥接连接...";
    }

    if (state.followAircraft) {
      map.easeTo({
        center: [lon, lat],
        bearing: state.trackUp ? (hdg || 0) : 0,
        duration: 450,
      });
    }
  }

  // --- Clear & Render Waypoint Map Badges ---
  function renderWaypointBadges(waypoints) {
    state.wptMarkers.forEach((m) => m.remove());
    state.wptMarkers = [];
    if (!state.showWaypointLabels) return;

    waypoints.forEach((w, idx) => {
      const isAirport = idx === 0 || idx === waypoints.length - 1;
      const el = document.createElement("div");
      el.className = `wpt-map-badge${isAirport ? " airport" : ""}`;
      el.textContent = isAirport ? `✈ ${w.ident}` : w.ident;
      if (isAirport) {
        el.title = `点击查看 ${w.ident} 离场/进场/进近航图`;
        el.addEventListener("click", (ev) => {
          ev.stopPropagation();
          openAirportPanel(w.ident);
        });
      }
      const marker = new maplibregl.Marker({ element: el, anchor: "bottom" })
        .setLngLat([w.lon, w.lat])
        .addTo(map);
      state.wptMarkers.push(marker);
    });
  }

  function openAirportPanel(icao) {
    drawer.classList.add("open");
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    document.querySelector('.tab-btn[data-tab="airport"]').classList.add("active");
    document.getElementById("tab-airport").classList.add("active");
    searchAirport(icao);
  }

  // --- Render Flight Plan on Map, Top Strip & Drawer ---
  function renderRoute(ofp) {
    state.routeWaypoints = ofp.waypoints;

    // Top horizontal route strip
    const strip = document.getElementById("route-strip");
    strip.innerHTML = "";
    ofp.waypoints.forEach((w, idx) => {
      const isAirport = idx === 0 || idx === ofp.waypoints.length - 1;
      const chip = document.createElement("button");
      chip.className = `route-chip ${isAirport ? "airport" : "wpt"}`;
      chip.textContent = isAirport ? `✈ ${w.ident}` : `△ ${w.ident}`;
      chip.addEventListener("click", () => {
        state.followAircraft = false;
        document.getElementById("btn-follow").classList.remove("active");
        map.flyTo({ center: [w.lon, w.lat], zoom: 8.5, duration: 750 });
      });
      strip.appendChild(chip);
    });

    document.getElementById("ofp-callsign").textContent = ofp.callsign;
    document.getElementById("ofp-airports").textContent = `${ofp.orig} → ${ofp.dest}`;
    document.getElementById("ofp-aircraft").textContent = ofp.aircraft;
    document.getElementById("ofp-fl").textContent = ofp.cruiseAlt;
    document.getElementById("ofp-dist").textContent = `${ofp.distance} NM`;
    document.getElementById("ofp-ete").textContent = ofp.ete;
    document.getElementById("ofp-route-text").textContent = ofp.routeString;

    document.getElementById("ofp-card").classList.remove("hidden");
    document.getElementById("waypoints-card").classList.remove("hidden");

    const listEl = document.getElementById("waypoint-list");
    listEl.innerHTML = "";
    ofp.waypoints.forEach((w) => {
      const item = document.createElement("div");
      item.className = "wpt-item";
      item.innerHTML = `
        <span class="wpt-ident">${w.ident}</span>
        <span class="wpt-meta">${w.alt ? `FL${Math.round(w.alt / 100)}` : ""}</span>
      `;
      item.addEventListener("click", () => {
        state.followAircraft = false;
        document.getElementById("btn-follow").classList.remove("active");
        map.flyTo({ center: [w.lon, w.lat], zoom: 8.5, duration: 800 });
      });
      listEl.appendChild(item);
    });

    const coords = ofp.waypoints.map((w) => [w.lon, w.lat]);
    const routeSrc = map.getSource("flight-route");
    if (routeSrc) {
      routeSrc.setData({
        type: "Feature",
        geometry: { type: "LineString", coordinates: coords },
      });
    }

    const wptSrc = map.getSource("flight-waypoints");
    if (wptSrc) {
      wptSrc.setData({
        type: "FeatureCollection",
        features: ofp.waypoints.map((w, idx) => ({
          type: "Feature",
          geometry: { type: "Point", coordinates: [w.lon, w.lat] },
          properties: {
            ident: w.ident,
            isAirport: idx === 0 || idx === ofp.waypoints.length - 1,
          },
        })),
      });
    }

    renderWaypointBadges(ofp.waypoints);

    if (coords.length >= 2) {
      const bounds = coords.reduce(
        (b, c) => b.extend(c),
        new maplibregl.LngLatBounds(coords[0], coords[0])
      );
      map.fitBounds(bounds, { padding: { top: 80, bottom: 50, left: 70, right: 50 }, duration: 900 });
    }
  }

  // --- SimBrief Fetch ---
  async function loadSimBrief() {
    const username = document.getElementById("simbrief-user").value.trim();
    const statusEl = document.getElementById("simbrief-status");
    if (!username) {
      statusEl.textContent = "请输入 SimBrief 用户名";
      return;
    }
    localStorage.setItem("simbrief_user", username);
    statusEl.textContent = "正在从 SimBrief 获取最新飞行计划...";
    try {
      const resp = await fetch(`/api/simbrief?username=${encodeURIComponent(username)}`);
      const data = await resp.json();
      if (!resp.ok || data.error) {
        throw new Error(data.error || "获取失败");
      }
      const fixes = (data.navlog && data.navlog.fix) || [];
      const waypoints = fixes
        .filter((f) => f.pos_lat && f.pos_long)
        .map((f) => ({
          ident: f.ident,
          lat: parseFloat(f.pos_lat),
          lon: parseFloat(f.pos_long),
          alt: parseInt(f.altitude_feet || "0", 10),
        }));

      const orig = data.origin?.icao_code || "ORIG";
      const dest = data.destination?.icao_code || "DEST";
      const ofp = {
        callsign: data.atc?.callsign || "SIMBRIEF",
        orig,
        dest,
        aircraft: data.aircraft?.icaocode || "ACFT",
        cruiseAlt: `FL${Math.round(parseInt(data.general?.initial_altitude || "32000", 10) / 100)}`,
        distance: data.general?.route_distance || "--",
        ete: data.times?.est_time_enroute
          ? `${String(Math.floor(data.times.est_time_enroute / 3600)).padStart(2, "0")}:${String(
              Math.floor((data.times.est_time_enroute % 3600) / 60)
            ).padStart(2, "0")}`
          : "--:--",
        routeString: `${orig} ${data.general?.route || ""} ${dest}`,
        waypoints,
      };
      renderRoute(ofp);
      statusEl.textContent = `已成功导入 ${orig} → ${dest}`;
    } catch (err) {
      statusEl.textContent = `导入失败: ${err.message}`;
    }
  }

  // --- Built-in Demo Procedures (SID / STAR / APP / TAXI) for Quick Preview ---
  const DEMO_PROCEDURES = {
    ZSPD: {
      sid: [
        {
          id: "zspd-lamen-9d",
          name: "LAMEN 9D (RNAV SID)",
          rwy: "RWY 34R / 35L",
          desc: "起飞后沿跑道航向爬升至 1800ft，左转直飞 PD012 → LAMEN",
          freq: "DEP 126.850",
          coords: [[121.8052, 31.1434], [121.74, 31.32], [121.52, 31.65], [121.215, 31.985]],
        },
        {
          id: "zspd-pikak-1d",
          name: "PIKAK 1D (RNAV SID)",
          rwy: "RWY 16L / 17R",
          desc: "向南离场后右转绕行东海，爬升至 FL197 接入航路",
          freq: "DEP 126.850",
          coords: [[121.8052, 31.1434], [121.88, 30.92], [121.62, 30.82]],
        },
      ],
      star: [
        {
          id: "zspd-dumet-9a",
          name: "DUMET 9A (RNAV STAR)",
          rwy: "RWY 34R / 35L",
          desc: "由北向南进场，DUMET 高度 3900m 逐步下降至 1500m 切入五边",
          freq: "APP 120.300",
          coords: [[121.215, 31.985], [121.58, 31.55], [121.86, 31.28], [121.8052, 31.1434]],
        },
      ],
      app: [
        {
          id: "zspd-ils-34r",
          name: "ILS / LOC Z RWY 34R",
          rwy: "RWY 34R",
          desc: "航向道 346° · 频率 110.30 MHz (IPD) · 下滑道 3.0° · DA(H) 213ft",
          freq: "ILS 110.30",
          coords: [[121.92, 30.92], [121.86, 31.03], [121.8052, 31.1434]],
        },
        {
          id: "zspd-ils-17l",
          name: "ILS / LOC Z RWY 17L",
          rwy: "RWY 17L",
          desc: "航向道 166° · 频率 111.10 MHz (IPG) · 下滑道 3.0° · DA(H) 213ft",
          freq: "ILS 111.10",
          coords: [[121.70, 31.36], [121.75, 31.25], [121.8052, 31.1434]],
        },
      ],
      taxi: [
        {
          id: "zspd-apt",
          name: "10-9 AIRPORT & PARKING STANDS",
          rwy: "ALL RWY",
          desc: "浦东国际机场地面滑行图 · 标高 13ft · T1/T2/S1/S2 停机位",
          freq: "GND 121.650",
        },
      ],
    },
    ZBAA: {
      sid: [
        {
          id: "zbaa-botpu-9d",
          name: "BOTPU 9D (RNAV SID)",
          rwy: "RWY 36R / 01",
          desc: "向北离场爬升至 1200m 右转南下，直飞 BOTPU",
          freq: "DEP 119.000",
          coords: [[116.6031, 40.0799], [116.64, 40.25], [116.88, 40.12], [116.88, 39.28]],
        },
      ],
      star: [
        {
          id: "zbaa-vyk-9a",
          name: "VYK 9A (RNAV STAR)",
          rwy: "RWY 36R / 36L",
          desc: "经 VYK 进场，保持 2400m 向北切入五边盲降",
          freq: "APP 128.050",
          coords: [[116.88, 39.28], [116.75, 39.62], [116.62, 39.88], [116.6031, 40.0799]],
        },
      ],
      app: [
        {
          id: "zbaa-ils-36r",
          name: "ILS / DME Z RWY 36R",
          rwy: "RWY 36R",
          desc: "航向道 359° · 频率 109.90 MHz (IBJ) · 下滑道 3.0° · DA(H) 316ft",
          freq: "ILS 109.90",
          coords: [[116.61, 39.85], [116.606, 39.96], [116.6031, 40.0799]],
        },
        {
          id: "zbaa-ils-01",
          name: "ILS / DME Z RWY 01",
          rwy: "RWY 01",
          desc: "航向道 359° · 频率 111.70 MHz (IPK) · 下滑道 3.0° · DA(H) 316ft",
          freq: "ILS 111.70",
          coords: [[116.64, 39.85], [116.63, 39.96], [116.62, 40.0799]],
        },
      ],
      taxi: [
        {
          id: "zbaa-apt",
          name: "10-9 AIRPORT & PARKING STANDS",
          rwy: "ALL RWY",
          desc: "北京首都国际机场地面图 · 标高 116ft · T1/T2/T3 停机位",
          freq: "GND 121.700",
        },
      ],
    },
  };

  function toggleProcedureOverlay(proc) {
    const src = map.getSource("proc-overlay");
    if (!src) return;

    if (state.activeOverlayId === proc.id) {
      state.activeOverlayId = null;
      src.setData({ type: "FeatureCollection", features: [] });
    } else {
      state.activeOverlayId = proc.id;
      src.setData({
        type: "Feature",
        geometry: { type: "LineString", coordinates: proc.coords },
      });
      const bounds = proc.coords.reduce(
        (b, c) => b.extend(c),
        new maplibregl.LngLatBounds(proc.coords[0], proc.coords[0])
      );
      state.followAircraft = false;
      document.getElementById("btn-follow").classList.remove("active");
      map.fitBounds(bounds, { padding: 90, duration: 750 });
    }
    renderAirportProcedures();
  }

  function openSchematicChartModal(icao, proc) {
    document.getElementById("chart-modal-title").textContent = `${icao} — ${proc.name}`;
    const body = document.getElementById("chart-modal-body");
    body.innerHTML = `
      <div style="padding:20px; color:#e2e8f0; max-width:680px; margin:0 auto;">
        <div style="border:1px solid #334155; border-radius:12px; padding:16px; background:#0f172a;">
          <div style="display:flex; justify-content:space-between; border-bottom:1px solid #334155; padding-bottom:10px; margin-bottom:14px;">
            <div>
              <div style="font-size:18px; font-weight:800; color:#38bdf8;">${icao} · ${proc.name}</div>
              <div style="font-size:13px; color:#94a3b8; margin-top:4px;">${proc.rwy} · ${proc.freq || ""}</div>
            </div>
            <div style="font-size:12px; color:#6ee7b7; font-weight:700;">DEMO CHART</div>
          </div>
          <p style="font-size:14px; line-height:1.6; color:#cbd5e1; margin:0 0 16px;">${proc.desc}</p>
          <svg viewBox="0 0 560 240" style="width:100%; background:#020617; border-radius:8px; border:1px solid #1e293b;">
            <defs>
              <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
                <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#1e293b" stroke-width="1"/>
              </pattern>
            </defs>
            <rect width="560" height="240" fill="url(#grid)" />
            <path d="M 70 185 L 220 140 L 380 90 L 490 55" fill="none" stroke="#38bdf8" stroke-width="4" stroke-dasharray="8 5"/>
            <circle cx="70" cy="185" r="7" fill="#10b981" stroke="#fff" stroke-width="2"/>
            <circle cx="220" cy="140" r="5" fill="#f0abfc" stroke="#fff" stroke-width="1.5"/>
            <circle cx="380" cy="90" r="5" fill="#f0abfc" stroke="#fff" stroke-width="1.5"/>
            <circle cx="490" cy="55" r="7" fill="#38bdf8" stroke="#fff" stroke-width="2"/>
            <text x="55" y="212" fill="#6ee7b7" font-size="12" font-weight="bold">${icao}</text>
            <text x="200" y="164" fill="#e2e8f0" font-size="11">IF / WPT 1</text>
            <text x="360" y="114" fill="#e2e8f0" font-size="11">FAF / WPT 2</text>
            <text x="455" y="42" fill="#38bdf8" font-size="12" font-weight="bold">${proc.rwy}</text>
          </svg>
          <div style="margin-top:14px; font-size:12px; color:#94a3b8;">
            提示：将你自己的真实 Jeppesen / AIP PDF 航图放入电脑的 <code>charts/${icao}/</code> 目录，刷新后即可直接在此查看原版 PDF。
          </div>
        </div>
      </div>
    `;
    document.getElementById("chart-modal").classList.remove("hidden");
  }

  function renderAirportProcedures() {
    const icao = state.currentAirportIcao;
    const cat = state.currentProcCat;
    const chartsList = document.getElementById("charts-list");
    chartsList.innerHTML = "";

    const localFiltered = state.currentLocalCharts.filter((c) => c.category === cat);
    localFiltered.forEach((c) => {
      const card = document.createElement("div");
      card.className = "proc-card";
      card.innerHTML = `
        <div class="proc-card-head">
          <span class="proc-name">📄 ${c.name}</span>
          <span class="proc-rwy">本地 PDF</span>
        </div>
        <div class="proc-actions">
          <button class="proc-btn primary">打开航图</button>
        </div>
      `;
      card.querySelector("button").addEventListener("click", () => openChartModal(c.name, c.url));
      chartsList.appendChild(card);
    });

    const demoList = (DEMO_PROCEDURES[icao] && DEMO_PROCEDURES[icao][cat]) || [];
    demoList.forEach((proc) => {
      const card = document.createElement("div");
      card.className = "proc-card";
      const isOverlay = state.activeOverlayId === proc.id;
      card.innerHTML = `
        <div class="proc-card-head">
          <span class="proc-name">${proc.name}</span>
          <span class="proc-rwy">${proc.rwy}</span>
        </div>
        <div class="proc-desc">${proc.desc}</div>
        <div class="proc-actions">
          <button class="proc-btn primary btn-view-chart">查看航图</button>
          ${proc.coords ? `<button class="proc-btn btn-overlay ${isOverlay ? "active" : ""}">${isOverlay ? "取消叠加" : "叠加地图"}</button>` : ""}
        </div>
      `;
      card.querySelector(".btn-view-chart").addEventListener("click", () => openSchematicChartModal(icao, proc));
      const ovBtn = card.querySelector(".btn-overlay");
      if (ovBtn) ovBtn.addEventListener("click", () => toggleProcedureOverlay(proc));
      chartsList.appendChild(card);
    });

    if (!localFiltered.length && !demoList.length) {
      chartsList.innerHTML = `<div class="status-text">暂无本地 ${icao} ${cat.toUpperCase()} PDF，可把 PDF 放入 <code>charts/${icao}/</code>，或使用下方公开免费航图：</div>`;
    }

    // Append European Official Free eAIP & Community Chart Links
    if (state.currentPublicCharts && state.currentPublicCharts.length > 0) {
      state.currentPublicCharts.forEach((lnk) => {
        const a = document.createElement("a");
        a.className = "eaip-link";
        a.href = lnk.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.innerHTML = `<span>🌐 ${lnk.title}</span><span class="eaip-tag">${lnk.tag}</span>`;
        chartsList.appendChild(a);
      });
    }
  }

  // --- Built-in Major Airport Coordinates for Instant Jump ---
  const AIRPORT_COORDS = {
    ZSPD: { lat: 31.1434, lon: 121.8052, name: "上海浦东" },
    ZSSS: { lat: 31.1979, lon: 121.3363, name: "上海虹桥" },
    ZBAA: { lat: 40.0799, lon: 116.6031, name: "北京首都" },
    ZBAD: { lat: 39.5098, lon: 116.4105, name: "北京大兴" },
    ZGGG: { lat: 23.3924, lon: 113.2988, name: "广州白云" },
    ZGSZ: { lat: 22.6393, lon: 113.8107, name: "深圳宝安" },
    ZUUU: { lat: 30.5785, lon: 103.9471, name: "成都双流" },
    ZUTF: { lat: 30.3125, lon: 104.4413, name: "成都天府" },
    ZUCK: { lat: 29.7192, lon: 106.6417, name: "重庆江北" },
    ZLXY: { lat: 34.4471, lon: 108.7516, name: "西安咸阳" },
    ZSHC: { lat: 30.2295, lon: 120.4344, name: "杭州萧山" },
    ZSNJ: { lat: 31.7420, lon: 118.8620, name: "南京禄口" },
    ZPPP: { lat: 25.1019, lon: 102.9292, name: "昆明长水" },
    ZHHH: { lat: 30.7838, lon: 114.2081, name: "武汉天河" },
    ZHCC: { lat: 34.5197, lon: 113.8409, name: "郑州新郑" },
    ZSAM: { lat: 24.5440, lon: 118.1277, name: "厦门高崎" },
    ZSQD: { lat: 36.3661, lon: 120.0947, name: "青岛胶东" },
    ZYTL: { lat: 38.9657, lon: 121.5386, name: "大连周水子" },
    ZYTX: { lat: 41.6398, lon: 123.4834, name: "沈阳桃仙" },
    ZYHB: { lat: 45.6234, lon: 126.2503, name: "哈尔滨太平" },
    VHHH: { lat: 22.3080, lon: 113.9185, name: "香港国际" },
    VMMC: { lat: 22.1496, lon: 113.5915, name: "澳门国际" },
    RCTP: { lat: 25.0777, lon: 121.2328, name: "台北桃园" },
    RJTT: { lat: 35.5494, lon: 139.7798, name: "东京羽田" },
    RJAA: { lat: 35.7647, lon: 140.3864, name: "东京成田" },
    RKSI: { lat: 37.4602, lon: 126.4407, name: "首尔仁川" },
    WSSS: { lat: 1.3644, lon: 103.9915, name: "新加坡樟宜" },
    EGLL: { lat: 51.4700, lon: -0.4543, name: "伦敦希思罗" },
    EGHH: { lat: 50.7800, lon: -1.8425, name: "伯恩茅斯" },
    LFPG: { lat: 49.0097, lon: 2.5479, name: "巴黎戴高乐" },
    LFOB: { lat: 49.4544, lon: 2.1128, name: "巴黎博韦" },
    KJFK: { lat: 40.6413, lon: -73.7781, name: "纽约肯尼迪" },
    KLAX: { lat: 33.9416, lon: -118.4085, name: "洛杉矶国际" },
  };

  let searchedAirportMarker = null;

  function flyToAirport(code, lat, lon) {
    state.followAircraft = false;
    document.getElementById("btn-follow").classList.remove("active");

    if (searchedAirportMarker) {
      searchedAirportMarker.remove();
      searchedAirportMarker = null;
    }

    const inRoute = state.routeWaypoints.some((w) => w.ident === code);
    if (!inRoute) {
      const el = document.createElement("div");
      el.className = "wpt-map-badge airport";
      el.textContent = `✈ ${code}`;
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openAirportPanel(code);
      });
      searchedAirportMarker = new maplibregl.Marker({ element: el, anchor: "bottom" })
        .setLngLat([lon, lat])
        .addTo(map);
    }

    const drawerOpen = drawer.classList.contains("open");
    map.flyTo({
      center: [lon, lat],
      zoom: 10.5,
      padding: drawerOpen && window.innerWidth > 680 ? { left: 340 } : { left: 0 },
      duration: 850,
    });
  }

  // --- METAR & Local Charts ---
  async function searchAirport(icao) {
    const code = (icao || "").trim().toUpperCase();
    if (code.length < 3) return;
    state.currentAirportIcao = code;
    document.getElementById("icao-input").value = code;
    document.getElementById("charts-card-title").textContent = `${code} 离场 / 进场 / 进近航图`;

    // 1. Instant jump using global 5000+ airport database, fallback list, or route
    let jumped = false;
    const known =
      globalAirportsByIcao[code] ||
      AIRPORT_COORDS[code] ||
      state.routeWaypoints.find((w) => w.ident === code);
    if (known) {
      if (known.name) {
        const elevStr = known.elev ? ` · 标高 ${known.elev}ft` : "";
        document.getElementById("charts-card-title").textContent = `${code} ${known.name}${elevStr}`;
      }
      flyToAirport(code, known.lat, known.lon);
      jumped = true;
    }

    const metarCard = document.getElementById("metar-card");
    const metarTitle = document.getElementById("metar-title");
    const metarRaw = document.getElementById("metar-raw");
    metarCard.classList.remove("hidden");
    metarTitle.textContent = `${code} METAR 实时报文`;
    metarRaw.textContent = "正在查询...";

    try {
      const resp = await fetch(`/api/metar?icao=${encodeURIComponent(code)}`);
      const data = await resp.json();
      if (Array.isArray(data) && data.length > 0) {
        metarRaw.textContent = data[0].rawOb || JSON.stringify(data[0], null, 2);
        const lat = parseFloat(data[0].lat ?? data[0].latitude);
        const lon = parseFloat(data[0].lon ?? data[0].longitude);
        if (!jumped && !Number.isNaN(lat) && !Number.isNaN(lon)) {
          flyToAirport(code, lat, lon);
        }
      } else {
        metarRaw.textContent = `未找到 ${code} 的实时 METAR 数据`;
      }
    } catch (e) {
      metarRaw.textContent = `查询失败: ${e.message}`;
    }

    const chartsCard = document.getElementById("charts-card");
    chartsCard.classList.remove("hidden");
    state.currentPublicCharts = [];

    // Fetch real runways, frequencies & European/Community free eAIP chart links
    const infoCard = document.getElementById("airport-info-card");
    const rwyBox = document.getElementById("airport-runways");
    const freqBox = document.getElementById("airport-freqs");
    try {
      const aResp = await fetch(`/api/airport?icao=${encodeURIComponent(code)}`);
      if (aResp.ok) {
        const ap = await aResp.json();
        state.currentPublicCharts = ap.publicCharts || [];
        const elevStr = ap.elev ? ` · 标高 ${ap.elev}ft` : "";
        document.getElementById("airport-info-title").textContent = `${code} ${ap.name || ""}${elevStr}`;
        rwyBox.innerHTML = (ap.runways || [])
          .map((r) => `<span class="rwy-chip">RWY ${r.le}/${r.he} · ${r.len}ft ${r.sfc}</span>`)
          .join("");
        freqBox.innerHTML = (ap.freqs || [])
          .slice(0, 8)
          .map(
            (f) =>
              `<div class="freq-item"><span class="freq-type">${f.type}</span><span class="freq-mhz">${f.mhz}</span></div>`
          )
          .join("");
        infoCard.classList.remove("hidden");
      } else {
        infoCard.classList.add("hidden");
      }
    } catch (_) {
      infoCard.classList.add("hidden");
    }

    try {
      const cResp = await fetch(`/api/charts?icao=${encodeURIComponent(code)}`);
      const cData = await cResp.json();
      state.currentLocalCharts = cData.charts || [];
    } catch (_) {
      state.currentLocalCharts = [];
    }
    renderAirportProcedures();
  }

  function openChartModal(name, url) {
    document.getElementById("chart-modal-title").textContent = name;
    const body = document.getElementById("chart-modal-body");
    if (url.toLowerCase().endsWith(".pdf")) {
      body.innerHTML = `<iframe src="${url}"></iframe>`;
    } else {
      body.innerHTML = `<img src="${url}" alt="${name}" />`;
    }
    document.getElementById("chart-modal").classList.remove("hidden");
  }

  // --- Demo Flight Animation ---
  function toggleDemoFlight() {
    state.demoMode = !state.demoMode;
    const btn = document.getElementById("btn-demo");
    btn.classList.toggle("active", state.demoMode);

    if (state.demoMode) {
      if (state.routeWaypoints.length < 2) {
        renderRoute(DEMO_OFP);
      }
      state.demoProgress = 0;
      state.followAircraft = true;
      document.getElementById("btn-follow").classList.add("active");

      state.demoTimer = setInterval(() => {
        const wpts = state.routeWaypoints;
        if (wpts.length < 2) return;
        state.demoProgress += 0.008;
        if (state.demoProgress >= wpts.length - 1) state.demoProgress = 0;

        const idx = Math.floor(state.demoProgress);
        const frac = state.demoProgress - idx;
        const a = wpts[idx];
        const b = wpts[idx + 1];
        const lat = a.lat + (b.lat - a.lat) * frac;
        const lon = a.lon + (b.lon - a.lon) * frac;
        const alt = (a.alt || 32000) + ((b.alt || 32000) - (a.alt || 32000)) * frac;
        const hdg = (Math.atan2(b.lon - a.lon, b.lat - a.lat) * 180) / Math.PI;

        updateAircraftDisplay({
          lat,
          lon,
          alt,
          gs: 448,
          hdg: (hdg + 360) % 360,
          connected: true,
        });
      }, 300);
    } else {
      clearInterval(state.demoTimer);
      updateAircraftDisplay({ connected: false });
    }
  }

  // --- Server-Sent Events (SSE) Connection to Local Server ---
  function connectTelemetryStream() {
    const es = new EventSource("/api/events");
    es.onmessage = (ev) => {
      if (state.demoMode) return;
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "telemetry" && msg.data) {
          updateAircraftDisplay(msg.data);
        }
      } catch (_) {}
    };
    es.onerror = () => {
      es.close();
      setTimeout(connectTelemetryStream, 3000);
    };
  }
  connectTelemetryStream();

  // --- Toggle Satellite & OpenFlightmaps Europe Layers ---
  function setSatelliteMode(enabled) {
    state.satelliteMode = enabled;
    document.getElementById("btn-sat").classList.toggle("active", enabled);
    document.getElementById("toggle-sat").checked = enabled;
    if (map.getLayer("esri-satellite-layer")) {
      map.setLayoutProperty("esri-satellite-layer", "visibility", enabled ? "visible" : "none");
    }
  }

  function setOfmMode(enabled) {
    state.ofmEnabled = enabled;
    document.getElementById("btn-ofm").classList.toggle("active", enabled);
    document.getElementById("toggle-ofm").checked = enabled;
    if (map.getLayer("ofm-aero-layer")) {
      map.setLayoutProperty("ofm-aero-layer", "visibility", enabled ? "visible" : "none");
    }
  }

  // --- UI Event Bindings ---
  const drawer = document.getElementById("drawer");
  document.getElementById("btn-drawer").addEventListener("click", () => drawer.classList.toggle("open"));
  document.getElementById("btn-close-drawer").addEventListener("click", () => drawer.classList.remove("open"));

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  const savedUser = localStorage.getItem("simbrief_user");
  if (savedUser) document.getElementById("simbrief-user").value = savedUser;

  document.getElementById("btn-load-simbrief").addEventListener("click", loadSimBrief);
  document.getElementById("btn-demo-route").addEventListener("click", () => renderRoute(DEMO_OFP));
  document.getElementById("btn-demo").addEventListener("click", toggleDemoFlight);

  document.getElementById("btn-sat").addEventListener("click", () => setSatelliteMode(!state.satelliteMode));
  document.getElementById("toggle-sat").addEventListener("change", (e) => setSatelliteMode(e.target.checked));

  document.getElementById("btn-ofm").addEventListener("click", () => setOfmMode(!state.ofmEnabled));
  document.getElementById("toggle-ofm").addEventListener("change", (e) => setOfmMode(e.target.checked));

  document.getElementById("btn-radar").addEventListener("click", () => setRadarVisible(!state.radarEnabled));
  document.getElementById("toggle-radar").addEventListener("change", (e) => setRadarVisible(e.target.checked));

  document.getElementById("btn-follow").addEventListener("click", (e) => {
    state.followAircraft = !state.followAircraft;
    e.currentTarget.classList.toggle("active", state.followAircraft);
    if (state.followAircraft) {
      map.easeTo({ center: [state.aircraft.lon, state.aircraft.lat], duration: 500 });
    }
  });

  document.getElementById("btn-trackup").addEventListener("click", (e) => {
    state.trackUp = !state.trackUp;
    e.currentTarget.classList.toggle("active", state.trackUp);
    map.easeTo({ bearing: state.trackUp ? state.aircraft.hdg : 0, duration: 400 });
  });

  document.getElementById("btn-search-icao").addEventListener("click", () => {
    searchAirport(document.getElementById("icao-input").value);
  });

  document.getElementById("icao-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") searchAirport(e.target.value);
  });

  document.querySelectorAll(".chip").forEach((c) => {
    c.addEventListener("click", () => searchAirport(c.dataset.icao));
  });

  document.querySelectorAll(".proc-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".proc-tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      state.currentProcCat = tab.dataset.cat;
      renderAirportProcedures();
    });
  });

  document.getElementById("toggle-bilingual").addEventListener("change", (e) => {
    state.bilingualLabels = e.target.checked;
    applyBilingualCityLabels(state.bilingualLabels);
  });

  document.getElementById("toggle-wpt-labels").addEventListener("change", (e) => {
    state.showWaypointLabels = e.target.checked;
    renderWaypointBadges(state.routeWaypoints);
  });

  document.getElementById("btn-close-chart").addEventListener("click", () => {
    document.getElementById("chart-modal").classList.add("hidden");
  });

  // --- In-App PDF / Image Chart Upload ---
  document.getElementById("chart-upload-input").addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    const icao = state.currentAirportIcao;
    const cat = state.currentProcCat || "app";
    const statusEl = document.getElementById("upload-status");
    if (!files.length || !icao) return;

    statusEl.textContent = `正在上传 ${files.length} 个航图到 ${icao}/${cat.toUpperCase()}...`;
    let okCount = 0;
    for (const file of files) {
      try {
        const dataBase64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const resp = await fetch("/api/charts/upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ icao, category: cat, filename: file.name, dataBase64 }),
        });
        if (resp.ok) okCount++;
      } catch (_) {}
    }
    e.target.value = "";
    statusEl.textContent = okCount > 0 ? `已上传 ${okCount} 个航图，点击下方即可全屏查看` : "上传失败，请重试";
    try {
      const cResp = await fetch(`/api/charts?icao=${encodeURIComponent(icao)}`);
      const cData = await cResp.json();
      state.currentLocalCharts = cData.charts || [];
      renderAirportProcedures();
    } catch (_) {}
  });
})();
