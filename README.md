> **Note:** this is the original hackathon version of GeoSick, from March 2026. The current version is at https://github.com/nikshith-nooka/GeoSick--AI.

<div align="center">

<img src="public/favicon.svg" alt="GeoSick AI logo" width="96" />

# GeoSick AI

### Environmental health guidance that runs in your browser

A hackathon project. It combines symptom guidance, a mood check, an experimental photo scan and a 3D globe.

![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-6-646CFF?logo=vite&logoColor=white)
![ONNX Runtime Web](https://img.shields.io/badge/ONNX_Runtime-Web-005CED?logo=onnx&logoColor=white)
![PyTorch](https://img.shields.io/badge/PyTorch-Training-EE4C2C?logo=pytorch&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-Optional-3ECF8E?logo=supabase&logoColor=white)
![PWA](https://img.shields.io/badge/PWA-Offline_after_first_visit-5A0FC8?logo=pwa&logoColor=white)

[**Demo Video**](https://drive.google.com/file/d/148WkEs5q4xNxiGtGiPqv5eBKiaxINeaY/view?usp=sharing) · [**Pitch Video**](https://drive.google.com/file/d/1diBm7q2Tng0WmBi7MyqA4i59zLHtFKEr/view?usp=sharing) · [**Slide Deck**](https://docs.google.com/presentation/d/1awHopDbwPQem9vXrC6NDtS9IPT9znbVL/edit?usp=sharing&ouid=110699750221044459184&rtpof=true&sd=true)

</div>

---

> **The photo scan is experimental and usually wrong.** The two image models scored 7.0% and 17.3% in their recorded tests. Do not use them to judge your health or to decide that a place is safe. See [AI Models](#ai-models).

> This version has no live site. The app at `geosick.nikshith.cv` comes from a different repository.

## Table of Contents

- [Overview](#overview)
- [Features](#features)
- [System Architecture](#system-architecture)
- [AI Models](#ai-models)
- [Tech Stack](#tech-stack)
- [Getting Started](#getting-started)
- [Configuration](#configuration)
- [Database](#database)
- [Testing](#testing)
- [Local Python Server](#local-python-server)
- [Training Pipeline](#training-pipeline)
- [Project Structure](#project-structure)
- [Deployment](#deployment)
- [Privacy & Security](#privacy--security)
- [Limitations](#limitations)
- [Roadmap](#roadmap)
- [Medical Disclaimer](#medical-disclaimer)

---

## Overview

**GeoSick AI** connects a person's surroundings to their health. Standing water, open drains, smoke and waste can all make people ill, and it is not always easy to find clear advice about them.

Users can describe symptoms, do a short mood check, try a photo scan, keep their own medicine notes and explore a 3D globe. The app needs no paid AI service and no API key. Photos, symptom text and mood answers are processed in the browser.

Most of the advice comes from fixed rules written by the developer. No clinician has reviewed it.

---

## Features

### AI and health tools

- **Symptom Checker:** matches words in the text to fixed guidance. Emergency wording, such as crushing chest pain, shows an urgent alert with the numbers 108 and 112.
- **Mood Check:** uses a small language model plus keyword rules. Self-harm wording shows the Tele-MANAS (14416) and Vandrevala Foundation helplines.
- **Photo Scan:** runs two image models on one photo. Below the confidence setting (60% by default) the result is "Inconclusive". Photos that are too dark, too bright or too flat are rejected. Blur is not checked.
- **Prescription Notes:** the user types in medicines from a prescription and confirms them. The app cannot read the photo.
- **Chat helper:** opens tools and answers a few fixed topics. It is not a language model. Emergency and self-harm messages get helpline numbers.

### Places

- **3D Globe:** shows general health guidance for a point or a major city.
- **Nearby facilities:** lists hospitals, clinics and pharmacies within 6 km from OpenStreetMap.
- **Health forecast and advisories:** general seasonal guidance built into the app. These are not live data.

### Personal and local records

- **Accounts:** stored in the browser, or in Supabase when it is configured. Users must be 18 or older.
- **Activity History:** past checks, kept per user in the browser.
- **Water Log:** tracks water intake, with browser reminders while the app is open.
- **Local Issue Log:** saves an issue from a photo scan. Nothing is sent to a city or authority.
- **Print export:** opens a print view of a scan or issue, which can be saved as a PDF.
- **Image Models page:** shows recorded accuracy and can save both models for offline use.
- **Admin page:** lists accounts. It needs a Supabase account with `is_admin` set.
- **Languages:** English, Hindi and Telugu for the main labels. Many longer texts are English only.

---

## System Architecture

![Architecture diagram. The React interface, guidance engine, model runtime, IndexedDB, account layer and localStorage run in the browser. Map services, a static file host and Hugging Face are outside it. Supabase and the Python server are optional.](docs/architecture.svg)

Dashed lines to Supabase and the Python server need an environment variable. The app works without them.

### Photo scan

![Sequence diagram of a photo scan. The page sends the photo to the model runtime, which loads each model from IndexedDB or downloads it once. The guesses go back to the page, the guidance engine adds fixed advice, and the report is saved in localStorage.](docs/photo-scan.svg)

1. The photo is redrawn in the browser, which removes EXIF and GPS data.
2. Each model is read from IndexedDB. If it is missing, it is downloaded once and saved.
3. The models run in WebAssembly on one thread. Each returns its top three guesses.
4. If no guess reaches the confidence setting, the scan is inconclusive.
5. The guidance engine adds fixed advice and checks brightness and contrast.
6. The report is saved to the browser's history.

---

## AI Models

| Model | Size | Runtime | Task | Recorded accuracy |
| :--- | :---: | :--- | :--- | :--- |
| **GeoSick-EnvNet** | 17.4 MB | ONNX Runtime Web | 65 environmental classes | 7.0% top-1, best validation score after 5 epochs |
| **GeoSick-ClinicalNet** | 19.1 MB | ONNX Runtime Web | 200 skin condition classes | 17.3% top-1 and 30.5% top-5 on 14,354 images. Best validation score: 14.2% |
| **DistilBERT SST-2** | Downloaded on first use | Transformers.js | Positive or negative mood text | Not measured here |

The figures come from `training_pipeline/processed/metrics/` and `training_pipeline/processed/evaluation_reports/`. The 14,354 evaluation images are nearly the whole dataset of 14,402. So the 17.3% figure probably includes training images.

In a check with 24 ordinary photos, the app gave no identification at the default setting: 23 were inconclusive and 1 was rejected as too dark. At a 30% setting, two melanoma photos were both matched to a different condition.

**Other models in this repository**

- `training_pipeline/checkpoints/geosick_environmental_model.pth` is an older 10-class model. Its recorded validation score is 99.73% on its own small dataset. Only the local Python server uses it. In one test it labelled a skin photo as a clean area with a score of 0.85, so the high score does not carry over to other photos.
- An older 5-class model has a recorded score of 96.06%. The app does not use it.
- **BioMistral-7B is not trained.** `train_lora.py` and `train_biomistral_7b.py` simulate a training run and write fixed numbers. The accuracy values in `checkpoints/training_metrics.json` and `checkpoints/biomistral_7b_lora/` are not real results. There are no adapter weights.

Dataset notes and the original training plan are in [GEOSICK_AI_TRAINING_PRD.md](GEOSICK_AI_TRAINING_PRD.md). It is a plan, not a record of results.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, TypeScript 5.8, Vite 6, Tailwind CSS (from its CDN) |
| **In-browser models** | `onnxruntime-web` (WebAssembly), `@xenova/transformers` |
| **3D globe** | `react-globe.gl`, `three` |
| **Storage** | IndexedDB, localStorage, Supabase (optional) |
| **Offline** | Service worker, web app manifest |
| **Training** | Python 3, PyTorch, torchvision, NumPy, Pillow, ONNX |
| **Map data** | BigDataCloud place names, OpenStreetMap Overpass, built-in city list |

---

## Getting Started

You need Node.js 22.12 or later and npm. The checks here were run on Node.js 26. Python 3.10 or later is needed only for the training scripts and the local server.

```bash
git clone https://github.com/nikshith-nooka/GeoSick-AI.git
cd GeoSick-AI
npm ci
npm run dev
```

The app starts at **http://localhost:3001**. Create an account on the sign-up page. There is no default account.

| Command | What it does |
| :--- | :--- |
| `npm run dev` | Starts the development server |
| `npm run build` | Builds the app into `dist/` |
| `npm run preview` | Serves the built app |
| `npm run typecheck` | Checks TypeScript types |
| `npm test` | Runs the tests |

Sign-up and offline use need a secure page: HTTPS, or `localhost`.

---

## Configuration

The app runs with no configuration. To turn on the optional parts, create a `.env` file in the project root:

```env
# Optional: accounts in Supabase. Run supabase/schema.sql first.
VITE_SUPABASE_URL=https://your-project-id.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key

# Optional: local Python server
VITE_INFERENCE_API_URL=http://localhost:5055
```

`.env` is ignored by git. Every `VITE_` value is visible in the built app, so never put a secret such as a Supabase service role key here.

---

## Database

No database is needed. Without Supabase, accounts and history stay in the browser.

To use Supabase for accounts:

1. Create a Supabase project.
2. Run [`supabase/schema.sql`](supabase/schema.sql) once in the SQL editor.
3. Set the two `VITE_SUPABASE_` values.
4. To make an admin, run the `update` statement at the end of that file.

The schema has one table, `profiles`. Row level security lets users read and edit only their own row. Admins can read all rows. Users cannot make themselves admin. History, issues and water logs are never uploaded.

These rules were tested in a local PostgreSQL 16 database. They have not been tested against a hosted Supabase project.

---

## Testing

```bash
npm run typecheck
npm test
```

The seven tests cover emergency and self-harm wording, account creation, password storage, account deletion and place lookup. There is no linter, CI or end-to-end test in the repository.

---

## Local Python Server

This is optional. The Image Models page uses it to show training status and start a retrain. It listens on `127.0.0.1` only and has no login.

```bash
pip install torch torchvision numpy pillow onnx
python3 training_pipeline/inference_server.py
```

It uses port 5055. Set `PORT` to change it. The server was tested with these packages already installed, so the `pip install` line is not verified.

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/health` | Server status |
| `GET` | `/api/v1/models/status` | Training status |
| `POST` | `/api/v1/vision/analyze` | Classifies a base64 photo sent as `image`, using the older 10-class model |
| `POST` | `/api/v1/flywheel/feedback` | Saves a correction to a local file |
| `POST` | `/api/v1/flywheel/retrain` | Retrains the 10-class model. Needs training images that are not in this repository. Not verified |

---

## Training Pipeline

The scripts in [`training_pipeline/`](training_pipeline/) prepare data, train, evaluate and export the image models. The training images are not in this repository. These commands were **not verified**:

```bash
python3 training_pipeline/ingest_environmental_datasets.py
python3 training_pipeline/train_env_real.py
python3 training_pipeline/train_clinical_real.py
python3 training_pipeline/evaluate_models.py
python3 training_pipeline/export_onnx_efficientnet.py
```

| Script | Purpose |
| :--- | :--- |
| `ingest_*.py`, `fetch_real_open_datasets.py`, `download_real_datasets.py` | Collect and arrange datasets |
| `data_augmentation.py`, `dataset_loader.py` | Augmentation and data loading |
| `train_env_real.py`, `train_clinical_real.py` | Train the 65-class and 200-class models |
| `train_environmental_model.py`, `real_image_trainer.py`, `run_deep_training.py` | Train the older small models |
| `evaluate_models.py` | Writes evaluation reports |
| `export_onnx.py`, `export_onnx_efficientnet.py` | Export to ONNX |
| `train_lora.py`, `train_biomistral_7b.py` | Simulations only. They do not train a model |
| `continuous_flywheel.py` | Saves corrections and training status for the local server |

---

## Project Structure

```
GeoSick-AI/
├── App.tsx                    # App shell and page routing
├── index.html / index.tsx     # Entry point
├── types.ts                   # Shared TypeScript types
├── components/                # Pages, reports and shared components
├── data/translations.ts       # English, Hindi and Telugu labels
├── services/
│   ├── offlineAiEngine.ts     # Fixed guidance for symptoms, mood, scans and chat
│   ├── redFlags.ts            # Emergency and self-harm wording
│   ├── tensorModelService.ts  # ONNX Runtime and Transformers.js
│   ├── offlineModelStorage.ts # IndexedDB model cache
│   ├── hybridDb.ts            # Accounts: Supabase or local
│   ├── localSqlDb.ts          # Local accounts and issues in localStorage
│   ├── securityService.ts     # Input cleaning, password rules, login limits
│   ├── geoResolverService.ts  # Place names and built-in city list
│   ├── aiService.ts           # Entry point for pages, facility search
│   └── pdfExportService.ts    # Print export
├── public/                    # ONNX models, service worker, manifest
├── supabase/schema.sql        # Optional account tables and access rules
├── tests/safety.test.ts       # Tests
├── docs/                      # Diagrams
└── training_pipeline/         # Training, evaluation, export, local server
```

---

## Deployment

Run `npm run build` and serve `dist/` from any static host over HTTPS. No server code is needed. The repository has no Docker setup and no deployment configuration. Security headers in `vite.config.ts` apply to the development server only, so set them on your host too.

---

## Privacy & Security

**Stays in the browser:** photos, symptom text, mood answers, history, issues and water logs. Anyone who can open the same browser profile can read them. They are not encrypted.

**Leaves the browser:**

- Coordinates go to BigDataCloud for a place name, and to OpenStreetMap Overpass when you search for facilities.
- Account and profile details go to Supabase, only when it is configured.
- Page files, fonts, styles, globe images and the mood model come from other sites, which see your IP address.
- Links to Google Maps, Google Forms and GitHub open those sites.

**Passwords** are stored as salted PBKDF2 hashes when accounts are local. Five wrong attempts lock the login for a short time. A local account only separates users on one browser. It does not protect data from someone with access to the device.

**Dependencies:** `npm audit` reports 5 high severity issues, all through `@xenova/transformers`. The available fix is a breaking change.

---

## Limitations

- The image models are not accurate enough for real use.
- The symptom checker looks for keywords. It can miss serious problems.
- Emergency numbers and helplines are for India.
- Offline use works only after one online visit. The photo scan also needs one online scan, or the save button on the Image Models page. Without its model, the mood check uses keyword rules only.
- Map search and place names need a connection and depend on free public services, which can be busy.
- Searching for a place by name covers only the built-in list of major cities.

---

## Roadmap

- [ ] Retrain the image models and test them on separate, field-collected photos
- [ ] Have a clinician review the guidance text
- [ ] Replace the simulated language model scripts with real training, or remove them
- [ ] Move to a maintained version of Transformers.js
- [ ] Build Tailwind CSS into the app instead of loading it from a CDN

---

## Medical Disclaimer

> **GeoSick AI is an informational tool and is NOT a substitute for professional medical advice, diagnosis or treatment.** Its outputs may be wrong. Always consult a qualified healthcare provider about a medical condition. **In an emergency, contact your local emergency services immediately.** In India, call 108 or 112.

---

<div align="center">

Built by **Nikshith Nooka** · [GitHub](https://github.com/nikshith-nooka)

</div>
