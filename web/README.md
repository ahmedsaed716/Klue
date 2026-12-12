# Klue Web Portal (`web/`)

100% pure **Node.js + Express + TypeScript + SQLite + React 19** Telecom Portal matching the Paradigm / Odoo HR Portal stack — **zero Rust binary or Docker required** (`ENGINE_MODE=native` by default), with optional `klue-server` HTTPS proxy support (`ENGINE_MODE=klue-server`) while keeping upstream `crates/*` untouched.

## Architecture

- **Backend (`web/server/`)**: Node.js 20+ / Express / TypeScript (`tsx`), `better-sqlite3`, `jsonwebtoken`, `bcryptjs`, `cookie-parser`, `dotenv`.
  - **Native Engine (`ENGINE_MODE=native`, default)**: Direct TypeScript carrier clients for **WE** (Home Internet / Mobile / Ardy Landline), **Vodafone** (Mobile Keycloak OIDC + DXL), and **Orange** (Mobile + Home Internet DSL), SQLite line/history/stats storage, AES-256-GCM encrypted password vault (`MASTER_ENCRYPTION_KEY`), automatic background refresh scheduler, interactive WE Captcha SSE coordination, and zero-dependency PDF report generation.
  - **Optional Klue Server Proxy (`ENGINE_MODE=klue-server`)**: Proxies `/api/telecom/*` to an external `klue-server` over SHA-256 base64url certificate-pinned HTTPS.
  - **Auth & Access Control**: Supports **Standalone**, **Shared-JWT HR Portal SSO**, and **Hybrid** auth modes (`AUTH_MODE=standalone|sso|hybrid`) with `telecom_view` and `telecom_manage` permissions.
- **Frontend (`web/src/`)**: Vite + React 19 + TypeScript + Tailwind CSS v4 + `react-router-dom` + `lucide-react` + `recharts` + `i18next` / `react-i18next`.
  - Dual branding (`<html data-brand="odoo|paradigm">`) and Light/Dark mode (`.dark`) via semantic CSS custom properties.
  - Full English (`dir="ltr"`) and Arabic (`dir="rtl"`) localization (`src/locales/en.json`, `src/locales/ar.json`).

## Quick Start (Pure Node.js, Zero Rust/Docker)

```bash
cd web
cp .env.example .env
npm install
npm run dev
```

- Web Portal UI: `http://127.0.0.1:4011`
- Express API: `http://127.0.0.1:4010`
- Default dev admin: `admin@klue.local` / `admin123` (change in `.env`)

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
