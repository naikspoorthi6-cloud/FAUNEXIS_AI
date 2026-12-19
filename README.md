# Faunexis AI

> *See Nature. Recognize Intelligence.*

**Faunexis AI** is a full-stack, AI-powered animal and bird identification and wildlife observation platform. Users can upload photographs or scan through a live camera feed to identify visible wildlife, inspect verified conservation status data, save personal field notes across devices, and contribute moderated sightings to a privacy-conscious community map.

**Live Application:** [https://faunexis-ai.ai.studio/](https://faunexis-ai.ai.studio/)

---

![React](https://img.shields.io/badge/React-19-20232A?logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-Express_4-339933?logo=node.js&logoColor=white)
![Firebase](https://img.shields.io/badge/Firebase-Firestore_%26_Auth-FFCA28?logo=firebase&logoColor=111)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4-06B6D4?logo=tailwind-css&logoColor=white)

---

## Table of Contents

- [Project Overview](#project-overview)
- [Features](#features)
- [Technology Stack](#technology-stack)
- [Architecture](#architecture)
- [Project Structure](#project-structure)
- [Installation and Local Setup](#installation-and-local-setup)
- [Environment Variables](#environment-variables)
- [Security and Privacy](#security-and-privacy)
- [Challenges and Technical Learning](#challenges-and-technical-learning)
- [Future Improvements](#future-improvements)
- [Project Status](#project-status)
- [Acknowledgements](#acknowledgements)
- [Disclaimer](#disclaimer)
- [License](#license)

---

## Project Overview

Identifying wildlife from a quick field photograph often requires flipping between multiple guidebooks, biodiversity databases, and note apps. **Faunexis AI** brings those steps into one progressive web application (PWA):

- **Fast identification:** Resized photographs are analyzed by Google Gemini via a server-side proxy, returning primary species identifications quickly while loading detailed species traits in parallel.
- **Reliable conservation context:** IUCN conservation status is queried separately from biodiversity APIs instead of relying on AI guesses, clearly distinguishing unavailable records from verified assessments.
- **Cross-device continuity:** Authenticated users keep their identification history, photographs, bookmarks, and field notes synchronized through Firebase and cloud image storage.
- **Responsible community sharing:** Wildlife sightings go through moderation before appearing on the public map, with coordinate rounding and optional 15 km obfuscation to protect sensitive species.

---

## Features

### 1. AI-Powered Animal and Bird Identification
- Upload JPEG, PNG, or WebP photographs (up to 20 MB raw, resized and compressed client-side before transmission) or capture frames from the **Live Camera** scanner.
- Server-side **Google Gemini API** analysis identifies visible animals and birds, returning common names, scientific names, biological categories, bounding boxes, and model confidence estimates.
- Supports single and multiple animal detections, as well as explicit `uncertain`, `poor_quality`, and `no_animal` outcomes.
- Includes an **on-device fallback detector** using TensorFlow.js (`COCO-SSD`, `MobileNet`) and **ONNX Runtime Web** running a quantized **BioCLIP (TreeOfLife-10M)** model when cloud vision is unavailable or rate-limited.

### 2. Species and Conservation Information
- Retrieves supplementary traits (habitat, diet, geographical distribution, visible physical characteristics, general threats, and protection notes) asynchronously via a cached endpoint so primary identifications render without waiting.
- Queries authoritative biodiversity sources for IUCN conservation status:
  - **iNaturalist API** (`api.inaturalist.org`)
  - **GBIF Backbone Taxonomy API** (`api.gbif.org`)
  - **IUCN Red List API v4** (optional, when `IUCN_API_TOKEN` is configured)
  - **Wikipedia summary** fallback for general overview context when needed
- Displays `UNAVAILABLE` clearly when no verified conservation status can be confirmed.

### 3. Detection History & Cross-Device Synchronization
- Stores identification records in Cloud Firestore under `users/{userId}/detections/{detectionId}` for verified signed-in users.
- Supports guest/local-only usage via browser storage and migrates pending local records to the user's cloud account after Google Sign-In.
- Supports bookmarking, deleting records, and retrieving associated photographs across desktop and mobile devices.

### 4. Field Notes
- Users can attach personal observations (notes on behavior, location context, or sighting details) directly to any identification record.
- Writes only the note and bookmark fields (`isSaved`, `userNotes`, `updatedAt`) to the existing Firestore record without re-triggering AI analysis or image uploads.
- Enforces duplicate-click locking, an offline check, a 12-second write timeout, UTF-8 byte clamping (matching Firestore's 500-byte rule), honest `Saving…` / `Saved` states, and inline error recovery that preserves typed text on failure.

### 5. Wildlife Sightings & Moderation
- Authenticated users can submit wildlife sightings with photographs, species names, dates, general locations, descriptions, and optional sensitivity flags.
- Tracks moderation state (`pending`, `approved`, `rejected`) in Firestore:
  - **Pending and rejected** sightings are visible only to their reporter and verified administrators.
  - **Approved** sightings are visible to the community.
  - Reporters cannot self-approve submissions, and attaching a new photo to an approved sighting re-queues it for moderation review.

### 6. Community Wildlife Map
- Interactive map powered by **Google Maps** (`@vis.gl/react-google-maps`) displaying **approved** sightings only, with search and filter controls.
- Protects species locations by rounding standard coordinates to two decimal places and snapping/jittering sensitive sightings onto a `0.1°` grid displayed as an approximate shaded **15 km region** with no pinpoint marker.
- Includes a server-side geocoding proxy (`/api/geocode`) with rate limiting and response caching for location search.

### 7. Authentication & Account Management
- **Firebase Authentication** with **Google Sign-In** (popup flow) and verified email checks enforced across both client operations and Firestore security rules.
- Account preferences and history stay isolated per user UID, with live sync status indicators in Settings.

### 8. Cloud Image Storage
- Uses **ImageKit** via authenticated server-side API endpoints (`/api/detections/upload-photo`, `/api/sightings/upload-photo`, lookup, and delete routes) so private storage credentials never enter the browser bundle.
- Separates binary image storage (ImageKit, with optional Firebase Cloud Storage rules configured as a fallback) from structured metadata stored in Cloud Firestore.
- Photo URLs and file references stored in Firestore are validated by security rules to ensure they match the uploader's UID and record/sighting ID.

### 9. Administrator Moderation
- Verified administrators can review submitted sightings, approve or reject entries with moderation notes, tighten location privacy, repair missing photos, or remove reports.
- Admin status is enforced by Firestore and Storage security rules rather than client-side UI checks alone.

### 10. Progressive Web App (PWA) Support
- Includes a Web App Manifest (`public/manifest.webmanifest`), icons, install prompt hook, and service worker (`public/sw.js`) that preserves cached on-device model assets for offline resilience.

---

## Technology Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 19, TypeScript, Vite 8, Tailwind CSS v4, Lucide React |
| **Backend** | Node.js, Express 4 (`server.ts`), `dotenv`, `tsx` |
| **Cloud AI** | Google Gemini API (`@google/genai` SDK — `gemini-helium` / `gemini-3.5-flash-lite`) |
| **On-Device / Fallback AI** | TensorFlow.js (`@tensorflow/tfjs`), COCO-SSD, MobileNet, ONNX Runtime Web (`onnxruntime-web`), BioCLIP (TreeOfLife-10M) |
| **Database** | Firebase Cloud Firestore (named database) |
| **Authentication** | Firebase Authentication (Google Sign-In) |
| **Image Storage** | ImageKit (server-side API), Firebase Cloud Storage rules (optional fallback) |
| **Biodiversity & Conservation** | iNaturalist API, GBIF Backbone API, IUCN Red List API v4 (optional), Wikipedia summary fallback |
| **Maps & Geocoding** | Google Maps (`@vis.gl/react-google-maps`), Google Geocoding API v4 (server proxy) |
| **Tooling & Testing** | npm, TypeScript (`tsc --noEmit`), ESLint, custom rules test suite (`firestore.rules.test.ts`) |

---

## Architecture

Faunexis AI runs a single-service architecture in which an Express server (`server.ts`) serves both the REST API routes (`/api/*`) and the Vite application (middleware in development, built `dist/` bundle in production). Keeping Gemini, ImageKit, IUCN, and geocoding calls behind server-side endpoints prevents private credentials from reaching the client.

```mermaid
flowchart TD
    User["User (Web / Mobile PWA)"] --> Client["React + Vite Frontend"]
    Client -->|Google Sign-In| Auth["Firebase Authentication"]
    Client -->|Read / Write Metadata| DB["Cloud Firestore"]
    Client -->|Resized Image / Note / Query| API["Express Server (server.ts)"]
    Client -.->|Offline / Rate-Limit Fallback| LocalML["TF.js + ONNX BioCLIP"]

    API -->|Vision & Species Details| Gemini["Google Gemini API"]
    API -->|Upload / Fetch / Delete Photos| ImageKit["ImageKit Cloud Storage"]
    API -->|Conservation Lookups| Bio["iNaturalist / GBIF / IUCN v4"]
    API -->|Address Search| Geo["Google Geocoding API v4"]
```

### Typical Identification & Sighting Workflow

1. The user uploads or captures a photograph; the client validates the format, resizes it (max `960 px`), and compresses it before sending.
2. `POST /api/analyze-image` sends the image to Gemini and returns the primary species identification right away.
3. In parallel, `POST /api/species-details` retrieves cached/supplementary biology details, `GET /api/conservation` fetches authoritative IUCN data, and (for signed-in users with auto-save enabled) the image uploads to ImageKit via `/api/detections/upload-photo`.
4. Identification metadata, field notes, and ImageKit references are persisted in Cloud Firestore under the authenticated user's UID.
5. Returning on another device with the same Google account retrieves both the Firestore metadata and cloud-hosted photographs.
6. When submitted as a wildlife sighting, exact coordinates (if stored) go to a restricted `private/location` subdocument while obfuscated public coordinates are saved on the sighting record pending administrator review.

---

## Project Structure

```text
.
├── .env.example                 # Placeholder environment variable template
├── .gitignore                   # Excludes node_modules, build artifacts, and .env* files
├── firebase.json                # Firestore named database and rules configuration
├── firebase-applet-config.json  # Public Firebase web client configuration
├── firebase-blueprint.json      # Firestore schema blueprint
├── firestore.rules              # Role-based Firestore security rules
├── firestore.rules.test.ts      # Security rules verification suite (24 checks)
├── storage.rules                # Firebase Cloud Storage security rules (fallback)
├── index.html                   # HTML entry point and PWA/meta tags
├── metadata.json                # App metadata and capabilities
├── package.json                 # Dependencies and npm scripts
├── server.ts                    # Express API server, proxies, and Vite integration
├── tsconfig.json                # TypeScript configuration
├── vite.config.ts               # Vite build config (copies assets and ONNX WASM files)
├── public/
│   ├── data/                    # BioCLIP wildlife index files (.json, .f16)
│   ├── assets/                  # Static public assets
│   ├── manifest.webmanifest     # PWA manifest
│   └── sw.js                    # Service worker for caching and offline model support
└── src/
    ├── main.tsx                 # React entry point
    ├── App.tsx                  # Root app state, auth handling, and workflow orchestration
    ├── index.css                # Tailwind CSS v4 styles and theme tokens
    ├── components/              # Reusable UI (map, annotated photo, logo, dialogs, PWA)
    ├── screens/                 # Home, Upload, Live Camera, Results, History,
    │                            # Sightings, Conservation, and Settings screens
    ├── hooks/                   # useOnlineStatus, usePWAInstall
    ├── types/                   # Shared TypeScript interfaces
    ├── assets/images/           # Bundled hero and feature card images
    └── lib/                     # Firebase, API client, ImageKit uploads, schema limits,
                                 # local store, records/sightings services, ML detectors
```

---

## Installation and Local Setup

### Prerequisites

- **Node.js** (v20+ recommended) and **npm**
- A **Google AI Studio / Gemini API** key
- A **Firebase** project with **Google Sign-In** enabled and a **Cloud Firestore** database
- *(Recommended)* An **ImageKit** account for permanent cross-device photo storage
- *(Optional)* A **Google Maps API key** (with Maps JavaScript API & Geocoding API enabled) for the interactive map
- *(Optional)* An **IUCN Red List API v4** token (falls back to public iNaturalist and GBIF APIs if omitted)

### Setup Steps

1. **Clone the repository**

   ```bash
   git clone <your-repository-url>
   cd <repository-folder>
   ```

2. **Install dependencies**

   ```bash
   npm install
   ```

3. **Configure environment variables**

   Copy `.env.example` to `.env` and fill in your own credentials:

   ```bash
   cp .env.example .env
   ```

   Never commit `.env` to Git.

4. **Start the development server**

   ```bash
   npm run dev
   ```

   This runs `tsx server.ts`, starting the Express API and Vite middleware together on port `3000` (`http://localhost:3000`).

5. **Build and run for production**

   ```bash
   npm run build
   npm start
   ```

6. **Useful verification commands**

   ```bash
   npm run lint                    # Type-check with tsc --noEmit
   npx tsx firestore.rules.test.ts # Run Firestore & Storage security rule checks
   npm run preview                 # Preview the built frontend
   npm run clean                   # Remove dist/ and server.js
   ```

---

## Environment Variables

All placeholder keys are documented in `.env.example`.

| Variable | Scope | Required | Purpose |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | Server-only | Yes | Authenticates server-side requests to the Google Gemini API. |
| `APP_URL` | Server-only | Yes (hosted) | Hosted application base URL used for callbacks and links. |
| `VITE_GOOGLE_MAPS_API_KEY` | Browser & Server | Optional | Enables the interactive Google Maps view and server-side Geocoding API v4 lookups. Restrict by HTTP referrer in Google Cloud Console. |
| `IUCN_API_TOKEN` | Server-only | Optional | Enables direct IUCN Red List API v4 lookups. When omitted, iNaturalist and GBIF are queried instead. |
| `IMAGEKIT_PRIVATE_KEY` | Server-only | Optional | Private key for server-side ImageKit uploads and deletions. |
| `IMAGEKIT_URL_ENDPOINT` | Server-only | Optional | Your ImageKit delivery endpoint (`https://ik.imagekit.io/<your_id>`). |

---

## Security and Privacy

- **Server-side secret isolation:** Private credentials (`GEMINI_API_KEY`, `IMAGEKIT_PRIVATE_KEY`, `IUCN_API_TOKEN`) are read exclusively inside `server.ts` and are never embedded in the frontend bundle.
- **Public vs. private keys:** The Firebase Web API key and browser Maps key are public client identifiers designed to identify a project to Google services—they are distinct from private server credentials and should be protected with Google Cloud API key restrictions and authorized domains. No actual key values are stored in this README.
- **Environment file hygiene:** `.gitignore` ignores `.env*` while explicitly keeping `.env.example`.
- **Database & storage rules:** `firestore.rules` uses a global default-deny fallback, requires verified Google authentication (`email_verified == true`), restricts `users/{uid}/detections` to the owner, validates field lengths and URL bindings, and prevents reporters from self-approving sightings.
- **Wildlife location privacy:** Standard public sightings are rounded to two decimal places. Sensitive sightings are snapped and randomly jittered on a `0.1°` grid and rendered as a shaded **15 km region** without a pinpoint marker. Exact coordinates are written only to `sightings/{sightingId}/private/location` (`allow list: if false`, `allow update: if false`), readable solely by the original reporter and verified administrators.
- **Cloud image access note:** ImageKit and tokenized Firebase Storage URLs referenced by Firestore documents rely on Firestore security rules to restrict who can read pending/rejected sighting documents and private detection records. Approved sightings are intentionally public to the community.

---

## Challenges and Technical Learning

Some of the key engineering problems worked through during development include:

- **Reducing AI identification latency:** Initial end-to-end image identification took too long because large uploads, verbose prompts, and supplementary queries ran sequentially. Resizing images client-side (`960 px` max), switching to a slim primary vision schema, running species details and conservation lookups in parallel, and caching repeat species queries brought primary results forward progressively.
- **Resilient multi-service integration:** Coordinating Gemini, ImageKit, iNaturalist, GBIF, IUCN, and Google Maps meant handling rate limits, timeouts, and partial failures gracefully—plus adding an on-device BioCLIP/TensorFlow.js fallback when cloud vision is unavailable.
- **Cross-device photo persistence:** Ensuring photos uploaded from one device load reliably on another required separating permanent ImageKit cloud references in Firestore from device-local caches and validating URL ownership in security rules.
- **Race conditions in asynchronous saves:** Clicking **Save note** immediately after identification initially competed with background saving and slow photo uploads. Separating note updates (`updateDoc`) from image uploads, adding timeouts, tracking in-flight record creation, and clamping UTF-8 byte lengths improved reliability and UX honesty.
- **Security rules engineering:** Writing and testing strict Firestore and Storage rules (`firestore.rules.test.ts`) to support private histories, community moderation, photo re-attachment, and sensitive-location isolation without exposing private data.

---

## Future Improvements

Planned or potential future enhancements (not yet implemented):

- Further improvements to species identification accuracy, especially for rare and regional taxa.
- Multilingual interface support and localized species names.
- Wildlife audio recognition for bird calls and mammal vocalizations.
- Expanded conservation trend visualizations and habitat insights.
- Automated end-to-end browser and cross-device regression tests covering auth, uploads, and offline recovery.

---

## Project Status

**Active Portfolio Project / Deployed Preview.** Core features—AI identification, species and conservation lookups, cross-device detection history, field notes, ImageKit cloud storage, community sightings with moderation, and privacy-aware mapping—are implemented and deployed. Ongoing testing focuses on real-world mobile-to-desktop synchronization and network-failure recovery.

---

## Acknowledgements

- [Google Gemini API](https://ai.google.dev/) (`@google/genai`)
- [Firebase](https://firebase.google.com/) (Cloud Firestore, Authentication, Cloud Storage)
- [ImageKit](https://imagekit.io/) for cloud image storage and delivery
- [iNaturalist](https://www.inaturalist.org/), [GBIF](https://www.gbif.org/), [IUCN Red List](https://www.iucnredlist.org/), and [Wikipedia](https://www.wikipedia.org/) for biodiversity and conservation data
- [BioCLIP / TreeOfLife-10M](https://imageomics.github.io/bioclip/) (Imageomics Institute), [ONNX Runtime Web](https://onnxruntime.ai/), and [TensorFlow.js](https://www.tensorflow.org/js)
- [Google Maps Platform](https://mapsplatform.google.com/) and [Lucide Icons](https://lucide.dev/)

---

## Disclaimer

Species identifications generated by Faunexis AI are automated estimates based on visible cues in submitted photographs or video frames. They are **not** expert-verified biological determinations and should be independently confirmed for scientific, medical, safety, or conservation decisions. Conservation status data depends on third-party biodiversity databases and may occasionally be unavailable or outdated.

---

## License

No `LICENSE` file is currently included in this repository. Add a license (for example, MIT) if you intend to open-source the project for reuse.
