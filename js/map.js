// mswazi1/js/map.js — Interactive Leaflet map + Supabase Realtime live stall & rider tracking
import { supabase } from "./supabase.js";

const LEAFLET_CSS_URLS = [
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css",
  "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css"
];
const LEAFLET_JS_URLS = [
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js",
  "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js"
];
const MAP_TIMEOUT_MS = 8000;

let leafletPromise = null;

function withTimeout(promiseLike, timeoutMs = MAP_TIMEOUT_MS, label = "Map operation") {
  let timerId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      reject(new Error(`${label} timed out.`));
    }, timeoutMs);
  });

  return Promise.race([Promise.resolve(promiseLike), timeoutPromise]).finally(() => {
    if (timerId !== null) clearTimeout(timerId);
  });
}

function toFiniteNumber(val) {
  if (val === null || val === undefined || val === "") return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function ensureLeafletCss() {
  if (document.querySelector('link[data-mswazi-leaflet="true"]')) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = LEAFLET_CSS_URLS[0];
  link.setAttribute("data-mswazi-leaflet", "true");
  link.onerror = () => {
    if (link.href !== LEAFLET_CSS_URLS[1]) {
      link.href = LEAFLET_CSS_URLS[1];
    }
  };
  document.head.appendChild(link);
}

function loadScriptFromUrl(url, timeoutMs = MAP_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.async = true;

    const timer = setTimeout(() => {
      script.remove();
      reject(new Error(`Timed out loading ${url}`));
    }, timeoutMs);

    script.onload = () => {
      clearTimeout(timer);
      if (window.L) resolve(window.L);
      else reject(new Error(`Leaflet global missing after ${url}`));
    };

    script.onerror = () => {
      clearTimeout(timer);
      script.remove();
      reject(new Error(`Failed to load ${url}`));
    };

    document.head.appendChild(script);
  });
}

function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (leafletPromise) return leafletPromise;

  ensureLeafletCss();

  leafletPromise = (async () => {
    for (const url of LEAFLET_JS_URLS) {
      try {
        return await loadScriptFromUrl(url);
      } catch (err) {
        console.warn(err.message);
      }
    }
    leafletPromise = null;
    throw new Error("Failed to load Leaflet map library.");
  })();

  return leafletPromise;
}

export function getStallCoordinates(stall, idx = 0) {
  const liveLat = toFiniteNumber(stall?.live_lat);
  const baseLat = toFiniteNumber(stall?.lat);
  const lat = liveLat ?? baseLat ?? -4.0065 + ((idx % 3) - 1) * 0.004;

  const liveLng = toFiniteNumber(stall?.live_lng);
  const baseLng = toFiniteNumber(stall?.lng);
  const lng = liveLng ?? baseLng ?? 39.6050 + (Math.floor(idx / 3) - 0.5) * 0.005;

  return [lat, lng];
}

