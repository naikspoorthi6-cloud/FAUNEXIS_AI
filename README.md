# FAUNEXIS AI

*See Nature. Recognize Intelligence.*

FAUNEXIS AI is a responsive Progressive Web App (PWA) for real-time wildlife detection, photo-based species identification, verified conservation lookups, community wildlife sighting reports, and conservation education.

## Features

### Core Recognition (Existing, Preserved)
- **Live Camera Detection**: On-device TensorFlow.js (`coco-ssd`) animal detection with bounding-box tracking (`src/lib/tracker.ts`) directly in the browser.
- **Image Recognition**: Upload or capture a photo to identify animals via the server-side Gemini endpoint (`/api/analyze-image`), returning common and scientific names, confidence score, habitat, geographic distribution, diet, behaviour, and interesting facts.
- **History & Bookmarks**: Save, inspect, and manage past identification records locally (IndexedDB) and synced to Firebase Firestore when signed in.
- **Installable PWA**: Offline detection banner, web app manifest, service worker, and install prompt.

### Wildlife Conservation & Community Upgrades
- **Verified Endangered Species Information**: Automatic lookup via `/api/conservation` combining optional direct IUCN Red List API v4 with free public GBIF, iNaturalist, and Wikipedia sources. Conservation categories are never invented by the AI—species without verified records are explicitly labeled `Data Unavailable`. Includes habitat, distribution, diet, behaviour, major threats, and protection guidance.
- **Enhanced Identification Results**: Updated results view displaying species behaviour, verified conservation status (`ConservationCard`), protection notes, and a one-tap **Report sighting** action that pre-fills the sighting form.
- **Wildlife Sighting Reports & Moderation**:
  - Signed-in users with verified email can upload a sighting photo, enter the animal's common (and optional scientific) name, run a live IUCN status check, choose the sighting date, pick a general location (search, map click, or opt-in GPS), add optional notes, and flag sensitive habitats.
  - Users can view their submitted reports with live moderation status (`Pending review`, `Approved`, `Rejected`) and edit or withdraw their own pending submissions.
  - Administrators get a dedicated **Moderation** tab to approve, reject, add reviewer notes, upgrade location privacy, or delete reports. Unapproved sightings are never shown as confirmed community records.
- **Interactive Wildlife Sighting Map (Google Maps)**:
  - Displays **approved** community sightings only using `@vis.gl/react-google-maps` (`AdvancedMarker`, `Pin`, and `Circle`).
  - Filter by animal species/region, date range, and protected-zone toggle, with a detail panel showing photos, dates, verified status, and notes.
  - **Sensitive Location Protection**: Sightings of `EW`, `CR`, `EN`, `VU`, or `NT` species (or user-flagged sensitive habitats) automatically replace the exact pinpoint marker with a shaded approximate 15 km zone. Exact coordinates are obfuscated before writing to the public document and isolated in a restricted subcollection (`/sightings/{id}/private/location`) readable only by the reporter and verified admins.
- **Wildlife Conservation Hub**: Dedicated educational section with a live IUCN species lookup tool, IUCN Red List category guide, conservation guidelines, habitat protection, responsible wildlife photography practices, major threats to wildlife, and links to recognized conservation organizations (IUCN, WWF, WCS, BirdLife International, Conservation International, CITES, and GBIF).
- **User Dashboard**: Expanded home screen showing Quick Actions (Live Detection, Image Recognition, Sightings, Conservation), real account metrics (total scans, animals spotted, saved entries, sighting reports), tabbed views (`Recent history`, `Saved`, `My sightings`), previously identified species, biological category shortcuts, cloud sync status, and a direct admin moderation link.

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS v4, Lucide React
- **AI / Vision**: `@tensorflow/tfjs` + `@tensorflow-models/coco-ssd` (client-side live detection), `@google/genai` (server-side photo identification)
- **Maps & Geocoding**: `@vis.gl/react-google-maps` (Maps JavaScript API) and Google Geocoding API v4 (proxied server-side)
- **Backend**: Express 4 (`server.ts`, serving Vite middleware in dev and `dist/` in production)
- **Database, Auth & Storage**: Firebase Authentication, Cloud Firestore, Firebase Storage (with IndexedDB fallback)

