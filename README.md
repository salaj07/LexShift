# LexShift

Converts Indian legal documents from the Indian Penal Code (IPC) to the Bharatiya Nyaya Sanhita (BNS).

![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat-square&logo=node.js&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![MongoDB](https://img.shields.io/badge/MongoDB-47A248?style=flat-square&logo=mongodb&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-BullMQ-DC382D?style=flat-square&logo=redis&logoColor=white)
![Google Gemini](https://img.shields.io/badge/Google-Gemini-4285F4?style=flat-square&logo=google&logoColor=white)

The BNS replaced the IPC on 1 July 2024, but older FIRs, charge sheets and judgments still cite IPC sections. Upload one of these as a PDF and LexShift returns a new PDF with the section references converted, laid out like a CCTNS FIR form.

> [!IMPORTANT]
> The conversion is done by an AI model and is not checked against an official IPC to BNS table. Have a legal professional review the output before relying on it.

## Features

- **IPC to BNS conversion** with Google Gemini.
- **Scanned PDFs**: when a file has almost no selectable text, Gemini reads the text from the pages.
- **Long documents**: text over 15,000 characters is split into chunks with LangChain and converted in order.
- **FIR layout**: the result is formatted as HTML and rendered to an A4 PDF with Puppeteer.
- **Background processing**: uploads return straight away while a BullMQ worker does the conversion.
- **Live progress**: each stage is sent to the browser over Socket.IO.
- **Sign-in** with email and password or Google, with a one-time code emailed for new accounts and each Google sign-in.

## How it works

```mermaid
flowchart LR
    B["Browser (React)"] -->|upload PDF| A["API server (Express)"]
    A -->|original PDF| S[("AWS S3")]
    A -->|document record| M[("MongoDB")]
    A -->|job| R[("Redis")]
    R -->|job| W["Worker (BullMQ)"]
    W <-->|text and HTML| G["Gemini"]
    W <-->|PDFs| S
    W -->|status| M
    W -->|progress| R
    R -->|progress| A
    A -->|Socket.IO| B
```

The API server and the worker are separate processes. The worker reports each stage through Redis Pub/Sub, and the API server passes it on to the browser.

| Status | What happens |
|---|---|
| `Uploaded` | The PDF is stored in S3 and a job is queued |
| `Extracting` | The worker downloads the PDF and reads its text with pdf-parse, or with Gemini if it is a scan |
| `Scrubbing` | A progress marker only; name masking happens during `Converting` |
| `Converting` | Gemini masks names, converts the sections and builds the FIR layout, then the worker restores the names |
| `Generating` | Puppeteer renders the HTML to a PDF |
| `Uploading` | The new PDF is stored in S3 |
| `Completed` or `Failed` | The result is ready to download, or the job stopped with an error |

## Names and privacy

LexShift does **not** remove names before sending a document to the AI. The full text goes to the Gemini API, and scanned PDFs are sent as whole files.

Masking happens inside the same Gemini request that converts the document:

1. The worker sends the extracted text to Gemini.
2. Gemini replaces each person's name with a placeholder such as `[PERSON_1]`, and returns the converted text with a list of which name each placeholder stands for.
3. The worker puts the real names back before creating the PDF.

This helps names come through the conversion unchanged. It does not hide them from the AI provider. It covers person names only, not addresses, phone numbers or other personal details.

The original and converted PDFs stay in your S3 bucket until you delete them. Only upload documents you are allowed to share with Google and AWS.

## Tech stack

| Part | Tools |
|---|---|
| Frontend | React 19, Vite, React Router 7, Tailwind CSS 4, Zustand, Axios, GSAP, Lenis |
| API | Node.js, Express 5, Socket.IO, Passport (Google OAuth), JWT, Helmet, express-rate-limit |
| Processing | BullMQ, Redis, LangChain, Google Gemini, pdf-parse, Puppeteer |
| Storage | MongoDB with Mongoose, AWS S3 |
| Email and logs | Nodemailer, Winston |

## Run it locally

You need:

- Node.js 20.19 or later in the 20.x line, or 22.12 or later
- Redis and MongoDB, local or hosted
- An AWS S3 bucket and an access key for it
- A Gemini API key
- A Google OAuth client with the redirect URI `http://localhost:3000/auth/google/callback`
- A Gmail account with an [app password](https://myaccount.google.com/apppasswords)

### 1. Clone the repo

```bash
git clone https://github.com/salaj07/LexShift.git
cd LexShift
```

### 2. Create `backend/.env`

```env
PORT=3000
NODE_ENV=development
CLIENT_URL=http://localhost:5173

MONGO_URI=mongodb://localhost:27017/lexshift
JWT_SECRET=a_long_random_string

REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASSWORD=

AWS_REGION=ap-south-1
AWS_ACCESS_KEY_ID=your_key_id
AWS_SECRET_ACCESS_KEY=your_secret
AWS_S3_BUCKET_NAME=your_bucket

GOOGLE_CLIENT_ID=your_client_id
GOOGLE_CLIENT_SECRET=your_client_secret

GEMINI_API_KEY=your_gemini_key

EMAIL_USER=you@gmail.com
EMAIL_PASS=your_app_password
```

Keep `PORT` at 3000. The frontend calls `http://localhost:3000` directly.

`CLIENT_URL` must match the address you open the frontend at exactly, with no slash at the end. Live progress is refused for any other address.

### 3. Start the three processes

Run each one in its own terminal, from the repo root:

```bash
# API server
cd backend && npm install && npm run dev
```

```bash
# Worker, after the backend install has finished
cd backend && node worker.js
```

```bash
# Frontend
cd frontend && npm install && npm run dev
```

Then open http://localhost:5173.

## API

### Auth: `/auth`

| Method | Path | Body | Purpose |
|---|---|---|---|
| `POST` | `/register` | `username`, `email`, `password` | Create an account and email a code |
| `POST` | `/verify-otp` | `email`, `otp` | Verify the code and sign in |
| `POST` | `/login` | `email`, `password` | Sign in to a verified account |
| `GET` | `/google` | | Start Google sign-in |
| `GET` | `/google/callback` | | Google redirect; emails a code |
| `POST` | `/forgot-password` | `email` | Email a reset code |
| `POST` | `/reset-password` | `email`, `otp`, `newPassword` | Set a new password (see Known limitations) |
| `GET` | `/me` | | Get the signed-in user |
| `POST` | `/logout` | | Clear the session cookie |

### Documents: `/docs` (sign-in required)

| Method | Path | Body | Purpose |
|---|---|---|---|
| `POST` | `/upload` | form field `document` | Upload a PDF up to 50 MB; returns `docId` |
| `GET` | `/status/:docId` | | Get the current status |
| `GET` | `/result/:docId` | | Download the converted PDF |

### Socket.IO events

The server reads the login cookie when the socket connects and sends each user only their own updates.

| Direction | Event | Payload |
|---|---|---|
| Server to browser | `progressUpdate` | `{ docId, status }` |

## Security

- Sessions use a JWT that lasts 7 days, stored in an `httpOnly` cookie.
- Users can only check, download and get live progress for their own documents.
- Passwords and one-time codes are hashed with bcrypt. Codes expire after 5 minutes.
- Only PDF uploads are accepted, and files stream to S3 without being written to the server's disk.
- Helmet sets security headers. Its content security policy is on only when `NODE_ENV=production`.

| Rate limit, per IP | Requests | Window |
|---|---|---|
| All routes | 100 | 15 minutes |
| Register and login | 10 | 15 minutes |
| One-time codes and password reset | 5 | 15 minutes |
| Uploads | 10 | 1 hour |

## Project structure

```
LexShift/
├── backend/
│   ├── server.js            API server entry point
│   ├── worker.js            Worker entry point
│   └── src/
│       ├── controller/      Auth and document handlers
│       ├── db/              MongoDB connection
│       ├── middlewares/     Auth check and rate limits
│       ├── models/          User and document schemas
│       ├── routes/          /auth and /docs
│       ├── services/        Worker, Gemini, PDF, email, Google sign-in, S3
│       ├── sockets/         Socket.IO server and Redis subscriber
│       └── utils/           Winston logger
└── frontend/
    └── src/
        ├── features/        auth, converter and home pages
        ├── components/      Navbar and footer
        ├── layouts/         Page layout
        ├── lib/             Smooth scrolling
        ├── routes/          Route definitions
        └── styles/          Global CSS
```

## Known limitations

- **Password reset does not work yet.** The reset code is emailed but never saved, because the user schema has no `resetOtp` fields.
- **It runs on localhost only.** The API address, the allowed CORS origin and the Google sign-in redirect are fixed in the code.
- **Long documents can repeat some text.** Chunks overlap by up to 400 characters, and the overlap is not removed when the parts are joined.
- **Poor scans** may not be read accurately.
- **Automated tests cover document access only.** Run them with `npm test` in `backend/`. They need no database, Redis or AWS.
