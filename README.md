# pv-live – Photovoltaik Live & Historie

Nur lesende Webseite für die RCT-Power-Anlage (Dach-PV mit Batterie) und das Balkonkraftwerk (Hoymiles mit MSA-Speicher).

- **Live:** Energiefluss Dach-PV, Balkonkraftwerk, Haus, Batterien und Netz, alle 15 s; Status und Tagesablauf (wann PV startet, Speicher laden, eingespeist oder bezogen wird)
- **Tag:** Tageskurven mit Ladeständen, jeder Tag seit 31.10.2024 (Stundenwerte), ab 30.12.2026 in 5-Minuten-Auflösung
- **RCT-Anlage:** Monat, Jahr, Gesamt seit 19.04.2022 mit Autarkie und Eigenverbrauch
- **Balkonkraftwerk:** Monat, Jahr, Gesamt seit 08.07.2025, MSA laden/entladen
- **Speicher:** Ladestand, Gesundheit, Zyklen, Laden/Entladen pro Monat

## Aufbau
Home Assistant → InfluxDB (aus `heatpump-live`) → diese App (Starlette, nur GET, Lese-Token) → nginx → pv.sommer-nt.de

`backfill/` enthält die Historie aus der HA-Langzeitstatistik (inkl. der importierten RCT-Werte ab 2022).

## Einrichten (Server)
```bash
cd ~ && git clone https://github.com/sommer-nt/pv-live.git && cd pv-live && ./install.sh
sudo cp nginx/pv.conf /etc/nginx/sites-available/ && sudo ln -sf ../sites-available/pv.conf /etc/nginx/sites-enabled/pv.conf
sudo nginx -t && sudo systemctl reload nginx && sudo certbot --nginx -d pv.sommer-nt.de
```

## Lokal testen ohne InfluxDB
```bash
pip install -r requirements.txt && PV_DEMO=1 uvicorn server:app --port 8502
```