## Project Structure

```text
.
├── server.ts                       # Express API (/api/health, /api/analyze-image, /api/conservation, /api/geocode)
├── firebase-applet-config.json     # Firebase client configuration
├── firebase-blueprint.json         # Firestore entity schemas
├── firestore.rules                 # Firestore security rules (owner/admin/privacy enforcement)
├── firestore.rules.test.ts         # Automated security rule verification script
├── security_spec.md                # Security invariants and adversarial test cases
├── .env.example                    # Environment variable template
├── public/                         # Static assets, manifest, service worker
└── src/
    ├── App.tsx                     # Root application state and navigation
    ├── main.tsx                    # Entry point and Google Maps auth/quota listener
    ├── index.css                   # Tailwind v4 imports and theme tokens
    ├── types/faunexis.ts           # Shared TypeScript interfaces and types
    ├── components/
    │   ├── AnnotatedPhoto.tsx      # Detection bounding-box overlay
    │   ├── AppShell.tsx            # Responsive desktop top bar, footer, and mobile bottom nav
    │   ├── ConfirmDialog.tsx       # Accessible confirmation modal
    │   ├── ConservationCard.tsx    # Verified IUCN status, threats, and protection panel
    │   ├── ErrorBoundary.tsx       # React error boundary
    │   ├── FaunexisLogo.tsx        # Brand mark
    │   ├── PWAInstallButton.tsx    # PWA install trigger
    │   ├── SightingsMap.tsx        # Interactive Google Maps sightings view & location picker
    │   └── SplashScreen.tsx        # Launch screen
    ├── hooks/
    │   ├── useOnlineStatus.ts      # Online/offline connectivity hook
    │   └── usePWAInstall.ts        # beforeinstallprompt hook
    ├── lib/
    │   ├── animalDetector.ts       # TensorFlow.js coco-ssd loader and inference
    │   ├── api.ts                  # Client helpers for /api/* routes
    │   ├── conservationGuides.ts   # Static educational conservation content & org links
    │   ├── firebase.ts             # Firebase Auth, Firestore, Storage initialization
    │   ├── formatters.ts           # Date, conservation tone, and moderation label formatters
    │   ├── imageUtils.ts           # Client image resizing/compression helpers
    │   ├── localStore.ts           # IndexedDB offline/local storage
    │   ├── recordsService.ts       # Firestore detection record CRUD
    │   ├── schemaLimits.ts         # Validation bounds, URL safety, coordinate obfuscation
    │   ├── sightingsService.ts     # Sighting report submission, upload, queries, moderation
    │   └── tracker.ts              # Multi-frame bounding-box tracker
    └── screens/
        ├── ConservationScreen.tsx  # Educational conservation hub & live IUCN lookup
        ├── HistoryScreen.tsx       # Full detection history and bookmarks
        ├── HomeScreen.tsx          # User dashboard
        ├── LiveCameraScreen.tsx    # Real-time camera detection
        ├── ResultsScreen.tsx       # Identification result + conservation card
        ├── SettingsScreen.tsx      # Account, sync, and app preferences
        ├── SightingsScreen.tsx     # Community map, report form, my reports, admin moderation
        └── UploadScreen.tsx        # Photo upload & capture for AI identification
```

## Environment Variables

Copy `.env.example` or configure secrets in your hosting environment:

| Variable | Required | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | Yes | Server-side Gemini image identification (`/api/analyze-image`). |
| `APP_URL` | Yes | Public application URL used for self-referential links/callbacks. |
| `VITE_GOOGLE_MAPS_API_KEY` | Yes | Interactive Google Maps rendering and server-side Geocoding API v4 (`/api/geocode`). |
| `IUCN_API_TOKEN` | No | Optional server-side token for direct IUCN Red List API v4 lookups. When omitted, free public GBIF and iNaturalist APIs are queried automatically. |

Keep all API keys in environment variables/secrets and never commit real credentials to source control. Restrict your Google Maps API key to your allowed HTTP referrers and required APIs (Maps JavaScript API and Geocoding API).

## Scripts

