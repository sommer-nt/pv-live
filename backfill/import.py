"""Importiert die PV-Historie (Tageswerte ab 04/2022, Stundenwerte ab 10/2024) in InfluxDB.

  docker compose run --rm -v "$PWD/pv/backfill:/backfill:ro" -e INFLUX_TOKEN="$INFLUX_ADMIN_TOKEN" pv python /backfill/import.py
"""
import csv
import datetime as dt
import os
from zoneinfo import ZoneInfo

from influxdb_client import InfluxDBClient, Point, WritePrecision
from influxdb_client.client.write_api import SYNCHRONOUS

TZ = ZoneInfo("Europe/Berlin")
HERE = os.path.dirname(__file__)
cli = InfluxDBClient(url=os.environ.get("INFLUX_URL", "http://influxdb:8086"), token=os.environ["INFLUX_TOKEN"],
                     org=os.environ.get("INFLUX_ORG", "home"), timeout=120_000)
w = cli.write_api(write_options=SYNCHRONOUS)
bucket = os.environ.get("INFLUX_BUCKET", "homeassistant")

pts = [Point("pv_daily").tag("key", r["key"]).field("kwh", float(r["kwh"]))
       .time(dt.datetime.combine(dt.date.fromisoformat(r["date"]), dt.time(0), TZ), WritePrecision.S)
       for r in csv.DictReader(open(os.path.join(HERE, "daily.csv")))]
for i in range(0, len(pts), 5000):
    w.write(bucket=bucket, record=pts[i:i + 5000])
print(f"{len(pts)} Tageswerte importiert.")

pts = [Point("pv_hourly").tag("key", r["key"]).field("value", float(r["value"]))
       .time(int(r["ts"]), WritePrecision.S)
       for r in csv.DictReader(open(os.path.join(HERE, "hourly.csv")))]
for i in range(0, len(pts), 5000):
    w.write(bucket=bucket, record=pts[i:i + 5000])
print(f"{len(pts)} Stundenwerte importiert.")
cli.close()
