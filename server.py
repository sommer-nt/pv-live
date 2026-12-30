"""pvlive – Nur-Lese-API + statische Seite für PV (RCT) und Balkonkraftwerk (BKW).

Nur GET. Liest mit dem Lese-Token aus InfluxDB (dieselbe Datenbank wie wplive).
Historie: Tageswerte (pv_daily) und Stundenwerte (pv_hourly) aus dem Import,
ab LIVE_START rechnet die Seite aus den Live-Daten, die Home Assistant schreibt.
"""
from __future__ import annotations

import csv
import datetime as dt
import json
import logging
import math
import os
import threading
import time
from zoneinfo import ZoneInfo

from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.middleware import Middleware
from starlette.middleware.gzip import GZipMiddleware
from starlette.responses import FileResponse, Response
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

log = logging.getLogger("pvlive")
TZ = ZoneInfo("Europe/Berlin")
HERE = os.path.dirname(__file__)
WEB = os.path.join(HERE, "web")
LIVE_START = dt.date.fromisoformat(os.environ.get("PV_LIVE_START", "2026-12-30"))

# ------------------------------------------------------------------ Entitäten
# Momentanwerte: Schlüssel -> Entität (ohne "sensor.")
LIVE = {
    "pv": "rct_power_storage_all_generators_power",
    "pv_a": "rct_power_storage_generator_a_power",
    "pv_b": "rct_power_storage_generator_b_power",
    "haus": "rct_power_storage_consumer_power",
    "netz": "rct_power_storage_grid_power",            # + Bezug, − Einspeisung
    "bat": "rct_power_storage_battery_power",          # + Entladen, − Laden
    "soc": "rct_power_storage_battery_state_of_charge",
    "bat_temp": "rct_power_storage_battery_temperature",
    "bat_soh": "rct_power_storage_battery_state_of_health",
    "bat_cycles": "rct_power_storage_battery_cycles",
    "bat_status": "rct_power_storage_battery_status",
    "bkw": "dtu_ac_leistung",
    "msa": "msa_280024290713_power_from_to_battery",   # + Entladen, − Laden
    "msa_soc": "msa_280024290713_state_of_charge",
    "msa_temp": "msa_280024290713_batterie_temperatur",
    "msa_state": "msa_280024290713_battery_state",
}
# Zähler für Tageswerte: Schlüssel -> (Entität, Faktor nach kWh)
COUNTERS = {
    "pv_a": ("rct_power_storage_generator_a_energy_production_total", 0.001),
    "pv_b": ("rct_power_storage_generator_b_energy_production_total", 0.001),
    "haus": ("rct_power_storage_consumer_energy_consumption_total", 0.001),
    "netz_bezug": ("rct_power_storage_grid_energy_consumption_total", 1.0),
    "netz_einspeisung": ("rct_power_storage_grid_energy_production_absolute_total", 1.0),
    "bat_laden": ("rct_power_storage_battery_stored_energy", 0.001),
    "bat_entladen": ("rct_power_storage_battery_used_energy", 0.001),
    "bkw": ("dtu_ac_tagesenergie", 0.001),
    "msa_laden": ("msa_280024290713_charge_today", 0.001),
    "msa_entladen": ("msa_280024290713_discharge_today", 0.001),
}
CURVE_KEYS = ["pv", "haus", "netz", "bat", "soc", "bkw", "msa", "msa_soc"]

INFLUX_URL = os.environ.get("INFLUX_URL", "http://influxdb:8086")
INFLUX_TOKEN = os.environ.get("INFLUX_TOKEN", "")
INFLUX_ORG = os.environ.get("INFLUX_ORG", "home")
BUCKET = os.environ.get("INFLUX_BUCKET", "homeassistant")
DEMO = os.environ.get("PV_DEMO") == "1" or not INFLUX_TOKEN


def _ids(ids):
    return "(" + " or ".join('r.entity_id == "%s"' % i for i in ids) + ")"


def _num(v):
    try:
        f = float(v)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


