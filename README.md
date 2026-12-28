# HaqDaar — Know your schemes. See the proof.

Deterministic welfare eligibility assistant built with Node.js, TypeScript, Express, Gemini (`@google/genai`), and Google Cloud Firestore.

## Core Principles

- **Deterministic Eligibility**: Fixed TypeScript code ([`src/solver.ts`](src/solver.ts)) evaluates `Eligible`, `Not eligible`, and `Need more info` with exact PDF quote and page number proof. Gemini never decides eligibility.
- **Human Approval Gate**: Extracted or live-fetched scheme rules enter as `Draft` and require Admin approval before citizens can be evaluated against them.
- **Privacy First**: Optional last-4-digit demo ID references only. Full Aadhaar/PAN/ABHA numbers are rejected. Profile form inputs are discarded after an application is submitted.
- **Multilingual**: Full UI and Voice Input support in **English**, **Telugu (`తెలుగు`)**, and **Hindi (`हिन्दी`)**.

## Key Features

- **User Dashboard**: Guest mode (discards entered profile form after apply) or optional User Sign In / Create Account to revisit **My Applications** and **In-App Notifications**.
- **Document OCR Verification**: Upload sample PDFs/images per required document during Apply/Reapply; server-side Gemini OCR verifies document match before submission.
- **Admin Console**: PDF rule extraction, real-time Indian scheme discovery (`myscheme.gov.in` / `.gov.in` search grounding), applicant counts per scheme, inline document viewer, deterministic **Re-check eligibility**, Approve/Decline pre-check decisions, and Gmail API notifications with retry.
- **Voice Input**: Browser audio recording or spoken text extraction in English, Telugu, or Hindi to pre-fill forms for user confirmation.

## Local Development

```bash
npm install
npm run typecheck
npm run build
npm test
npm start
```

Configure server environment variables in `.env` (never committed):

- `GEMINI_API_KEY` (required for PDF extraction, OCR check, live scheme fetch, and voice extraction)
- `ADMIN_USERNAME` / `ADMIN_PASSWORD` / `SESSION_SECRET`
- Optional Gmail OAuth: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`

> Guidance only. Confirm with the official department.
