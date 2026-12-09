# BaranggEye — See. Report. Verify.

Community web app for reporting and verifying barangay infrastructure issues.

## Run it
Needs Node 22.13 or newer (nothing to compile).
```
npm install
npm start
```
Open http://localhost:3000

## Demo accounts (created automatically on first start)
| Role | Email | Password |
|---|---|---|
| Resident (sample) | `sample@baranggeye.local` | `sample123` |
| LGU (Barangay Banilad) | `lgu@baranggeye.local` | `lgu123` |
| Admin | `admin@baranggeye.local` | `admin123` |

The login page has "Use" buttons that fill these in. Remove that box and change the admin password
(`ADMIN_EMAIL` / `ADMIN_PASSWORD` env vars) before any real deployment.
LGU staff sign up with the LGU option, **pick their barangay**, and can't log in until the admin approves them under **Approvals**.

## AI in BaranggEye (for the AIS requirement)
Two AI features that work together on the **Report** screen and in the LGU tools.

**1. Smart photo check (Google Gemini vision)**
- When a resident picks a photo, the AI suggests the **category** (pothole / streetlight / drainage / trash), a
  **severity** (low / medium / high), a confidence %, and a one-line description. The form is pre-filled, but never
  overwrites what the resident already chose or typed, and warns if the resident's category disagrees with the AI.
- LGU staff see the AI severity tag in the ticket list and the full AI result in the ticket.
- **Before/after fix check:** when the LGU uploads an "after" photo, the AI compares it with the "before" photo and says
  whether it looks fixed. LGU sees it on the ticket. Residents see it in Resibo Verify as extra context.

**2. Duplicate detector**
- When a pin is dropped, it finds open reports of the same kind within **60 m**, ranked by distance and description
  similarity (runs locally, no AI needed). If a photo is attached, Gemini also compares the two photos and confirms
  whether they show the same problem, or removes the match if they clearly don't.
- The resident sees "Likely the same / Possibly the same" and can tap **Upvote instead**, or ignore it and submit.

### Turn the AI on
1. Get a free key at https://aistudio.google.com/apikey
2. Copy `.env.example` to `.env` (same folder as `server.js`) and paste the key after `GEMINI_API_KEY=`
3. Restart `npm start`

No key = the app still works. The photo check and photo comparison are simply off, and the duplicate detector falls back
to distance + description matching. If you get a "model not found" error, set `GEMINI_MODEL` in `.env` to a current
model name from Google AI Studio (default: `gemini-3.8-flash`).

### Responsible-AI choices (good material for your report)
- **Human in the loop:** the AI only suggests. Residents choose the category, residents' votes close tickets, and the
  LGU decides what to do. Every AI result is labelled "AI suggestion only".
- **Transparency:** confidence % is always shown; the AI never hides or blocks a report.
- **Privacy:** only the photo is sent to Google. No names, accounts or exact location. The prompt tells the AI not to
  identify people or read license plates. Photos of public streets can still include bystanders, so tell users.
- **Limits:** it can be wrong (dark or blurry photos, unusual angles). That's why it is a suggestion, and why the
  residents' Verify/Dispute vote stays in charge.
- **Cost control:** results are cached by photo hash (the same photo is never sent twice), photos are shrunk in the
  browser before upload, and each resident gets 40 AI calls per hour (`AI_LIMIT_PER_HOUR`).
- **Busy-model protection:** a busy Gemini model (503/429) is retried once, then the app falls back to `GEMINI_FALLBACK_MODELS`.
- **Failure-safe:** if Gemini is down, rate-limited or answers badly, the form shows a friendly note and keeps working.
- Server-side, AI results are matched to a report by the photo's hash, so a client can't fake AI fields.

## Barangays and who sees what
- **Auto-assignment:** every report is matched to a Mandaue City barangay from its map pin (point-in-polygon on the 27
  barangay boundaries in `geo/`). The resident sees "This will be sent to Barangay X" before submitting. That barangay's
  LGU owns the ticket. A pin outside Mandaue gets no barangay (only an admin can update it).
- **LGU dashboard:** defaults to the LGU's own barangay; the "All barangays" button shows everyone's (with a by-barangay
  breakdown). Tickets and Analytics follow the same switch. Admins get a dropdown to view any barangay or all.
- **Edit rule:** an LGU can update only its own barangay's tickets; other barangays' tickets are view-only.
- LGU accounts created before this feature are asked once to pick their barangay.
- **Residents** get a simple Home (report, fixes to verify, my latest reports, map). No dashboard, totals or percentages;
  those are LGU/admin only (the API refuses residents too).
- **Boundary accuracy:** the boundaries are simplified PSA data (see `geo/SOURCE.txt`, CC BY-IGO), so pins very close to
  a barangay border can land in the neighbour. Pins up to 300 m outside every boundary snap to the nearest barangay.

## What else is inside
- **Home, LGU/admin** (bento overview): resolution rate, status board, needs-attention counts, average time to resolve,
  reports this week, priority queue, latest reports, by-category progress, departments at work.
  Logged-out visitors only see a plain cover page with Log in / Sign up.
- **Tickets** (LGU): every report in one list, most upvoted first, with colour-coded filter chips.
- **Resibo Verify**: a fixed ticket closes after **4 verifies**; **4 disputes** send it back to In Progress.
- Back buttons on every screen opened from another screen.
- Only residents report, upvote and verify. Only LGU/admin update tickets.

## Stack
Node 22.13+, Express, SQLite via libSQL (local file, or Turso when configured), vanilla JS, Leaflet + OpenStreetMap, Google Gemini API through the official `@google/genai` SDK (system instructions, Temperature 0.2 / Top-P 0.95 / Top-K 40, JSON response schema, safety settings, streaming).
Data lives in `baranggeye.db`, photos in `uploads/` (set `DATA_DIR` to store them elsewhere).

## Keeping your data (Turso)

By default the app saves everything (accounts, reports, photos) in `baranggeye.db` next to `server.js`. That is fine on your own
computer, but free hosts such as Render's free plan wipe their disk every time the service sleeps or redeploys. To keep data there,
use a free Turso database (hosted SQLite):

1. Sign up at https://turso.tech and create a database (pick a region near your host, e.g. Singapore).
2. Copy the database URL (`libsql://...turso.io`) and create an auth token for it.
3. Add two environment variables on your host (or in `.env` locally): `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`
   (`DATABASE_URL` / `DATABASE_TOKEN` also work).
4. Restart. The tables are created automatically on first start, and photos are stored in the database too.

Without those two variables the app keeps using the local file, so nothing changes for local development.
