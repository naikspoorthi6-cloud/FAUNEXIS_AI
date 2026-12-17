# 🐾 FAUNEXIS AI
### See Nature. Recognize Intelligence.

**An AI-Powered Animal Detection, Recognition and Classification System**

<p align="center">
  <a href="https://faunexis-ai.ai.studio/">
    <img src="https://img.shields.io/badge/Live%20Application-Visit%20Now-16A085?style=for-the-badge" alt="Live Application">
  </a>
  <a href="https://github.com/naikspoorthi6-cloud/FAUNEXIS_AI">
    <img src="https://img.shields.io/badge/GitHub-Repository-181717?style=for-the-badge&logo=github" alt="GitHub Repository">
  </a>
</p>

---

## 🌿 About the Project

**FAUNEXIS AI** is an AI-powered, mobile-first Progressive Web Application (PWA) designed to detect, identify and classify animals using computer vision and artificial intelligence.

The application combines real-time, on-device animal detection with cloud-based image analysis to recognize animals, identify their visible physical characteristics, determine their biological classification and provide detailed information.

Users can identify animals in their surroundings through a live camera or upload photographs for detailed AI-powered analysis.

FAUNEXIS AI also verifies whether an animal is present in a camera frame or uploaded photograph, distinguishing actual animals from ordinary objects and animal-like images.

The application provides an installable experience, allowing users to install it directly on desktop and mobile devices through supported browsers without downloading it from the Google Play Store.

## 🔗 Project Links

| Resource | Link |
|---|---|
| Live Application | https://faunexis-ai.ai.studio/ |
| GitHub Repository | https://github.com/naikspoorthi6-cloud/FAUNEXIS_AI |
| Hosting Platform | Google AI Studio |

---

# ✨ Key Features

## 1. Real-Time Animal Detection

Identify animals in your surroundings using the device camera.

- Continuous live camera scanning.
- On-device object detection using TensorFlow.js and COCO-SSD.
- Automatic animal presence and absence verification.
- Bounding boxes around detected animals.
- Animal identification labels.
- Confidence score display.
- Multiple animal detection.
- Individual animal tracking.
- Front and rear camera switching.
- Flash/torch control where supported.
- Pause and resume scanning.
- Capture camera frames for detailed AI analysis.

**Currently supported on-device animal classes:**

1. Bird
2. Cat
3. Dog
4. Horse
5. Sheep
6. Cow
7. Elephant
8. Bear
9. Zebra
10. Giraffe

## 2. AI-Powered Image Recognition

Upload an image from your gallery or capture a photograph using the camera.

Google Gemini Vision analyzes the photograph and provides detailed animal identification.

The analysis includes:

**Animal Identification**
- Common animal name.
- Scientific name.
- Species.
- Breed or subspecies, when reliably identifiable.

**Physical Characteristics**
- Primary color.
- Secondary colors.
- Visible patterns and markings.
- Approximate physical appearance.

**Biological Classification**
- Mammals.
- Birds.
- Reptiles.
- Amphibians.
- Fish.
- Invertebrates.

**Additional Information**
- Natural habitat.
- Geographic distribution.
- Diet.
- General characteristics.
- Interesting facts.

The application also displays identification confidence and explanatory information.

## 3. Animal Presence and Absence Detection

FAUNEXIS AI distinguishes between five image-analysis outcomes:

| Status | Description |
|---|---|
| Identified | An animal has been successfully identified. |
| Multiple Identified | Multiple animals have been identified. |
| Uncertain | An animal is detected, but its identity is uncertain. |
| No Animal | No animal is found in the image. |
| Poor Quality | Image quality is insufficient for reliable identification. |

The system is designed to reject humans, statues, plush toys, drawings, cartoons, vehicles, plants, furniture, food and empty landscapes as animal detections.

It avoids inventing animal identities when the available visual information is insufficient.

## 4. Multiple Animal Recognition

Identify multiple animals within a single photograph or camera frame.

- Separate bounding boxes for individual animals.
- Individual identification labels.
- Separate confidence scores.
- Individual animal information.
- Animal selection through result tabs.
- Multi-animal tracking in live detection.

Uploaded-image analysis supports up to 15 identified animals per photograph.

## 5. Animal Information Dashboard

Every identified animal has a dedicated results section containing:

