# SereAero — PWA pentru mai multe sere aeroponice

## Structură
- `app/` — aplicația PWA (HTML/CSS/JS fără dependențe): `index.html`, `styles.css`, `app.js`, `sw.js`, `manifest.webmanifest`, `icons/`
- `firmware/sera_esp32/sera_esp32.ino` — cod ESP32 (câte un ESP32 pe seră, fiecare cu alt `SERA_ID`)
- `firmware/database.rules.json` — reguli Firebase Realtime Database

## Format date (cheie JSON trimisă de ESP32)
| Grup | Chei |
|---|---|
| Climă (SHT31, VEML7700) | air_temp, air_hum, lux |
| Soluție (ADS1115, DS18B20×2) | ph, ec, sol_temp, root_temp |
| Ceață | pressure, mist_cycles |
| Rezervor (JSN-SR04T, flotoare) | level_pct, level_cm, float_low, float_high |
| 12V (INA226) | v12, i12, p12 |
| 230V (PZEM-004T) | ac_v, ac_i, ac_p, ac_e, ac_f, ac_pf |
| Actuatoare | pump, valve, mix, led (0–100), auto |
| Sistem | rssi, uptime, ts |

Firebase: ESP32 scrie în `/sere/<SERA_ID>/live`, aplicația scrie comenzi în `/sere/<SERA_ID>/cmd`.
Local: `GET http://<ip-esp32>/api/data`, `POST http://<ip-esp32>/api/cmd`.

## Rulare locală
```
cd app && python3 -m http.server 8080
```
Deschide http://localhost:8080. Pentru instalare pe telefon („Adaugă pe ecranul principal”) aplicația trebuie servită prin HTTPS
(Firebase Hosting, GitHub Pages, Netlify etc.).

## Adăugare senzor nou
În `app.js`, adaugă un obiect în `GROUPS` (key, name, unit, dec, min, max) și trimite aceeași cheie din ESP32. Atât.
