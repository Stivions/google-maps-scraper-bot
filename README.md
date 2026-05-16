# Google Maps Scraper Discord Bot

Bot de Discord con slash commands para buscar negocios en Google Maps y exportar resultados en JSON o CSV.

La logica toma como referencia el enfoque de `gosom/google-maps-scraper`: resultados estructurados, salida JSON/CSV, limites configurables y ejecucion headless lista para VPS.

## Comandos

- `/maps buscar query:<texto> limite:<numero> formato:<JSON|CSV>`
- `/maps buscar query:<texto> ubicacion:<lat,lng>`
- `/maps help`
- `/maps estado`

## Variables

Copia `.env.example` a `.env` y completa:

```env
DISCORD_TOKEN=your_discord_bot_token
CLIENT_ID=1505038832003973220
MAPS_DEFAULT_LIMIT=20
MAPS_MAX_LIMIT=100
MAPS_LANGUAGE=es
MAPS_HEADLESS=true
MAPS_TIMEOUT_MS=90000
MAPS_JOB_TIMEOUT_MS=240000
```

Nunca subas `.env` a GitHub.

## Local

```bash
npm install
npx playwright install chromium
npm run check
npm start
```

Para registrar comandos sin iniciar el bot:

```bash
npm run deploy:commands
```

## CLI

```bash
node googlemaps.js --query "restaurantes en Madrid" --limit 20 --output resultados.csv
```

## VPS Con Systemd

Ejemplo:

```ini
[Unit]
Description=Google Maps Scraper Discord Bot
After=network-online.target

[Service]
WorkingDirectory=/home/ubuntu/google-maps-scraper-bot
Environment=NODE_ENV=production
ExecStart=/usr/bin/node bot.js
Restart=always
RestartSec=8
User=ubuntu

[Install]
WantedBy=multi-user.target
```

## Seguridad

Los archivos `email.js`, `wss.js`, `.env`, resultados y `node_modules` estan ignorados para evitar subir credenciales, sesiones o herramientas fuera del bot de Discord.