# ------------------------------------------------------------------ Datenquellen
class Influx:
    def __init__(self):
        from influxdb_client import InfluxDBClient
        self.cli = InfluxDBClient(url=INFLUX_URL, token=INFLUX_TOKEN, org=INFLUX_ORG, timeout=60_000)
        self.q = self.cli.query_api()

    def _rows(self, flux):
        out = []
        for table in self.q.query(flux):
            for rec in table.records:
                out.append(rec.values)
        return out

    def states(self):
        rev = {v: k for k, v in LIVE.items()}
        out = {}

        def take(start, ids):
            flux = f'''from(bucket: "{BUCKET}") |> range(start: {start})
  |> filter(fn: (r) => {_ids(ids)} and (r._field == "value" or r._field == "state"))
  |> last()'''
            for r in self._rows(flux):
                k = rev.get(r.get("entity_id"))
                if not k:
                    continue
                t = r["_time"].isoformat()
                if k in out and out[k]["t"] >= t:
                    continue
                v = r["_value"]
                out[k] = {"v": _num(v) if r["_field"] == "value" else v, "t": t}

        take("-2h", list(LIVE.values()))
        missing = [LIVE[k] for k in LIVE if k not in out]
        if missing:
            take("-30d", missing)
        return out

    def day(self, d: dt.date):
        start = dt.datetime.combine(d, dt.time(0), TZ)
        stop = start + dt.timedelta(days=1)
        rng = f'range(start: {start.isoformat()}, stop: {stop.isoformat()})'
        if d >= LIVE_START - dt.timedelta(days=1):
            rev = {LIVE[k]: k for k in CURVE_KEYS}
            flux = f'''from(bucket: "{BUCKET}") |> {rng}
  |> filter(fn: (r) => {_ids([LIVE[k] for k in CURVE_KEYS])} and r._field == "value")
  |> group(columns: ["entity_id"])
  |> aggregateWindow(every: 5m, fn: mean, createEmpty: false)'''
            rows = [(rev.get(r["entity_id"]), r["_time"], r["_value"]) for r in self._rows(flux)]
            if any(k for k, _, _ in rows):
                return "5min", rows
        flux = f'''from(bucket: "{BUCKET}") |> {rng}
  |> filter(fn: (r) => r._measurement == "pv_hourly" and r._field == "value")'''
        return "Stunde", [(r["key"], r["_time"], r["_value"]) for r in self._rows(flux)]

    def hours(self, days: int, keys):
        flux = f'''from(bucket: "{BUCKET}") |> range(start: -{days}d)
  |> filter(fn: (r) => r._measurement == "pv_hourly" and r._field == "value")
  |> filter(fn: (r) => {" or ".join('r.key == "%s"' % k for k in keys)})'''
        rows = [(r["key"], r["_time"], r["_value"]) for r in self._rows(flux)]
        rev = {LIVE[k]: k for k in keys}
        flux = f'''from(bucket: "{BUCKET}") |> range(start: {dt.datetime.combine(LIVE_START, dt.time(0), TZ).isoformat()})
  |> filter(fn: (r) => {_ids([LIVE[k] for k in keys])} and r._field == "value")
  |> group(columns: ["entity_id"])
  |> aggregateWindow(every: 1h, fn: mean, createEmpty: false)'''
        rows += [(rev.get(r["entity_id"]), r["_time"], r["_value"]) for r in self._rows(flux)]
        return rows

    def daily(self):
        out: dict = {}
        flux = f'''from(bucket: "{BUCKET}") |> range(start: 2020-01-01T00:00:00Z)
  |> filter(fn: (r) => r._measurement == "pv_daily" and r._field == "kwh")'''
        for r in self._rows(flux):
            d = r["_time"].astimezone(TZ).date()
            if d < LIVE_START:
                out.setdefault(d.isoformat(), {})[r["key"]] = r["_value"]
        rev = {v[0]: k for k, v in COUNTERS.items()}
        flux = f'''import "timezone"
option location = timezone.location(name: "Europe/Berlin")
from(bucket: "{BUCKET}") |> range(start: {dt.datetime.combine(LIVE_START, dt.time(0), TZ).isoformat()})
  |> filter(fn: (r) => {_ids([v[0] for v in COUNTERS.values()])} and r._field == "value")
  |> group(columns: ["entity_id"])
  |> aggregateWindow(every: 1d, fn: spread, createEmpty: false, timeSrc: "_start")'''
        for r in self._rows(flux):
            k = rev.get(r["entity_id"])
            v = _num(r["_value"])
            if not k or v is None:
                continue
            d = r["_time"].astimezone(TZ).date().isoformat()
            out.setdefault(d, {})[k] = round(v * COUNTERS[k][1], 3)
        return out


class Demo:
    """Ohne InfluxDB: Daten aus den Import-Dateien (zum lokalen Testen)."""

    def __init__(self):
        b = os.path.join(HERE, "backfill")
        self.d: dict = {}
        for r in csv.DictReader(open(os.path.join(b, "daily.csv"))):
            self.d.setdefault(r["date"], {})[r["key"]] = float(r["kwh"])
        self.h: dict = {}
        for r in csv.DictReader(open(os.path.join(b, "hourly.csv"))):
            self.h.setdefault(r["key"], []).append((int(r["ts"]), float(r["value"])))
        self.last = max(t for v in self.h.values() for t, _ in v)

    def states(self):
        t = dt.datetime.fromtimestamp(self.last, dt.timezone.utc).isoformat()
        noon = {"pv": 3120, "pv_a": 2010, "pv_b": 1110, "haus": 640, "netz": -1650, "bat": -830, "soc": 72,
                "bat_temp": 21.5, "bat_soh": 100, "bat_cycles": 229, "bat_status": "normal",
                "bkw": 410, "msa": -180, "msa_soc": 64, "msa_temp": 14, "msa_state": "charging"}
        return {k: {"v": v, "t": t} for k, v in noon.items()}

    def day(self, d):
        a = dt.datetime.combine(d, dt.time(0), TZ).timestamp()
        rows = [(k, dt.datetime.fromtimestamp(t, dt.timezone.utc), v) for k, s in self.h.items() for t, v in s if a <= t < a + 86400]
        return "Stunde", rows

    def hours(self, days, keys):
        a = self.last - days * 86400
        return [(k, dt.datetime.fromtimestamp(t, dt.timezone.utc), v) for k in keys for t, v in self.h.get(k, []) if t >= a]

    def daily(self):
        return self.d


