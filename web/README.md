# Klue Web Portal (`web/`)

Standalone Web Portal frontend + Node/Express BFF layer for [Klue Server](../docs/server.md), designed to match the Paradigm / Odoo HR Portal architecture while keeping all upstream Rust crates (`crates/*`) untouched for clean merges with `karimawi/Klue`.

## Architecture

- **Backend (`web/server/`)**: Node.js 20+ / Express / TypeScript (`tsx`), `better-sqlite3`, `jsonwebtoken`, `bcryptjs`, `cookie-parser`, `dotenv`.
  - Proxies `/api/telecom/*` to `klue-server`'s `/v1/*` HTTPS API with strict **SHA-256 base64url certificate fingerprint pinning** (mirroring `klue-client`).
  - Never exposes carrier passwords or the Klue server secret to the browser.
  - Supports **Standalone**, **Shared-JWT HR Portal SSO**, and **Hybrid** auth modes (`AUTH_MODE=standalone|sso|hybrid`).
  - Encrypts locally stored secrets (such as a Klue server key saved from the Settings UI) with **AES-256-GCM** using `MASTER_ENCRYPTION_KEY`. Environment variables (`KLUE_SERVER_URL`, `KLUE_SERVER_KEY`) always take priority and are never decrypted.
- **Frontend (`web/src/`)**: Vite + React 19 + TypeScript + Tailwind CSS v4 + `react-router-dom` + `lucide-react` + `recharts` + `i18next` / `react-i18next`.
  - Dual branding (`<html data-brand="odoo|paradigm">`) and Light/Dark mode (`.dark`) via semantic CSS custom properties.
  - Full English (`dir="ltr"`) and Arabic (`dir="rtl"`) localization (`src/locales/en.json`, `src/locales/ar.json`).

## Quick Start

```bash
cd web
cp .env.example .env
# Edit .env with your KLUE_SERVER_URL and KLUE_SERVER_KEY (from `docker logs klue-server`)
npm install
npm run dev
```

- Frontend dev server: `http://localhost:5173`
- Express BFF server: `http://127.0.0.1:4010`

### Production Build

```bash
cd web
npm run build
npm start
```

### Tests & Typecheck

```bash
cd web
npm run typecheck
npm test
```

## API Routes

| Route | Permission | Description |
| --- | --- | --- |
| `GET /api/telecom/status` | `telecom_view` | Klue Server health, version, diagnostics |
| `GET /api/telecom/lines` | `telecom_view` | Normalized lines, quotas, balances, bundles, history |
| `POST /api/telecom/lines` | `telecom_manage` | Verify & add WE, Vodafone, or Orange line |
| `POST /api/telecom/lines/:id/refresh` | `telecom_manage` | Trigger carrier refresh for a single line |
| `POST /api/telecom/refresh-all` | `telecom_manage` | Trigger carrier refresh for all lines |
| `PATCH /api/telecom/lines/:id` | `telecom_manage` | Rename, interval, main bundle, reminder, archive |
| `DELETE /api/telecom/lines/:id` | `telecom_manage` | Remove line from Klue Server |
| `POST /api/telecom/captcha/:id` | `telecom_manage` | Submit interactive WE captcha answer |
| `GET /api/telecom/report` | `telecom_view` | Stream Klue PDF report (`?lang=en\|ar&period=cycle\|week\|month`) |
| `GET /api/telecom/events` | `telecom_view` | Live SSE stream (`rev`, `refreshing`, `alert`, `captcha`) |
| `GET /api/telecom/settings` | `telecom_view` | Connection status & Klue shared/server settings |
| `PUT /api/telecom/settings/connection` | `telecom_manage` | Test & save Klue Server URL/key (encrypted with AES-256-GCM) |
| `PUT /api/telecom/settings/preferences` | `telecom_manage` | Update Klue shared & server preferences |