- Animal photograph.
- Common and scientific names.
- Species and breed information.
- Biological category.
- Primary and secondary colors.
- Physical characteristics.
- Habitat.
- Geographic distribution.
- Diet.
- Interesting facts.
- Identification confidence.

Users can also add personal field notes and bookmark identification results.

## 6. Detection History

Maintain and manage previously identified animals.

- View previous detection records.
- Search records using keywords.
- Filter by biological category.
- View saved/bookmarked animals.
- Add personal notes.
- Delete individual records.
- Clear complete detection history.
- Access guest-mode detection history.

## 7. Installable Application (PWA)

FAUNEXIS AI is developed as a Progressive Web Application, providing an application-like experience without requiring installation through an application store.

Users can install FAUNEXIS AI directly through supported web browsers.

**Desktop Installation:**
- Install through Google Chrome.
- Add FAUNEXIS AI to the Windows Start Menu.
- Create a desktop shortcut.
- Launch the application in a standalone window.
- Access it without opening a regular browser tab.

**Mobile Installation:**
- Install through supported mobile browsers.
- Add the application to the device's home screen.
- Launch it using its application icon.
- Experience a standalone mobile interface.

**Additional PWA Features:**
- Custom application branding and icons.
- Web App Manifest.
- Standalone display mode.
- Responsive mobile interface.
- Service Worker integration.
- Offline application-shell caching.
- Cached fonts and downloaded AI model resources.

**No Google Play Store or Microsoft Store download is required.**

---

# 🧠 AI Architecture

FAUNEXIS AI uses a hybrid AI architecture that combines on-device computer vision and cloud-based Vision AI.

The application has two primary AI processing pipelines.

## A. Real-Time Animal Detection

Real-time animal detection is performed directly inside the browser using TensorFlow.js and the COCO-SSD object detection model.

### Processing Workflow

```text
       Mobile Camera
             |
             v
       Frame Processing
             |
             v
         TensorFlow.js
             |
             v
         COCO-SSD Model
             |
             v
       Animal-Only Filter
             |
             v
       Multi-Animal Tracker
             |
             v
      Bounding Box Overlay
             |
             v
       Detection Results
```

**Technical Implementation:**
- TensorFlow.js for browser-based machine learning.
- COCO-SSD for object detection.
- WebGL acceleration with CPU fallback.
- Animal-only class filtering.
- Intersection-over-Union (IoU) tracking.
- Exponential Moving Average (EMA) bounding-box smoothing.

The live detection system uses a three-state status indicator:

| Indicator | Meaning |
|---|---|
| 🟢 Green | Animal Detected |
| 🟡 Amber | Identification Uncertain |
| ⚪ Grey | No Animal Detected |

The default detection confidence threshold is 60%.

Camera frames are processed locally without continuously uploading video to cloud services.

## B. Uploaded Image Recognition

Detailed photograph analysis is performed through Google Gemini Vision using a server-side Express backend.

### Processing Workflow

```text
       Image Upload
             |
             v
      Image Validation
             |
             v
      Client Resizing
             |
             v
      Express Backend
             |
             v
      Google Gemini Vision
             |
             v
      Animal Identification
             |
             v
    Physical Characteristics
             |
             v
    Biological Classification
             |
             v
       Sanitized Results
```

**Technical Implementation:**
- Google Gemini Vision for detailed image understanding.
- Server-side API integration.
- Image validation and preprocessing.
- Animal identification.
- Color and pattern analysis.
- Biological classification.
- Bounding-box generation.
- Structured response sanitization.

The vision service uses `store: false` for image analysis requests.

The backend also supports automatic model failover when the configured primary model encounters temporary high-demand or timeout errors.

---

# 🛠️ Technology Stack

| Category | Technology |
|---|---|
| Frontend | React 19 |
| Programming Language | TypeScript |
| Styling | Tailwind CSS v4 |
| Build Tool | Vite 8 |
| Icons | Lucide React |
| Real-Time AI | TensorFlow.js |
| Object Detection | COCO-SSD |
| Image Analysis | Google Gemini Vision |
| AI SDK | Google GenAI |
| Backend | Node.js |
| Backend Framework | Express.js 4 |
| Authentication | Firebase Authentication |
| Cloud Database | Firebase Cloud Firestore |
| Local Database | IndexedDB |
| Offline Support | Service Workers |
| Application Format | Progressive Web Application |