SRC = Demo() if DEMO else Influx()

# ------------------------------------------------------------------ Zwischenspeicher
_cache: dict = {}
_busy: set = set()
_lock = threading.Lock()


def _refresh(key, fn):
    try:
        _cache[key] = (time.monotonic(), fn())
    except Exception:
        log.exception("Aktualisierung %s fehlgeschlagen", key)
    finally:
        _busy.discard(key)


def cached(key, ttl, fn):
    hit = _cache.get(key)
    if hit:
        if time.monotonic() - hit[0] >= ttl:
            with _lock:
                if key not in _busy:
                    _busy.add(key)
                    threading.Thread(target=_refresh, args=(key, fn), daemon=True).start()
        return hit[1]
    with _lock:
        hit = _cache.get(key)
        if hit:
            return hit[1]
        val = fn()
        _cache[key] = (time.monotonic(), val)
        return val


def _clean(o):
    if isinstance(o, dict):
        return {str(k): _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    if isinstance(o, float):
        return o if math.isfinite(o) else None
    if isinstance(o, (dt.datetime, dt.date)):
        return o.isoformat()
    return o


def js(data, max_age=0):
    return Response(json.dumps(_clean(data), ensure_ascii=False, separators=(",", ":"), allow_nan=False),
                    media_type="application/json", headers={"Cache-Control": f"public, max-age={max_age}"})


def guarded(fn):
    async def run(req):
        try:
            return await fn(req)
        except Exception:
            log.exception("Fehler in %s", req.url.path)
            return Response('{"error":"unavailable"}', status_code=503, media_type="application/json")
    return run


def _series(rows, keys):
    by = {k: [] for k in keys}
    for k, t, v in rows:
        v = _num(v)
        if k in by and v is not None:
            by[k].append((int(t.timestamp()), round(v, 1)))
    return {k: {"t": [a for a, _ in sorted(s)], "v": [b for _, b in sorted(s)]} for k, s in by.items()}


# ------------------------------------------------------------------ Endpunkte
async def states(_):
    return js(await run_in_threadpool(cached, "states", 15, SRC.states), 5)


async def day(req):
    try:
        d = dt.date.fromisoformat(req.query_params.get("date", ""))
    except ValueError:
        d = dt.datetime.now(TZ).date()
    if not (dt.date(2022, 1, 1) <= d <= dt.datetime.now(TZ).date()):
        return Response(status_code=400)
    today = d == dt.datetime.now(TZ).date()

    def build():
        res, rows = SRC.day(d)
        return {"date": d.isoformat(), "res": res, "series": _series(rows, CURVE_KEYS)}
    return js(await run_in_threadpool(cached, "day:" + d.isoformat(), 120 if today else 86400, build), 60)


HOURS = {"7": 7, "30": 30, "90": 90}


async def hours(req):
    n = req.query_params.get("days", "7")
    if n not in HOURS:
        return Response(status_code=400)
    keys = ["soc", "msa_soc"]
    return js(await run_in_threadpool(cached, "hours:" + n, 900, lambda: {"series": _series(SRC.hours(HOURS[n], keys), keys)}), 300)


async def daily(_):
    return js(await run_in_threadpool(cached, "daily", 600, SRC.daily), 300)


async def health(_):
    return Response("ok")


_VER = str(int(time.time()))
_INDEX = open(os.path.join(WEB, "index.html"), encoding="utf-8").read().replace("__V__", _VER)


async def index(_):
    # Versionsnummer in den Datei-Adressen: nach jedem Update lädt der Browser die neuen Dateien
    return Response(_INDEX, media_type="text/html; charset=utf-8", headers={"Cache-Control": "no-cache"})


CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
       "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
SEC = [(b"x-content-type-options", b"nosniff"), (b"referrer-policy", b"no-referrer"),
       (b"x-frame-options", b"DENY"), (b"content-security-policy", CSP.encode())]


class Security:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        if scope["method"] not in ("GET", "HEAD"):
            await Response(status_code=405)(scope, receive, send)
            return

        async def wrapped(msg):
            if msg["type"] == "http.response.start":
                msg["headers"] = list(msg.get("headers", [])) + SEC
            await send(msg)
        await self.app(scope, receive, wrapped)


def _warm():
    for key, fn in (("states", SRC.states), ("daily", SRC.daily)):
        try:
            cached(key, 1e9, fn)
        except Exception:
            log.exception("Vorladen %s fehlgeschlagen", key)


threading.Thread(target=_warm, daemon=True).start()

app = Starlette(
    routes=[
        Route("/", index),
        Route("/api/states", guarded(states)),
        Route("/api/day", guarded(day)),
        Route("/api/hours", guarded(hours)),
        Route("/api/daily", guarded(daily)),
        Route("/api/health", health),
        Mount("/static", StaticFiles(directory=WEB), name="static"),
    ],
    middleware=[Middleware(Security), Middleware(GZipMiddleware, minimum_size=1000)],
)
