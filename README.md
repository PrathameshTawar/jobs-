# SignalForge: Human-in-the-Loop AI Job Assistant & Lifecycle Tracker

[![Tests](https://img.shields.io/badge/tests-19%20passed-success?style=flat-square)](https://github.com)
[![Runtime](https://img.shields.io/badge/node-18%2B-blue?style=flat-square)](https://nodejs.org/)
[![Database](https://img.shields.io/badge/sqlite-WAL%20mode-orange?style=flat-square)](https://sqlite.org/)
[![AI Engine](https://img.shields.io/badge/Gemini%20API-Strict%20Grounding-6366f1?style=flat-square)](https://ai.google.dev/)
[![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)

An intelligent, human-in-the-loop career search assistant that ranks opportunities against verified candidate skills, drafts fact-grounded form answers, assists in structured job application staging, and measures end-to-end response-rate analytics.

---

## Core Architecture: Human-in-the-Loop vs. Automated Spammers

Fully automated "bot spammers" that blast hundreds of job applications without human oversight fail in practice:
1. **Terms of Service & Detection**: Stealth bot evasion techniques risk permanent platform bans and signal spammy behavior rather than engineering capability.
2. **False Application Information**: Naive rule-based bots hallucinate answers, misfire on questions (e.g., answering "Describe your experience" with `"1"`), or fabricate false GPAs and CTCs, leading to immediate disqualification.
3. **Pipeline Noise**: Blind automation applies to unpaid internships, zero-stipend roles, and duplicates.

**SignalForge replaces blind automation with a transparent Human-in-the-Loop workflow:**
- **Smart Opportunity Ranking**: Scores postings based on skill overlap, filters out unpaid/volunteer listings, and deduplicates across platforms.
- **Strictly Grounded Form Assistant**: Answers application fields exclusively from verified candidate profile data. Never invents facts; flags missing information for candidate input.
- **Assisted Pre-fill & One-Click Review**: The assistant navigates to the opportunity and pre-fills known fields in a visible browser session. The human candidate reviews all inputs and submits the form.
- **Lifecycle Analytics**: Automatically records each submission in an SQLite database, tracking applications through Online Assessments (OA), technical interviews, and offers to measure actual conversion rates.

---

## System Architecture

```mermaid
flowchart TD
    subgraph Sourcing["1. Opportunity Sourcing & Quality Control"]
        A[Job Postings: LinkedIn / Naukri / Indeed / Direct] --> B[Quality & Stipend Filter]
        B -->|Reject Unpaid / ₹0 Stipend| BX[Disqualified]
        B -->|Passed| C[Deduplication Engine]
        C --> D[Multi-Factor Skill Scorer]
    end

    subgraph Grounding["2. Grounded Form Answering"]
        E[(Candidate Profile)] --> F[Answer Matcher]
        D --> F
        F -->|Verified Facts| G[Draft Application]
        F -->|Unknown Fields| H[Grounded Gemini LLM]
        H -->|Verified Context| G
        H -->|Missing Information| I[Interactive Question Inbox]
        I -->|Candidate Input| G
    end

    subgraph Review["3. Human-in-the-Loop Execution"]
        G --> J[Assisted Pre-Fill Session]
        J --> K[Candidate Reviews & Confirms]
        K --> L[Human Submits Application]
    end

    subgraph Analytics["4. SQLite Tracker & Analytics"]
        L --> M[(SQLite signalforge.db)]
        M --> N[Response-Rate Analytics]
        N --> O[Funnel: Applied ➔ OA ➔ Interview ➔ Offer]
    end
```

---

## Key Features

### 1. Opportunity Matcher & Quality Filter
- **Unpaid Filter**: Automatically detects and rejects volunteer roles, certificate-only positions, and ₹0 stipends (`isUnpaid`).
- **Entity Deduplication**: Prunes cross-posted duplicates across platforms using normalized company and role hash keys.
- **Multi-Factor Scoring (0-100%)**:
  - Technical skill overlap (matching vs. gap skills)
  - Seniority and role relevance
  - Location and work mode compatibility (Remote / Hybrid / Onsite)

### 2. Strictly Grounded Form Filler
- **Zero Hallucination**: Sourced strictly from verified profile facts (`.env` / candidate profile).
- **Semantic Differentiation**:
  - Differentiates numeric duration ("How many years...") from qualitative prompts ("Describe your experience with React...").
  - Strictly distinguishes **programming languages** (JavaScript, Python, SQL) from **spoken languages** (English, Hindi).
  - Honors candidate relocation and remote work preferences.
- **Grounded Gemini LLM**: Uses Gemini via modern `x-goog-api-key` header authentication and configurable model IDs (`GEMINI_MODEL`, default `gemini-2.5-flash`), strictly constrained to candidate profile facts.
- **Question Inbox Bridge**: Real-time terminal and dashboard modal bridge for questions requiring candidate input.

### 3. Application Lifecycle Tracker & Response-Rate Analytics
- **SQLite Database**: ACID-compliant persistence with WAL mode.
- **Lifecycle Stages**: Tracks progress through `applied`, `oa_received`, `interview`, `offer`, and `rejected`.
- **Key Metrics**:
  - **Response Rate**: Percentage of applications that progress to OA or interview stage.
  - **Interview Conversion Rate**: Percentage of applications reaching technical interview rounds.
  - **Platform Conversion Breakdown**: Comparative response rates across platforms.

### 4. Real-Time Developer Dashboard
- Local web interface (`http://localhost:3000`) with Server-Sent Events (SSE) telemetry.
- Opportunity Matcher calculator: paste any job listing for an instant match score breakdown.
- Visual Application Funnel showing progression across all hiring stages.
- Server-side secrets protection: write-only credentials management ensuring raw API keys and passwords are never exposed over the wire.

---

## Quick Start

### Prerequisites
- [Node.js](https://nodejs.org/) 18+ (tested on Node v24 LTS)
- Google Chrome installed

### 1. Installation
```powershell
# Clone the repository
git clone https://github.com/yourhandle/signalforge-job-assistant.git
cd signalforge-job-assistant

# Install dependencies
npm install
```

### 2. Configure Candidate Profile
```powershell
copy .env.example .env
```
Fill in your verified candidate details in `.env`:
```env
NAME="Ankit Baghel"
EMAIL="you@example.com"
SKILLS="JavaScript, TypeScript, Python, React, Node.js, SQL, Docker"
PROGRAMMING_LANGUAGES="JavaScript, TypeScript, Python, SQL"
SPOKEN_LANGUAGES="English, Hindi, Marathi"
EDUCATION="B.Tech in Computer Science (2021-2025)"
CGPA="8.2"
YEARS_EXPERIENCE="1"
CURRENT_CTC="350000"
EXPECTED_CTC="700000"
```

### 3. Run Test Suite
Verify that all 19 unit and integration tests pass:
```powershell
npm test
```

### 4. Launch Dashboard
```powershell
npm run dashboard
```
Open **`http://localhost:3000`** in your browser to explore the dashboard, test the opportunity matcher, and track your applications.

---

## Automated Test Suite

The repository includes a comprehensive test suite using Node.js built-in test runner (`node --test`), requiring zero external testing frameworks:

```powershell
npm test
```

### Test Coverage Highlights:
- **`tests/answer-matcher.test.js`**: Verifies all regex misfires are resolved:
  - Qualitative descriptions (e.g. "Describe your experience with React") return `null` for drafting instead of `"1"`.
  - Programming languages vs. spoken languages never cross-match.
  - Academic records (CGPA, 10th %, 12th %) and CTC strictly match candidate configuration with zero hardcoded defaults.
  - Unknown questions return `null` to preserve candidate integrity.
- **`tests/matcher.test.js`**: Verifies unpaid filter rejection, deduplication across companies, skill extraction, and sorting.
- **`tests/server.test.js`**: Verifies REST endpoints, analytics calculations, job ranking API, and write-only secrets protection.

---

## Repository Structure

```
├── bots/                         # Automation & assisted workflow modules
│   ├── form-filler.js            # Grounded form filler & question responder
│   ├── pace.js                   # Respectful rate limiting & unpaid quality filter
│   ├── config.js                 # Candidate profile & environment loader
│   ├── mailer.js                 # Email notifications via Gmail App Password
│   ├── naukri-profile-refresh.js # Profile headline refresher
│   ├── linkedin-auto-apply.js    # LinkedIn assisted apply workflow
│   ├── naukri-auto-apply.js      # Naukri assisted apply workflow
│   ├── indeed-auto-apply.js      # Indeed assisted apply workflow
│   └── wellfound-auto-apply.js   # Wellfound assisted apply workflow
├── data/                         # SQLite database and seed datasets
│   └── seed-applications.json    # Sanitized demo lifecycle records
├── public/                       # Developer console dashboard
│   ├── index.html                # Modern accessible interface
│   ├── app.js                    # SSE streaming, analytics & matcher logic
│   └── style.css                 # Custom responsive design system
├── server/                       # Backend architecture
│   ├── db.js                     # SQLite database interface & response-rate analytics
│   ├── matcher.js                # Opportunity scoring, deduplication & unpaid filter
│   └── normalize.js              # Data sanitization & deduplication keys
├── tests/                        # Automated unit & integration tests
│   ├── answer-matcher.test.js    # Form filler grounding & misfire tests
│   ├── matcher.test.js           # Job ranking & unpaid filter tests
│   └── server.test.js            # Server API & security integration tests
├── .env.example                  # Comprehensive candidate profile template
├── package.json                  # Dependencies, test runner & scripts
└── server.js                     # Local HTTP & SSE server (127.0.0.1)
```

---

## Security & Privacy

- **Write-Only Secrets**: The dashboard never exposes passwords or secret API keys over HTTP endpoints (`GET /api/env` returns sanitized flags).
- **Localhost Binding**: The server binds strictly to `127.0.0.1` with DNS rebinding and cross-site request forgery protections.
- **No Personal Data in VCS**: Personal application records and browser session cookies are strictly excluded via `.gitignore`. The repository includes synthetic demo data for portfolio evaluation.

---

## License

This project is licensed under the [MIT License](LICENSE).