---

# 🗄️ Database Management and Storage

FAUNEXIS AI uses a hybrid storage architecture combining **Firebase Cloud Firestore, Firebase Authentication and IndexedDB**.

This approach separates cloud-based structured records from locally stored photographs.

## 1. Firebase Authentication

Firebase Authentication provides Google Sign-In functionality.

It manages user authentication and provides user-specific access to cloud-stored records.

Features:
- Google account authentication.
- User sign-in and sign-out.
- Authenticated user identification.
- User-specific data access.

## 2. Firebase Cloud Firestore

Cloud Firestore is used for storing structured application data.

It stores:
- User profiles.
- Animal detection records.
- Identification information.
- Saved/bookmarked records.
- Personal notes.
- Detection history metadata.

### Database Structure

```text
Firestore
    |
    └── users/
          |
          └── {userId}/
                |
                └── detections/
                      |
                      └── {detectionId}
```

Each user's records are organized under their individual user ID.

Firestore Security Rules enforce user-specific database access and validate stored information.

## 3. IndexedDB

IndexedDB provides local browser-based storage.

It stores:
- Compressed full-size photographs.
- Image thumbnails.
- Guest-mode detection history.
- Locally available image records.

The application uses a dedicated IndexedDB database named:

`faunexis_local_v1`

Full photographs are stored locally instead of being directly stored in Firestore.

## 4. Data Synchronization

FAUNEXIS AI supports guest-mode usage and authenticated data synchronization.

When a guest signs in using Google authentication, locally stored detection history can be migrated to Firestore.

Structured detection records synchronize across authenticated devices.

However, full photographs remain on the original device and are not automatically synchronized across devices.

### Database Architecture

```text
                  FAUNEXIS AI
                       |
             ---------------------
             |                   |
             v                   v
       Firebase Cloud         IndexedDB
         Firestore             Local DB
             |                   |
             v                   v
       User Profiles          Full Photos
       Detection Records      Thumbnails
       Saved Records          Guest History
       Personal Notes
             |
             v
       User-Specific
       Cloud Synchronization
```

---

# 🔐 Security and Privacy

FAUNEXIS AI incorporates multiple security-conscious design practices.

### Database Security
- Firebase Authentication.
- Owner-scoped Firestore Security Rules.
- Default-deny access for unmatched database paths.
- User-specific data isolation.
- Strict field and data validation.
- Restricted database modifications.

### API Security
- Server-side Gemini API key management.
- Environment-based secret configuration.
- Image MIME-type validation.
- Image size restrictions.
- Per-IP API rate limiting.
- Backend request validation.

### Image Privacy
- Local photograph storage through IndexedDB.
- Compressed image storage.
- No continuous cloud uploading of live camera footage.
- No base64 photographs stored in Firestore documents.
- Vision requests configured with `store: false`.

**Security Note:** The application includes static security checks and rule assertions. Independent Firebase Emulator testing and security review are recommended before broad public deployment. Firebase App Check and usage monitoring are additional recommended protections.

---

# 🏗️ Project Structure

```text
FAUNEXIS_AI/
│
├── public/
│   ├── manifest.webmanifest
│   ├── sw.js
│   ├── icon.svg
│   ├── apple-touch-icon.png
│   ├── pwa-192x192.png
│   ├── pwa-512x512.png
│   └── pwa-maskable-512x512.png
│
├── src/
│   ├── assets/
│   │   └── images/
│   │
│   ├── components/
│   │   ├── AppShell.tsx
│   │   ├── SplashScreen.tsx
│   │   ├── FaunexisLogo.tsx
│   │   ├── AnnotatedPhoto.tsx
│   │   ├── ConfirmDialog.tsx
│   │   ├── ErrorBoundary.tsx
│   │   └── PWAInstallButton.tsx
│   │
│   ├── hooks/
│   │   ├── useOnlineStatus.ts
│   │   └── usePWAInstall.ts
│   │
│   ├── lib/
│   │   ├── animalDetector.ts
│   │   ├── tracker.ts
│   │   ├── imageUtils.ts
│   │   ├── api.ts
│   │   ├── schemaLimits.ts
│   │   ├── firebase.ts
│   │   ├── localStore.ts
│   │   ├── recordsService.ts
│   │   └── formatters.ts
│   │
│   ├── screens/
│   │   ├── HomeScreen.tsx
│   │   ├── LiveCameraScreen.tsx
│   │   ├── UploadScreen.tsx
│   │   ├── ResultsScreen.tsx
│   │   ├── HistoryScreen.tsx
│   │   └── SettingsScreen.tsx
│   │
│   ├── types/
│   │   └── faunexis.ts
│   │
│   ├── App.tsx
│   ├── main.tsx
│   └── index.css
│
├── server.ts
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── metadata.json
├── .env.example
├── eslint.config.mjs
├── firebase-applet-config.json
├── firebase-blueprint.json
├── firestore.rules
├── security_spec.md
├── firestore.rules.test.ts
└── README.md
```