export async function createMswaziMap(containerId, { center = [-4.0065, 39.6050], zoom = 13 } = {}) {
  const L = await loadLeaflet();
  const el = document.getElementById(containerId);
  if (!el) throw new Error(`Map container #${containerId} not found.`);

  const map = L.map(el).setView(center, zoom);

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors"
  }).addTo(map);

  const areaLayer = L.layerGroup().addTo(map);
  const stallLayer = L.layerGroup().addTo(map);
  const riderLayer = L.layerGroup().addTo(map);
  const stallMarkers = new Map();
  const riderMarkers = new Map();

  function renderAreas(areas = [], selectedSlug = "") {
    areaLayer.clearLayers();
    areas.forEach((a) => {
      const lat = toFiniteNumber(a?.lat);
      const lng = toFiniteNumber(a?.lng);
      if (lat === null || lng === null) return;

      const isSelected = a.slug === selectedSlug;
      const circle = L.circle([lat, lng], {
        radius: (Number(a.radius_km) || 3) * 1000,
        color: a.is_active ? (isSelected ? "#f59e0b" : "#18235c") : "#94a3b8",
        fillColor: a.is_active ? (isSelected ? "#f59e0b" : "#22317d") : "#cbd5e1",
        fillOpacity: isSelected ? 0.16 : 0.07,
        weight: isSelected ? 2.5 : 1.5,
        dashArray: a.is_active ? null : "6 6"
      });
      circle.bindTooltip(`${a.name} (${a.is_active ? "Active" : "Inactive"})`);
      circle.addTo(areaLayer);
    });
  }

  function renderStalls(stalls = [], onSelectStall) {
    stallLayer.clearLayers();
    stallMarkers.clear();

    stalls.forEach((s, idx) => {
      const [lat, lng] = getStallCoordinates(s, idx);
      const isOpen = s.is_open !== false;

      const marker = L.circleMarker([lat, lng], {
        radius: 10,
        fillColor: isOpen ? "#f59e0b" : "#64748b",
        color: "#0c1230",
        weight: 2.5,
        opacity: 1,
        fillOpacity: 0.95
      });

      marker.bindTooltip(`${s.business_name} (${isOpen ? "Live · Open" : "Closed"})`);
      marker.bindPopup(`
        <div style="font-family:sans-serif; min-width:180px;">
          <strong>${s.business_name}</strong><br/>
          <span style="font-size:12px; color:#5a6380;">${s.category} · ${s.area_slug}</span><br/>
          <span style="font-size:11px; color:${isOpen ? "#166534" : "#64748b"}; font-weight:700;">${isOpen ? "● Live Location Active" : "○ Currently Closed"}</span><br/>
          <button data-stall-id="${s.id}" style="margin-top:6px; padding:4px 10px; border:none; border-radius:999px; background:#f59e0b; color:#fff; font-weight:700; cursor:pointer;">
            Enter Stall
          </button>
        </div>
      `);

      marker.on("popupopen", (e) => {
        const popupEl = e.popup?.getElement();
        const btn = popupEl
          ? popupEl.querySelector(`button[data-stall-id="${s.id}"]`)
          : document.querySelector(`button[data-stall-id="${s.id}"]`);
        if (btn && typeof onSelectStall === "function") {
          btn.onclick = () => onSelectStall(s);
        }
      });

      marker.addTo(stallLayer);
      stallMarkers.set(s.id, marker);
    });
  }

  function focusStall(stall, idx = 0) {
    if (!stall) return;
    const [lat, lng] = getStallCoordinates(stall, idx);
    map.setView([lat, lng], 16, { animate: true });
    const marker = stallMarkers.get(stall.id);
    if (marker) marker.openPopup();
  }

  function upsertRiderPing(ping) {
    const lat = toFiniteNumber(ping?.lat);
    const lng = toFiniteNumber(ping?.lng);
    if (lat === null || lng === null) return;

    const key = ping.trusted_rider_id || ping.id;
    const pos = [lat, lng];
    const normalizedPing = { ...ping, lat, lng };

    if (riderMarkers.has(key)) {
      riderMarkers.get(key).setLatLng(pos);
    } else {
      const m = L.circleMarker(pos, {
        radius: 8,
        fillColor: "#16a34a",
        color: "#ffffff",
        weight: 2.5,
        fillOpacity: 1
      }).bindTooltip("Live Rider Position");
      m.addTo(riderLayer);
      riderMarkers.set(key, m);
    }

    return normalizedPing;
  }

  async function loadInitialRiderPings() {
    try {
      const { data, error } = await withTimeout(
        supabase.from("rider_locations").select("*"),
        6000,
        "Initial rider locations query"
      );
      if (!error && Array.isArray(data)) {
        data.forEach((row) => upsertRiderPing(row));
      }
    } catch (err) {
      console.warn("loadInitialRiderPings fallback:", err?.message || err);
    }
  }

  function subscribeRealtime({ onStallChange, onRiderPing } = {}) {
    const channel = supabase
      .channel("mswazi-live-map")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "vendors" },
        (payload) => {
          if (typeof onStallChange === "function") onStallChange(payload);
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "rider_locations" },
        (payload) => {
          const row = payload.new;
          if (row) {
            const normalized = upsertRiderPing(row) || row;
            if (typeof onRiderPing === "function") onRiderPing(normalized);
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }

  function focusArea(area) {
    const lat = toFiniteNumber(area?.lat);
    const lng = toFiniteNumber(area?.lng);
    if (lat !== null && lng !== null) {
      map.setView([lat, lng], 14, { animate: true });
    }
  }

  return {
    map,
    renderAreas,
    renderStalls,
    focusStall,
    upsertRiderPing,
    loadInitialRiderPings,
    subscribeRealtime,
    focusArea
  };
}