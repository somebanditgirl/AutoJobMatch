# PROJECT_PLAN.md — AutoJobMatch: JobMatchAI Prototype → Autonomous Job-Search Engine

> Companion to [`AGENTS.md`](./AGENTS.md). This file covers **what** gets built and **in what order**. AGENTS.md covers **how**.
> AutoJobMatch is a fork of upstream JobMatchAI. Baseline: upstream `wadekarg/JobMatchAI` **v1.0.7**, commit `1c8d8c4`.
> Task IDs (e.g. `P2.3`) are referenced in PR descriptions.

---

## 1. Desired end state

A local-first Chrome extension plus a full-tab **web app** (an extension page, so no server and no data leaving the device except to the user's chosen LLM and email providers) that:

1. **Onboards and keeps learning.** A guided interview builds the Master Profile (skills, experience claims, metrics) and Preferences:
   - target titles and seniority
   - salary floor and target, and benefits
   - locations and remote policy
   - work authorization
   - preferred and excluded companies and industries

   It keeps asking targeted follow-up questions as it learns from the job market and from the user's decisions.
2. **Discovers and scores jobs in the background** from official ATS posting APIs and user-configured feeds, with explainable scores.
3. **Tailors factual artifacts.** It writes resumes, cover letters and screening answers that trace back to confirmed profile claims.
4. **Applies in three modes:**
   - **Assist:** fills only when the user clicks.
   - **Supervised:** pre-fills in the background; the user submits.
   - **Autonomous:** submits without user input, within guardrails.
5. **Never stalls on humans-only steps.** CAPTCHA, login, MFA, account creation and similar steps become **"Needs you" blockers**: the job is saved at its exact step, the user is notified, and the tool moves on to other jobs.
6. **Reports everything:**
   - an in-app inbox
   - a toolbar badge with the count of unread messages about submitted applications (its color shows when blockers are waiting)
   - Chrome notifications for blockers
   - a daily email digest
7. **Keeps records and analytics:** every application's submitted values, artifact versions, gate decisions, costs and outcomes, plus funnel and response-rate analytics.

## 2. Current state (audit of v1.0.7)

### 2.1 What exists and is worth keeping

| Area | Current implementation | Keep / adapt |
|---|---|---|
| Job analysis | `ANALYZE_JOB` gives a score, matching/missing skills, ATS keywords and recommendations, cached per URL (`lib/urlKey`) | Keep the UX. Move the scoring into the explainable rubric (P3) |
| Multi-provider AI | `aiService.js` (1.7k lines): 10 providers, model listing, per-provider key memory, `sanitizeForTag` prompt wrapping, `parseJSONResponse` | Keep the provider breadth. Wrap it in a router with schemas and tiers (P1.4) |
| Autofill | `content.js` + `directFill.js` + `deterministicMatcher.js`. Has a native-setter value dispatch, a deterministic matcher, a sensitive-field filter (`lib/fieldFilter`), and a review-before-fill panel | Keep the deterministic matcher and review UX. Split into per-ATS adapters (P4) |
| Visa/H1B | Sponsorship phrase detection (`lib/visaPhrases`) and an H1B/PERM lookup through the upstream author's Cloudflare Worker | Keep phrase detection. **Decide** on the third-party lookup (D5) |
| Documents | DOCX bullet replacement (`lib/docxBullets`), cover letter DOCX/PDF, PDF.js and mammoth parsing | Keep. Add ATS re-extraction checks (P5) |
| Tracking | `appliedJobs`, `savedJobs` and notes in `chrome.storage.local`; a Profile page with Applied/Saved tabs | Migrate into the Applications model (P1.3) |
| Profile | 3 fixed resume slots (each parsed separately, switched by hand), Q&A bank (≤200), `profile.html`/`profile.js` (2.1k lines) | Unlimited resumes merged into one claim set with role tracks (P2.2). Migrate to claims and Preferences. Replace the page with the web app (P2) |
| Tests | Vitest + happy-dom, 14 unit files covering lib helpers; manual `docs/smoke-test.md` | Keep and extend. Add CI (P0.2) |

### 2.2 Gaps and risks found

| # | Finding | Severity | Fixed in |
|---|---|---|---|
| G1 | The content script is injected on **`<all_urls>` in all frames** (`content.js` is 5.1k lines). Web-accessible resources are also exposed to `<all_urls>` | High: attack surface, performance, and store-review risk | P0.4 |
| G2 | `onMessage` has **no sender check** and the handler map is open to every context. Content scripts on any site can call `GET_SETTINGS` (returns API keys), `SAVE_SETTINGS` and `SAVE_PROFILE` | High | P0.3 |
| G3 | API keys and the full profile live in `chrome.storage.local`, which content scripts can read | High | P0.3, P1.3 |
| G4 | ~74 `innerHTML` uses (`content.js` 44, `profile.js` 30), some rendering AI/job-derived text | High: XSS in extension contexts | P0.5 |
| G5 | No build step, no TypeScript, monolithic files; `package.json` version (1.0.5) is out of sync with the manifest (1.0.7) | Medium: blocks everything else | P0.1 |
| G6 | Release `.zip` files are committed to the repo (~2.2 MB) | Low | P0.1 |
| G7 | No background capability at all: no `alarms`, no `notifications`, no persisted job pipeline, no discovery | Feature gap | P3, P6 |
| G8 | LLM output is parsed with a lenient JSON parser and no schema validation; no repair path | Medium | P1.4 |
| G9 | Autofill sends form fields to the AI broadly; there's no confidence score per field and no factuality verification | Medium: blocks autonomy | P4, P5 |
| G10 | No ATS-specific adapters, no multi-step wizard tracking, no blocker detection beyond reCAPTCHA placement handling | Feature gap | P4 |
| G11 | No Ollama/local-model support (no localhost host permission) | Low | P1.4 |
| G12 | The H1B lookup sends company names to a third-party worker owned by the upstream author | Privacy/dependency decision | D5 |
| G13 | No CI; the smoke test is manual and depends on LinkedIn | Medium | P0.2 |

## 3. Target architecture

### 3.1 Components

```
┌──────────────────────── Chrome ──────────────────────────────────────────┐
│  Web app (app.html, full tab)     Side panel        Toolbar badge        │
│  onboarding · profile · prefs     per-tab assist    unread applied count │
│  pipeline · review · needs-you    resume/blocker    color = blockers     │
│  inbox · records · analytics                                             │
│            │  typed messages (Zod)                                       │
│  ┌─────────▼────────── Service worker ───────────────────────────────┐  │
│  │ scheduler(alarms) → pipeline state machine → autonomy gate         │  │
│  │ discovery · scoring · LLM router (fast/reasoning, multi-provider)  │  │
│  │ blocker manager · inbox/notifications/badge · daily email · costs  │  │
│  └──────┬──────────────────────┬──────────────────────┬──────────────┘  │
│   IndexedDB (all data,   Offscreen doc          Worker tabs (dedicated   │
│   secrets store)         PDF/DOCX gen+parse     window) + content-script │
│                                                 ATS adapters             │
└──────────────────────────────────────────────────────────────────────────┘
         │ HTTPS: ATS posting APIs · LLM providers / Ollama · email provider
```

### 3.2 Source layout (target, reached one piece at a time)

```
src/background/   index.ts (listeners), scheduler/, pipeline/, autonomy/gate.ts, blockers/,
                  notify/ (inbox, badge, chrome.notifications), email/, llm/ (router, providers/)
src/content/      adapters/{workday,greenhouse,lever,ashby,icims,smartrecruiters,generic}/,
                  resolver/, setters/, blockers/detect.ts, panel/
src/offscreen/    docs/ (resume + cover letter builders), extract/ (re-extraction checks)
src/core/         schemas/, prompts/, scoring/, factuality/, style/, dictionary/, sources/policy.ts,
                  interview/ (question generators)
src/storage/      db.ts, repos/, migrations/ (incl. legacy chrome.storage.local import)
src/ui/app/       web app routes; src/ui/panel/ side panel
src/shared/       messages.ts, logger (redacting), errors, types
test/             unit/, fixtures/{ats,jds,injection,blockers}/, e2e/
```

### 3.3 Data model (IndexedDB stores)

| Store | Key fields |
|---|---|
| `resumes` | id, label, roleTracks[], original file (blob), parsed text, parsedAt, isDefault, claimIds[] |
| `claims` | id, kind (role/project/skill/metric/credential/education), text, structured fields, status (`proposed`/`inferred`/`confirmed`/`rejected`), source, sourceResumeIds[], updatedAt; for inferred: confidence, tier, evidenceClaimIds[], rationale |
| `preferences` | titles[], seniority, locations[], remotePolicy, salaryFloor, salaryTarget, currency, benefits{}, companiesPreferred[], companiesExcluded[], industriesPreferred[], industriesExcluded[], dealbreakers[], workAuth{}, sensitiveAnswers{} |
| `sources` | id, type (greenhouse/lever/ashby/smartrecruiters/rss/manual), config, policy mode, enabled, lastRunAt |
| `jobs` | id, canonicalKey, source, company, title, location, url, jd (sanitized text + hash), state, score{total, criteria[], rationale}, timestamps |
| `applications` | id, jobId, mode, gateDecision{allow, reasons[]}, submittedValues (snapshot), artifactIds[], confirmation, outcome (no response/rejected/interview/offer), costs |
| `artifacts` | id, jobId, kind (resume/cover_letter/answer), content, sourceClaimIds, promptVersion, model, verification result |
| `blockers` | id, jobId, type, step signature, saved fill state, createdAt, expiresAt, resolvedAt |
| `inbox` | id, kind (applied/blocker/digest/interview_question/error), jobId?, title, body, read, createdAt |
| `interview` | id, question, reason (gap/preference-drift/periodic), linked jobIds, status, answer → proposed claims |
| `runs` | id, startedAt, endedAt, counts, costs, errors |
| `dictionary` | label pattern → canonical field, per-ATS overrides, approvedBy |
| `secrets` | provider → credential (SW-only accessor) |
| `log` | ring buffer, redacted |

## 4. Feature designs

### 4.1 Onboarding and iterative profile interview

**Initial onboarding** is a wizard in the web app. The user can stop and resume it at any point.

1. **Import.** Upload **one or more resumes** (reuse the existing PDF/DOCX parsing) and migrate all legacy slots and the Q&A bank. Each resume gets a label and optional role tracks (e.g. "Backend", "Data Eng", "Eng Manager"). Each parse produces **proposed** claims.
2. **Merge and confirm claims.** Claims from all resumes are deduplicated into one table showing which resume(s) each came from. Conflicts between resumes (same role, different dates or title) are flagged for the user to settle. The user confirms, edits or rejects each claim. Unconfirmed claims never reach an employer unseen (AGENTS §3.2).
3. **Deepen.** The LLM generates up to ~10 targeted questions about weak claims, for example:
   - "Your Acme role lists Kafka. What throughput or scale?"
   - "Any measurable outcome for the billing migration?"
   
   Answers become proposed claims that the user confirms.
4. **Preferences.**
   - Target titles: suggested from the confirmed claims, with the user choosing and adding.
   - Seniority.
   - Locations and remote policy.
   - Salary floor and target: a required floor gates filtering.
   - Benefits as must-have vs nice-to-have: health, 401k match, equity, PTO, parental leave, remote stipend, visa sponsorship.
   - Preferred and excluded companies and industries.
   - Dealbreakers.
5. **Sensitive answers.** Work authorization, sponsorship, relocation and EEO choices (default "Decline"). These are typed by the user, never inferred.
6. **Sources and mode.** The user picks the ATS boards, companies and feeds to watch, grants host permissions per ATS, and chooses a mode per source (Assist, Supervised, Autonomous). Autonomous starts locked until shadow mode completes (§4.3).
7. **Budget and caps.** Daily LLM budget, applications per day/week, per-company cooldown, and the time of the daily report.

**Iterative refinement.** Questions land in the Inbox as `interview_question` items and in a "Profile coach" view. They are triggered by:

- **Market gaps.** A skill or requirement appears in ≥ N shortlisted JDs and has no claim behind it. Example: "14 of your top matches ask for Terraform. Do you have experience with it?" A yes creates a proposed claim; a no is recorded so the tool stops asking.
- **Preference drift.** The user's review actions, such as rejecting jobs with a pattern (e.g. all agency roles) or approving jobs below threshold, lead the tool to propose a preference change. Changes are never applied silently.
- **Blockers.** A question type that keeps showing up unanswered (e.g. "security clearance?") becomes an interview question, so future applications aren't blocked.
- **Periodic review** every 2–4 weeks (user-set): confirm the salary target and titles, and add new achievements.
- **Outcomes.** After rejections or interviews, the tool asks what feedback came back, which then shapes scoring weights.
- **Inferred skills.** In promiscuous mode, inferred skills that shortlisted jobs ask for most often become quick yes/no cards ("Did you also work with Redis?").

**Multiple resumes and role tracks.**
- There's no limit on resumes. The user can add, replace, relabel or retire one at any time. Re-uploading a new version shows a diff of new, changed and removed claims to confirm.
- **Role tracks** tie a resume to target titles in Preferences. Each discovered job is assigned the best-matching track, and that track's resume is the **base template** for tailoring: its section order, emphasis and formatting are kept. The claims available for tailoring are still the whole confirmed set, so a fact that only appears in another resume can be used when the job calls for it.
- Records and analytics track which base resume each application used, so response rates can be compared by resume.

**Promiscuous mode (inferred skills).** A slider in `/settings` and in onboarding step 3, from 0% (off) to 100%, **default 50%**. The AI fills in skills the user probably has but forgot to list.

| Slider | Confidence floor | Tiers allowed | Example |
|---|---|---|---|
| 0% | — | none (off) | — |
| 1–33% | ≥ 0.67 | `entailed`: implied by a confirmed claim | Django → Python; Next.js → React |
| 34–66% (default 50%) | ≥ 0.34–0.66 (0.5 at default) | + `adjacent`: commonly used with confirmed stack | Django + Postgres → SQL migrations, ORM tuning |
| 67–100% | ≥ 0.0–0.33 | + `role_typical`: expected for the titles and seniority held | 5 yrs Senior Backend → code review, CI/CD, on-call |

- **Inference job.** Runs after onboarding, when claims change, and when the slider moves. It uses the reasoning tier with a schema that returns `{skill, tier, confidence, evidenceClaimIds, rationale}`. The deterministic code drops results below the floor, in disallowed tiers, with no evidence claims, or previously rejected by the user.
- **How inferred skills are used:**
  - **Scoring:** counted at the skill's weight × confidence, so discovery and shortlisting widen as the slider goes up.
  - **Profile coach:** offered as batch yes/no cards, ranked by how many shortlisted jobs ask for the skill. Yes → `confirmed`; no → `rejected`, never inferred again.
  - **Supervised/assist applications:** may appear in the skills section and keyword alignment. They are highlighted in Review with a checkbox, pre-ticked when confidence ≥ the floor. Submitting confirms the ticked ones.
  - **Autonomous applications:** depend on the slider.
    - **≤ 66%:** `entailed` and `adjacent` inferred skills with confidence **≥ 0.65** (a stricter floor than reviewed applications get; configurable as `autonomousInferenceFloor`) may go in the skills section and keyword alignment. They never go in bullets or screening answers.
    - **> 66%:** confirmed claims only. Wide-reach (`role_typical`) guesses never go out unreviewed.
    
    Disallowed claims are removed by regenerating the artifacts, not by blocking the job. Each `applied` inbox message lists the inferred skills that application used, with one-click reject; a rejected skill is never used again.
- **Never inferred:** employers, titles, dates, degrees, certifications, clearances, metrics, years of experience, or sensitive answers. Inferred skills never appear in impact bullets, and never yield "yes" on a screening question.
- In the profile view, inferred skills are visually distinct (dashed outline, confidence %, a "why" tooltip linking the evidence claims).

### 4.2 Pipeline state machine

```
DISCOVERED → NORMALIZED → FILTERED_OUT | SCORED → BELOW_THRESHOLD | SHORTLISTED
  → ARTIFACTS_DRAFTED → FILLING → { BLOCKED(type) ⇄ FILLING }
  → READY_FOR_REVIEW → USER_SUBMITTED | REJECTED_BY_USER          (assist/supervised, or gate failed)
  → GATE_PASSED → SUBMITTING → SUBMITTED (confirmed) | SUBMIT_UNCONFIRMED → BLOCKED(site_changed)
  any → ERROR(step, reason) → retry with backoff, or park
  BLOCKED → EXPIRED (timeout or posting closed)
```

- Transitions live in one pure, fully tested function. A **run** processes jobs from a priority queue (score, posting age, deadline) using a small pool of worker tabs in a dedicated, unfocused window. A blocker frees its tab immediately, and the run continues with the next job.
- **Discovery sources, most stable first:**
  - Official public posting APIs:
    - Greenhouse Job Board API (`boards-api.greenhouse.io/v1/boards/{board}/jobs`)
    - Lever Postings API (`api.lever.co/v0/postings/{company}`)
    - Ashby's public job-posting API
    - SmartRecruiters' public postings API
  - User-configured RSS/JSON feeds.
  - Manual capture of the current tab.
  
  Workday and iCIMS have no general public listing API, so they are handled through user-supplied career-site URLs with polite polling, subject to the source policy. LinkedIn and Indeed are assist-only for applications; LinkedIn pages may be read on the user's behalf (AGENTS Hard Rule 6, amended 2026-12-12).
- **Dedupe** on a normalized company + title + location + requisition ID. Strip tracking parameters from URLs.
- **Per-host token-bucket rate limits**, persisted in storage, with backoff on 429.
- **Deterministic filters run before any LLM call:**
  - location and remote policy
  - seniority band
  - salary floor (when posted)
  - sponsorship
  - excluded companies and industries
  - dealbreakers and exclude-keywords
  
  Each filtered-out job records the reason.
- **Scoring** is a weighted rubric: must-haves, nice-to-haves, seniority, domain/industry preference, company preference, location, compensation and benefits signals. Each criterion stores a score and rationale. The LLM extracts and classifies; deterministic code computes the score.

### 4.3 Autonomous mode

- **Enabling:**
  1. Finish onboarding.
  2. Run in **shadow mode**: the pipeline does everything up to the click, then records "would have submitted" and puts the application in Review.
  3. Once the user has approved ≥ N shadow applications **unchanged** (default 10) for a given ATS adapter, autonomy unlocks for that adapter.
  
  Any user edit to a shadow application resets that adapter's counter and becomes test data.
- **Gate:** AGENTS.md §6.2 is authoritative. User-tunable defaults:

  | Setting | Default |
  |---|---|
  | Autonomy score threshold | 80 |
  | Applications per day | 10 |
  | Applications per week | 40 |
  | Per-company cooldown | 30 days |
  | Field-confidence threshold | 0.9 |

- **Kill switch:** one toggle in the web app, the side panel and the extension's action menu. It pauses all runs instantly; in-flight jobs finish their current step and park.
- **Audit:** every autonomous submission stores the full submitted-value snapshot, artifacts, gate decision and confirmation evidence. The Records view shows exactly what was sent.
- **Safety valve:** three consecutive unconfirmed submits or adapter errors on one ATS automatically demote that adapter to Supervised and notify the user.

### 4.4 "Needs you" blockers

- **Detected by content-script probes:**
  - known CAPTCHA widgets (reCAPTCHA/Enterprise, hCaptcha, Turnstile; detection already exists in `content.js`)
  - login and password fields
  - MFA prompts
  - account-creation forms
  - "verify your email"
  - upload rejections
  - unanswered sensitive questions
  - unresolvable required fields
  - unexpected page structure
- **Flow:**
  1. Save the step signature and fill state.
  2. Set the job to `BLOCKED(type)`.
  3. Add an inbox item and send a Chrome notification ("Workday at Acme needs you to sign in — Senior Backend Engineer").
  4. Close the worker tab.
  5. The run continues with the next job.
- **Resolution:**
  1. Clicking the notification or the item in the web app opens the tab at the saved URL and restores filled fields.
  2. The side panel shows what's needed and a **Resume** button. The tool also detects automatically when the blocker disappears.
  3. The pipeline re-validates and re-runs the gate from scratch.
- **Batching:** blockers are grouped by ATS host, so one login can unblock several jobs on the same tenant. The Needs-you view sorts by score and expiry.
- **Accounts:** account creation and passwords are always the user's job by default (decision D3).

### 4.5 Inbox, badge, notifications, daily email

Post-MVP: the inbox, badge and notifications are Phase 6; the daily email is in the §5.1 backlog.

- **Inbox** (IndexedDB) is the single source of truth. Kinds: `applied`, `blocker`, `interview_question`, `digest`, `error`. Read/unread state per item, plus bulk mark-read.
- **Badge:** `chrome.action.setBadgeText` shows the count of unread `applied` items ("99+" cap). `setBadgeBackgroundColor` shows the normal color, or the alert color when unresolved blockers exist. It's recomputed on inbox change and on SW startup.
- **Chrome notifications** (`notifications` permission): one per new blocker (coalesced per ATS host within a few minutes), one for the daily digest, and one for errors that stop runs. Clicking deep-links into the web app route.
- **Daily email:**
  - Contents:
    - applications submitted (autonomous and user-submitted)
    - new blockers waiting, oldest first
    - top new shortlisted jobs
    - interview questions pending
    - outcomes logged
    - LLM spend vs budget
  - Rendered as HTML plus a plain-text part, built from a template using text-safe rendering.
  - Delivery options (decision D2):
    - **(a)** Gmail API `users.messages.send` to the user's own address via `chrome.identity` OAuth (`gmail.send` scope; needs Google OAuth verification for public distribution).
    - **(b)** A transactional email API (Resend, Postmark, SendGrid) with the user's own key, stored in `secrets`.
  - Sent once per day at the chosen time; if Chrome was closed at that time, it is sent at next startup. Email links can't open `chrome-extension://` pages reliably, so the email says "Open AutoJobMatch → Inbox" rather than deep-linking.
  - No sensitive answers, salary figures or contact details in email bodies.

### 4.6 Web app (full-tab extension page)

| Route | Purpose |
|---|---|
| `/onboarding` | Wizard (§4.1), resumable |
| `/profile` | Resumes (upload many, label, role tracks, re-upload diff), merged claims table (confirm/edit/retire, source resumes, inferred skills with confidence), Q&A bank |
| `/coach` | Profile coach: interview questions, inferred-skill yes/no cards, promiscuity slider and check-in cadence |
| `/preferences` | Titles, seniority, salary/benefits, locations, companies/industries, dealbreakers, sensitive answers |
| `/jobs` | MVP: shortlisted jobs with scores and reasons, filtered-out jobs with the reason, and sources (boards, host-permission grants, last run). Later splits into `/sources` and a live `/pipeline` board with pause/kill switch |
| `/review` | Ready-for-review applications with each generated line's source claims, inferred skills to tick, Open and fill → the user submits → Mark applied (later: autonomous approve in shadow mode) |
| `/needs-you` | Blockers grouped by host, expiry, one-click open |
| `/inbox` | All messages, unread filters, mark read (drives the badge) |
| `/records` | Every application: submitted values, artifacts, gate decision, confirmation, outcome logging; export CSV/JSON |
| `/analytics` | Funnel (discovered → shortlisted → applied → response → interview → offer), response rate by source/ATS/title/score band/resume variant, time-to-response, blocker rates by type/ATS, LLM cost per application |
| `/settings` | Promiscuous-mode slider (default 50%) and autonomous inference floor (default 0.65), providers and models (tiers), budget, caps, autonomy thresholds, email delivery, notification prefs, data export/import/wipe, debug log export |

The existing in-page side panel stays for on-page assist (analyze, fill, resume blocker, mark applied).

## 5. Roadmap

Sizes are relative (S < M < L < XL). Each phase ends with its **exit criteria** met, the smoke test updated and the README reviewed (AGENTS.md §10.1).

### Phase 0: Foundations and security fixes
| ID | Task | Size |
|---|---|---|
| P0.1 | Add TypeScript + bundler (decision D1). Build legacy JS unchanged at first. Remove committed zips (release via CI artifacts). Sync versions | M |
| P0.2 | CI: typecheck, lint (incl. a `no-unsanitized` rule), Vitest, manifest-permission check | S |
| P0.3 | Message router hardening: sender/context checks, Zod schemas, content-script allowlist; `GET_SETTINGS` and the full profile become extension-page-only (G2, G3) | M |
| P0.4 | Replace `<all_urls>` injection with programmatic injection via toolbar click (`activeTab`) plus `optional_host_permissions` for opted-in ATS domains; narrow web-accessible resources (G1) | M |
| P0.5 | Remove `innerHTML` with dynamic data from `content.js`/`profile.js` (G4) | M |
| P0.6 | Rebrand to AutoJobMatch: manifest `name`/`description`, `package.json` name, UI strings, `[JobMatch AI]` log prefix, README, privacy policy; keep MIT attribution to upstream JobMatchAI | S |

**Exit:** no `<all_urls>`; content scripts can't fetch keys; zero dynamic `innerHTML`; CI green.

### Phase 1: Data layer and LLM router
| ID | Task | Size |
|---|---|---|
| P1.1 | IndexedDB layer + repos + schema versioning | M |
| P1.2 | Secrets store with SW-only accessor | S |
| P1.3 | Migrate legacy `chrome.storage.local` data (profileSlots, aiSettings, appliedJobs, savedJobs, qaList, notes, caches) with tests | M |
| P1.4 | LLM router: tiers, per-provider structured output, Zod validation + one repair retry, backoff, timeouts, cost tracking, budget; add Ollama with an `OLLAMA_ORIGINS` diagnostic (G8, G11) | L |
| P1.5 | Redacting logger + debug export | S |

**Exit:** all features read and write through `src/storage`; every LLM call is schema-validated.

### Phase 2: Web app shell, profile and onboarding
| ID | Task | Size |
|---|---|---|
| P2.1 | Web app shell, routing, design system (reuse the Ocean palette and themes) | M |
| P2.2 | Claims model; multi-resume upload, labels, role tracks; parse → proposed claims; cross-resume dedupe and conflict flags; re-upload diff; confirm UI; migrate the 3 legacy slots | L |
| P2.3 | Preferences UI (titles, salary/benefits, companies/industries, dealbreakers, sensitive answers) | M |
| P2.4 | Onboarding wizard (§4.1 steps 1–5 + LLM budget), resumable; steps 6–7 join with P3/P7 | M |
| P2.5 | Interview engine: question store, deepen and periodic generators + Profile coach view (other generators: see §5.1 backlog) | L |
| P2.6 | Promiscuous mode: slider (default 50%), inference job + schema, tier/floor filtering, rejected-skill memory, inferred-skill cards and profile styling | M |

**Exit:** a new user can go from resume to confirmed claims and complete preferences in the web app, which is the home for profile, preferences and onboarding. (Retiring `profile.html` entirely moved to the §5.1 backlog: its remaining screens belong to Settings, Records and Analytics.)

### MVP: the supervised loop (Phases 3–5)

Owner decision, 2026-12-20: reach a usable MVP sooner by finishing one loop end to end before adding background automation. The MVP is:

> Jobs from Greenhouse, Lever and Ashby boards the user picks appear daily with explained scores. For a shortlisted job, the user reviews a factual tailored resume and screening answers, clicks **Open and fill**, checks the form, and submits it themselves. The application is recorded.

What that cuts, and why it's safe to cut:

- **Fill happens in a tab the user opens from Review, not in a background worker-tab pool.** The user is there, so a CAPTCHA or login is handled on the spot instead of becoming a parked blocker with notifications and resume. This is the Assist mode (AGENTS §6.1) on a queue of prepared jobs.
- **Three ATSs, all single-page forms with public posting APIs.** Workday, iCIMS and SmartRecruiters (multi-step wizards, no listing API) wait.
- **No inbox, badge, notifications or email yet.** `/jobs` and `/review` show what's new and what's waiting.
- **No autonomous submission yet.** Phase 7 keeps every guardrail; it just comes after the MVP.

Permissions the MVP will ask the owner for when the task lands: `alarms` (P3.1) and optional host permissions for the three posting APIs, requested when the user turns a source on (P3.2).

Rough size: Phases 3–5 at 2–3 PRs each, about 7–9 PRs.

### Phase 3: Discovery and scoring (MVP)
| ID | Task | Size |
|---|---|---|
| P3.1 | Scheduler: one discovery alarm plus catch-up on startup; move the coach's periodic review and pending inference onto it | S |
| P3.2 | Source connectors: Greenhouse, Lever and Ashby posting APIs, plus manual capture of the current tab; source policy table | M |
| P3.3 | Normalization, dedupe, sanitization; per-host minimum interval with 429 backoff | M |
| P3.4 | Deterministic filters + explainable scoring rubric (replaces the free-form score; keeps the analysis UX) | M |
| P3.5 | `/jobs` view: shortlist with scores and reasons, filtered-out jobs with the reason, sources (add, turn on, last run) | M |

**Exit:** with Chrome open, new matching jobs from the chosen boards appear daily with explained scores and no LLM spend on filtered jobs.

### Phase 4: Fill engine (MVP)
| ID | Task | Size |
|---|---|---|
| P4.1 | Extract the resolver and setters from `content.js`/`directFill.js` into `src/content` with fixtures | L |
| P4.2 | Field dictionary + per-field confidence; fill reads confirmed claims and Preferences → Sensitive answers | M |
| P4.3 | Adapters: Greenhouse, Lever, Ashby, with validation-error detection after fill; the existing autofill stays as the generic fallback | L |
| P4.5 | Blocker detection probes (CAPTCHA, login, account creation, unanswered sensitive question) shown in the panel; never solved or bypassed | S |

**Exit:** on fixture forms for the 3 ATSs, ≥ 95% of required fields are resolved deterministically or with high confidence, and every sensitive field comes only from the user's answers.

Measured by `tests/unit/fillExit.test.ts`. A required file upload or consent box counts as resolved when it is routed to the user by rule (uploads get attached in Phase 5).

### Phase 5: Factual tailoring and review (MVP)
| ID | Task | Size |
|---|---|---|
| P5.1 | Tailoring on claims with `sourceClaimIds` (default resume as the base template); factuality verifier | L |
| P5.2 | Style lint; screening-answer generator with deterministic factual answers | M |
| P5.3 | Resume/cover-letter builders (reuse the cover-letter libs; the panel's DOCX bullet replacement is retired in P5.4); ATS re-extraction check | M |
| P5.4 | Injection fixture suite in CI for all templates | S |
| P5.5 | `/review`: tailored resume and answers with each line's source claims, inferred skills to tick, **Open and fill**, and **Mark applied**, which records the job, the artifact versions and the submitted values | M |

**Exit (MVP):** every artifact passes verification or is regenerated or dropped; the injection suite passes; a user can go from a discovered job to a submitted, recorded application on all 3 ATSs.

PR order: P5.1–P5.2, then P5.3 with P5.5, then P5.4 last. The injection suite covers every prompt template, so it lands with the retirement of the panel's old tailoring prompts (Improve bullets, custom bullet, tailored DOCX, panel cover letter), which `/review` replaces, and with job analysis moved onto delimited prompts. The suite (`tests/unit/promptInjection.test.ts`) fails for any task in `TASKS` without a case. Uploads are attached by the user from `/review`'s downloads for the MVP (see backlog).

### Phase 6: Background fill, blockers and inbox (post-MVP)
| ID | Task | Size |
|---|---|---|
| P4.6 | Worker-tab pool in a dedicated window; fill state save/restore (moved from Phase 4) | M |
| P4.4 | Multi-step wizard tracking, loop and validation-error detection (moved from Phase 4) | M |
| P6.1 | Inbox store + `/inbox` view + badge computation | M |
| P6.2 | Chrome notifications (coalescing, deep links) | S |
| P6.3 | Blocker manager: park, notify, resume, expiry, host grouping + `/needs-you` | L |

**Exit:** a background run with injected blocker fixtures parks those jobs, notifies the user, finishes the other jobs, and the inbox and badge show the right counts.

### Phase 7: Autonomous mode (post-MVP)
| ID | Task | Size |
|---|---|---|
| P7.1 | Autonomy gate (pure, one test per rule) + settings UI | M |
| P7.2 | Shadow mode + per-adapter unlock counters | M |
| P7.3 | Submit, confirmation detection, value snapshots, unconfirmed → blocker | M |
| P7.4 | Kill switch everywhere; safety-valve auto-demotion | S |
| P7.5 | E2E: autonomous submit against local fixtures; gate-block cases | M |

**Exit:** autonomous mode submits only on gate pass in E2E; every failed-gate path lands in Review; the kill switch stops a live run within one step.

### Phase 8: Records and release (post-MVP)
| ID | Task | Size |
|---|---|---|
| P8.1 | `/records` with outcome logging, CSV/JSON export | M |
| P8.4 | Performance pass, store-listing permission justifications (if D6 is the Web Store), privacy policy update (autonomous mode, data flows) | M |

### 5.1 Deferred and nice-to-have backlog

Scope moved out of the main phases (owner decisions, 2026-12-20: each phase ships in 2–3 PRs, nice-to-haves wait until the main phases are done, and the MVP is the supervised loop of Phases 3–5). Pick these up after Phase 8, or earlier when a phase that produces their data is done and there's room.

| From | Item | Why deferred |
|---|---|---|
| P2.4 | Onboarding steps 6–7 (sources and modes; caps and cooldown) | The features land in P3 and P7; add their steps to the wizard then |
| P2.5 | Market-gap questions ("14 of your top matches ask for Terraform") | Needs scored, shortlisted jobs (P3.4) |
| P2.5 | Preference-drift proposals | Needs review actions (P5.5) |
| P2.5 | Questions from recurring blockers | Needs blockers (P6.3) |
| P2.5 | Outcome follow-ups after rejections or interviews | Needs outcome logging (P8.1) |
| P2.6 | Ranking inferred-skill cards by how many shortlisted jobs ask for them | Needs shortlisted jobs (P3); until then cards rank by confidence |
| P2.5 | Interview questions as `interview_question` Inbox items | Needs the Inbox (P6.1); until then they're on `/coach` |
| P2.6 | Edit `autonomousInferenceFloor` in `/settings` (stored now, default 0.65, never below it) and mirror the slider there | `/settings` is built later; the slider lives on `/coach` and in onboarding |
| Phase 2 exit | Retire `profile.html`: move AI settings, ATS job-site opt-ins and the LinkedIn import to `/settings`, applied jobs to `/records`, stats to `/analytics`, contact details and the Q&A bank to `/profile` | Each belongs with the view that phase builds; the classic page keeps working meanwhile |
| P2.2 | The in-page panel (analyze, autofill, tailoring) still reads the legacy resume slots, not confirmed claims | Fill and tailoring are rebuilt on claims in P4 and P5 |
| P2.3 | Sync the Q&A bank's demographic and work-authorization answers with Preferences → Sensitive answers | Since P4.2 the fill reads only Preferences for these; a one-time import of old Q&A answers into Preferences would save re-entry |
| P2.2 | "Confirm all" as one batch message; re-check a conflict when one side is edited | Small UX polish |
| P3.2 | SmartRecruiters posting API, RSS/JSON feeds, Workday and iCIMS career-site polling | MVP covers the three boards with clean public APIs |
| P3.2 | Lever's EU instance (`api.eu.lever.co`) and Ashby/Greenhouse boards behind custom career domains | Needs another optional host; add when a user's board needs it |
| P3.3 | Persisted per-host token buckets | A minimum interval plus 429 backoff is enough at MVP volumes |
| P3.4 | Assign each discovered job its best-matching role track (§4.1) | Only tailoring uses it, and role-track templates are already deferred (P5.1) |
| P3.4 | Persist each job's state and score in the pipeline state machine (§4.2) | Scores are computed on read for now, so preference changes re-rank at once; the review queue (P5) and the gate (P7) store the score an application used |
| P3.4 | Remote postings limited to a country or region ("Remote, US only") checked against work authorization | Postings phrase it many ways; the location filter treats remote as anywhere for the MVP |
| P3.5 | Live `/pipeline` board (states, queue, worker tabs, pause) | Needs the background worker pool (P4.6); `/jobs` covers the MVP |
| P4.2 | Approve-to-learn: the user's corrections become field-dictionary entries | Polish on top of the dictionary |
| P4.3 | Adapters for Workday, iCIMS, SmartRecruiters | Multi-step wizards and custom widgets; after P4.4 |
| P4.3 | Ashby's button-style Yes/No questions and async location picker, checked against live forms | The fixture models Yes/No as radios; until then those fields are listed for the user or filled as text |
| P5.1 | Role-track base templates: the matching resume's layout is the template for each job | The default resume is the template for the MVP |
| P5.5 | Side-by-side diff of generated text against claims in `/review` | A per-line list of source claims is enough to check |
| P5.5 | Attach the tailored resume and cover letter to the form's upload fields during Open and fill | The user attaches the downloaded files; attaching needs file bytes in the content script and per-ATS upload handling |
| P5.5 | Screening answers listed in `/review` before the form is opened | The questions are only known once the form is open; the panel's review list shows each answer with its source |
| P6.4 | Daily email digest, delivery (D2) and catch-up | Needs the inbox; OAuth verification or a third-party email key is a large cost for a summary |
| P8.2 | `/analytics` funnel and breakdowns | Needs months of records to mean anything |
| P8.3 | Adapter health monitoring (selector failure rates → auto-demote + notify) | P7.4's safety valve covers autonomous risk; full metrics later |

## 6. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Employers detect automated applications, or an ATS's terms forbid them; accounts can get flagged | Source policy table; conservative caps and cooldowns; LinkedIn/Indeed assist-only; autonomy per adapter; shadow mode first |
| Synthetic events (`isTrusted: false`) rejected by some widgets | Per-widget handlers with verification; fall back to blocker `unresolvable_field`. `chrome.debugger` trusted input is possible but shows a debugging banner and needs a powerful permission, so it stays out of scope unless decided otherwise |
| ATS DOM changes break adapters silently | Fixture tests, adapter health metrics, unconfirmed-submit detection, auto-demotion |
| Wrong or fabricated content submitted with no human looking | Claims-only generation, verifier, sensitive-answer rule, gate confidence thresholds, value snapshots for audit |
| Promiscuous mode puts a skill the user lacks on an application, which an interviewer then probes | Inferred skills limited to skills lists, shown highlighted in Review with a checkbox, in autonomous submissions only at slider ≤ 66% (`entailed`/`adjacent` tiers, confidence ≥ 0.65), listed in each applied message with one-click reject; never used for screening "yes" answers; acceptance and rejection rates per tier are tracked to tune the defaults |
| Duplicate or spammy applications | Canonical dedupe, per-company cooldown, caps |
| Tool runs only while Chrome is open | Catch-up on startup; status in the web app ("last run"); document clearly. A cloud runner is out of scope |
| LLM cost overrun | Deterministic-first, caching by content hash, daily budget that pauses runs |
| Data loss on schema changes | Versioned migrations with tests; export/import |
| Chrome Web Store review (broad permissions, remote hosts) | Optional host permissions, justification text, narrowed injection |

## 7. Open decisions (owner input needed)

| ID | Decision | Recommendation |
|---|---|---|
| D1 | Build tooling | **Decided 2026-12-12: WXT + Preact.** WXT landed in P0.1; Preact is added with the first UI work (P2.1) |
| D2 | Email delivery | Deferred with the daily email (§5.1 backlog). When it returns: Gmail API to self for personal use, a transactional provider if distributing publicly |
| D3 | ATS account creation and passwords | Always a blocker by default. An opt-in credential vault (per-tenant generated passwords, encrypted with a user passphrase) is possible later but raises the stakes of any compromise |
| D4 | Keep all 10 LLM providers? | Keep them, but require structured-output support for reasoning-tier use; mark weaker ones "fast tier only" |
| D5 | Third-party H1B lookup (upstream author's worker) | Self-host the same open dataset, or ship a bundled periodic snapshot, so company names don't go to a third party |
| D6 | Chrome Web Store distribution vs personal/unpacked use | Affects D2, permissions copy and the review burden |
| D7 | Default autonomy caps and thresholds | The §4.3 defaults; revisit after shadow-mode data |
| D8 | Ollama host access | **Decided in P1.4: optional, asked on select.** `http://localhost/*` and `http://127.0.0.1/*` are `optional_host_permissions`, requested when the user picks Ollama; never granted at install. The user sets `OLLAMA_ORIGINS` themselves; the extension explains how |
| D9 | Daily LLM budget | **Decided in P1.4: $5/day default, a hard stop.** Once today's estimated spend reaches the limit, AI calls fail with "daily budget reached" until local midnight or until the user raises it (range $0.10–$1,000). Models without a known price count tokens at $0. No separate token cap |

## 8. Success metrics

- Required fields resolved without the LLM: ≥ 80%. Without user input: ≥ 95% on supported ATSs.
- Autonomous submissions later corrected or regretted by the user: ~0 (tracked via Records feedback).
- Factuality verifier false-pass rate on the adversarial fixture set: 0.
- Inferred-skill acceptance rate per tier (user says "yes"). If `role_typical` falls below ~50%, lower its default reach.
- Median time a blocked job waits for the user: tracked; the target is under one day.
- Response rate per application is tracked by mode, ATS and resume variant, and is the main quality signal for tuning scoring and tailoring.