---

# ⚙️ Installation and Setup

## Prerequisites

Make sure the following are installed:

- Node.js
- npm
- Git

## Step 1: Clone the Repository

```bash
git clone https://github.com/naikspoorthi6-cloud/FAUNEXIS_AI.git
```

## Step 2: Navigate to the Project

```bash
cd FAUNEXIS_AI
```

## Step 3: Install Dependencies

```bash
npm install
```

## Step 4: Configure Environment Variables

Create a `.env` file in the root directory.

Add the required environment variables:

```env
GEMINI_API_KEY=your_gemini_api_key
APP_URL=http://localhost:3000
```

Obtain your Gemini API key through Google AI Studio.

Keep your actual API credentials private. Never commit your `.env` file to GitHub.

## Step 5: Start the Development Server

```bash
npm run dev
```

Open the local development URL displayed in your terminal.

## Step 6: Build for Production

```bash
npm run build
```

---

# 📱 Application Installation

FAUNEXIS AI can be installed directly through supported browsers.

### Desktop Installation

1. Open the live application in Google Chrome.
2. Select the Install App option.
3. Click Install.
4. FAUNEXIS AI will be added to the Start Menu.
5. Enable the desktop shortcut option if desired.
6. Open FAUNEXIS AI directly from your desktop or Start Menu.

### Mobile Installation

1. Open the live application using a supported mobile browser.
2. Open the browser menu.
3. Select Install App or Add to Home Screen.
4. Complete the installation.
5. Launch FAUNEXIS AI using its home-screen icon.

Installation options may vary depending on the browser and device.

---

# ⚠️ Current Limitations

- Real-time on-device detection currently supports 10 COCO-SSD animal classes.
- Detailed image recognition depends on Gemini Vision API availability.
- Identification accuracy can be affected by blurry, distant or partially visible animals.
- Species and breed identification may be uncertain.
- Full photographs remain on the original device and do not automatically synchronize across devices.
- The application is a Progressive Web App, not a compiled native Android APK.
- Offline functionality depends on previously cached application resources and AI models.
- Detailed cloud-based image analysis requires an internet connection.

---

# 🔮 Future Enhancements

Potential improvements for future versions include:

- Expanded real-time animal detection using custom-trained YOLO models.
- Recognition of a wider variety of wildlife species.
- Improved low-light animal detection.
- Enhanced recognition of partially visible animals.
- More advanced animal tracking.
- Expanded offline recognition capabilities.
- Geographic wildlife information.
- Biodiversity analysis.
- Native Android application development.

---

# 🎯 Project Objective

The primary objective of FAUNEXIS AI is to make animal identification accessible through artificial intelligence and computer vision.

By combining real-time object detection, image recognition and intelligent classification, FAUNEXIS AI provides an interactive platform for exploring animal species, understanding biological diversity and discovering information about the natural world.

The project demonstrates the practical application of AI, machine learning, computer vision, cloud computing and database management in a single application.

---

# 👩‍💻 Developer

**Project Name:** FAUNEXIS AI

**Tagline:** See Nature. Recognize Intelligence.

**GitHub:** [naikspoorthi6-cloud/FAUNEXIS_AI](https://github.com/naikspoorthi6-cloud/FAUNEXIS_AI)

**Live Application:** [faunexis-ai.ai.studio](https://faunexis-ai.ai.studio/)

---

<p align="center">
  <b>FAUNEXIS AI</b>
  <br>
  See Nature. Recognize Intelligence. 🐾
  <br><br>
  Made with AI, curiosity and a passion for technology.
</p>