```bash
npm run dev       # Start Express + Vite dev server on port 3000
npm run build     # Build production frontend bundle to dist/
npm run start     # Serve built app via Express on port 3000
npm run lint      # Run TypeScript type checking (tsc --noEmit)
```

Security rule checks:

```bash
npx eslint firestore.rules
npx tsx firestore.rules.test.ts
```

## Firebase Setup & Admin Access

- **Project ID**: `confident-monolith-9f6vf`
- **Firestore Database ID**: `ai-studio-f82c419d-8328-49c5-8b8e-f1f5c3477a95` (named database configured in `firebase-applet-config.json`)
- **Admin Moderation**:
  - The bootstrapped admin account (`naikspoorthi6@gmail.com`, with verified email) automatically has access to the **Moderation** tab.
  - To grant admin access to additional users, create a document at `/admins/{userUid}` in Firestore via the Firebase Console or Admin SDK (client writes to `/admins` are blocked by `firestore.rules`).

### Optional: Firebase Storage Rules for Shared Sighting Photos

Sighting photos are compressed client-side and uploaded to `sightings/{sightingId}.jpg` in Firebase Storage. If Firebase Storage is not enabled or denies uploads, FAUNEXIS AI falls back gracefully to storing the photo locally in the uploader's browser (IndexedDB) and alerts the uploader that other users will not see the image until Storage is configured.

To enable cross-user sighting photos, add rules similar to the following in **Firebase Console → Storage → Rules** (review before production):

```javascript
rules_version = '2';
service firebase.storage {
  match /b/{bucket}/o {
    match /sightings/{fileName} {
      allow read: if true;
      allow write: if request.auth != null
                   && request.auth.token.email_verified == true
                   && fileName.matches('^[a-zA-Z0-9_-]{8,64}\\.jpg$')
                   && request.resource.size < 2 * 1024 * 1024
                   && request.resource.contentType == 'image/jpeg';
    }
  }
}
```

## API Endpoints

- `GET /api/health` — Returns service availability and boolean flags (`geminiConfigured`, `mapsConfigured`, `iucnTokenConfigured`).
- `POST /api/analyze-image` — Validates base64 payload, MIME type, size, and JPEG/PNG/WebP magic bytes before calling Gemini.
- `GET /api/conservation?scientificName=...&commonName=...` — Rate-limited, cached lookup against allowlisted conservation APIs (optional IUCN v4, GBIF, iNaturalist, Wikipedia) with redirect-host validation.
- `GET /api/geocode?q=...` — Rate-limited, 1-hour cached lookup proxying Google Geocoding API v4 with `X-Goog-FieldMask` and attribution headers.

## Security & Privacy Highlights

- **Server-side secrets**: Gemini, IUCN, and geocoding proxy calls execute on the Express server; keys are never hardcoded in source.
- **Image validation**: `/api/analyze-image` verifies file signature bytes (JPEG/PNG/WebP) in addition to MIME type and size limits; sighting photos are re-encoded and capped client-side.
- **Strict Firestore rules**:
  - Detection records are strictly private to their owner.
  - Sightings can only be created with `moderationStatus == 'pending'` by verified signed-in users.
  - Public queries only return `approved` sightings; owners can view and edit/delete only their own `pending` reports.
  - Only verified admins can approve, reject, or delete arbitrary sightings.
  - Sensitive statuses (`EW`, `CR`, `EN`, `VU`, `NT`) are enforced at the database layer to require `isSensitive == true`, `locationObfuscated == true`, and `uncertaintyRadiusKm >= 10`.
  - Exact coordinates for sensitive sightings live in `/sightings/{id}/private/location`, readable solely by the reporter and verified admins.
- **URL & input sanitization**: All external links are validated against `https://` allowlists; React renders all user-supplied text safely without raw HTML injection.

## Google Maps Platform Attribution

Interactive maps and location search use the Google Maps Platform **Maps JavaScript API** (via `@vis.gl/react-google-maps`) and **Geocoding API (v4)**. Usage is subject to the [Google Maps Platform Terms of Service](https://cloud.google.com/maps-platform/terms) and may incur costs against the associated Google Cloud billing account.
