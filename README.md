# iatethis

Log what you ate in plain English. No 10-tap dropdowns, no ads, no paywalls.

**Live:** [iatethis.today](https://iatethis.today)

![iatethis](static/screenshot.jpg)

---

## Why I made this

Every calorie tracker out there is bloated and annoying:
- You have to tap through 6 screens just to log an egg.
- Basic macro charts are locked behind an $80/year subscription.
- Fullscreen video ads interrupt you every time you open the app.
- Forced account signups just to store 5 numbers.
- Good luck logging regular food like a roti, dal, or paneer without guessing generic database entries.

I wanted something fast. You type `"2 rotis with dal tadka and 1 egg"`, hit enter, and you're done.

---

## How it works

```
"2 rotis with dal tadka and 1 egg"
                 │
                 ▼
┌─────────────────────────────────┐
│ Local Matcher (IndexedDB)       │ ─── Matched ───► Done (<10ms)
└─────────────────────────────────┘
                 │
            New food
                 ▼
┌─────────────────────────────────┐
│ Cloudflare Workers AI           │ ─── Looks up once ───► Saved to your device
└─────────────────────────────────┘
```

1. **Type or talk naturally:** Type `"3 scrambled eggs and a slice of sourdough"` or click the mic button. The parser grabs the foods, portions, and units in one shot.
2. **Instant offline matching:** If you've logged it before (or it's a staple like chicken, rice, roti, dal, oats, paneer, eggs), it resolves right in your browser in under 10ms. No loading spinners.
3. **Edge AI fallback:** If it's a food the app hasn't seen before, Cloudflare Workers AI looks up the nutrition per 100g once, saves it to your browser's IndexedDB, and never asks the server for it again.
4. **Target calculator:** Uses the Mifflin-St Jeor formula and your training schedule to set realistic daily calories and macro targets (fat loss, maintenance, or muscle gain).
5. **Zero tracking:** No accounts, no cookies, no analytics scripts. Everything stays in your browser.

---

## Stack

- **Frontend:** [SvelteKit](https://kit.svelte.dev/) with Svelte 5 runes (`$state`, `$derived`)
- **Edge AI:** [Cloudflare Workers](https://workers.cloudflare.com/) + native [Workers AI](https://developers.cloudflare.com/workers-ai/) (`@cf/meta/llama-3.1-8b-instruct-fp8`)
- **Storage:** Client-side [IndexedDB](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API) via `idb`
- **Fallback:** Google Gemini 2.5 Flash API (optional backup)
- **Offline / PWA:** Service worker for 100% offline logging

---

## Running locally

### Prerequisites
- Node.js 18+
- Cloudflare Wrangler CLI

### Setup

```bash
git clone https://github.com/your-username/iatethis.git
cd iatethis
npm install
```

### Dev Server

To run the local Vite dev server:

```bash
npm run dev
```

To run with Cloudflare Workers AI bindings:

```bash
npm run build
npx wrangler dev --port 8787
```

Open `http://localhost:8787` (or `http://localhost:5173` for Vite).

### Tests

```bash
npm test
```

---
