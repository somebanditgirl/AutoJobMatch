# AutoJobMatch

> **A fork of [JobMatchAI](https://github.com/wadekarg/JobMatchAI) by [wadekarg](https://github.com/wadekarg), used under the MIT License.** AutoJobMatch is heading toward a local-first app that discovers jobs, tailors strictly factual resumes and fills applications with clear limits on what it may do on its own; see [`PROJECT_PLAN.md`](./PROJECT_PLAN.md). The features below are what ships today: the ones it inherited, the groundwork from Phases 0 and 1 (tighter permissions, local data storage, a checked AI layer, local models and a daily AI budget), Phase 2's [web app](#the-web-app-profile-preferences-and-onboarding): a setup wizard, your resumes as facts you confirm, job preferences and sensitive answers, and a profile coach; Phase 3's [job boards and scored jobs](#job-boards-and-scored-jobs): it checks the Greenhouse, Lever and Ashby boards you pick every 6 hours, filters the jobs by your preferences and scores them with reasons; and Phase 4's [rules-first AutoFill](#smart-auto-fill), which answers from your confirmed facts and sensitive answers before asking the AI, and tells you about sign-in walls, CAPTCHAs and questions only you can answer. Tailoring from your confirmed facts, and filling or submitting applications from the web app on its own, are not built yet.

**Smart Chrome Extension for Job Seekers** — Analyze any job posting against your resume, check H1B / PERM sponsorship history for the employer, get a match score and skill gap analysis, auto-fill applications, generate cover letters (with `.docx` / `.pdf` export), rewrite and tailor resume bullets, and track every job you apply to.

AutoJobMatch isn't in the Chrome Web Store yet; build it from source (see [Installation](#installation-developer--local-build)). The store listing for the upstream project installs JobMatchAI, not this fork.

![Chrome](https://img.shields.io/badge/Chrome-MV3-brightgreen?logo=googlechrome&logoColor=white)
![AI Powered](https://img.shields.io/badge/AI-Powered-blueviolet)
![License](https://img.shields.io/badge/License-MIT-blue)

<p align="center">
  <img src="screenshots/panel-overview.png" alt="AutoJobMatch side panel open on a Fireworks AI job posting, showing resume slots and action buttons" width="900">
</p>
<p align="center"><em>AutoJobMatch panel open on a job posting — resume slot switcher, one-click Analyze, AutoFill, Cover Letter, Improve Resume Bullets, and more.</em></p>

---

## Features

### Job Match Score & Skill Analysis

Upload your resume once. Navigate to any job posting, open the panel, and click **Analyze Job** to get a full breakdown in seconds.

<p align="center">
  <img src="screenshots/analysis-score.png" alt="Analysis results showing match score 75, matching skills, and missing skills" width="900">
</p>
<p align="center"><em>Analysis results — match score with color indicator, matching skills you already have, missing skills to address, and action buttons for every next step.</em></p>

- **Match Score (0–100)** — color-coded indicator so you can tell at a glance whether a role is worth pursuing. The AI only lists what the posting asks for; the score is worked out on your device by a fixed rubric (required and preferred skills, years, title, seniority, location, pay, benefits, company), from your profile facts and preferences in the web app. The reasons are listed under the score, along with any of your filters the job would trip
- **Matching Skills** — the job's requirements your profile facts cover
- **Missing Skills** — the ones they don't
- **Insights** — a written strengths and gaps summary: what makes you a strong candidate and what to address before applying
- **ATS Keywords** — key terms the applicant tracking system is scanning for
- **Recommendations** — specific, actionable advice to improve your fit for that exact role

Results are cached per URL. You get a consistent score every session — click **Re-Analyze** any time to force a fresh evaluation.

---

### Visa & H1B Sponsorship Intelligence

Before you invest time in an application, find out whether the employer actually sponsors work visas — and how often.

- **Sponsorship phrase detection** — automatically scans the job description for phrases like "must be authorized to work without sponsorship" and surfaces them as a clear indicator at the top of the analysis.
- **Live H1B & PERM data** — for recognized employers, the panel shows real approval / denial counts from public **USCIS** and **DOL OFLC** datasets.
- **5-year trend chart** — see year-by-year sponsorship volume so you can tell whether it's trending up, holding steady, or has dried up.
- **One-click H1B history** — the "H1B history" link expands the full record without leaving the panel or visiting external sites.

Especially useful if you're an international candidate filtering down to roles that are realistic to apply to.

---

### Recommendations & ATS Keywords

<p align="center">
  <img src="screenshots/recommendations-keywords.png" alt="Recommendations panel with detailed suggestions and ATS keyword chips" width="900">
</p>
<p align="center"><em>Recommendations with specific advice on how to strengthen your application, followed by the ATS keyword chips to incorporate into your resume and cover letter.</em></p>

---

### Smart Auto-Fill

Click **AutoFill Application** and the extension scans every field on the page, including fields in open shadow roots, and fills what it can from your own data first, with no AI:

- **Contact details and links** from your default resume in the web app (or your active resume slot, until you've added one).
- **Current employer and title, school, degree and years of experience** from your **confirmed** facts only.
- **Sensitive questions** — work authorization, sponsorship, salary, relocation, criminal history, and EEO/demographic questions — only from **Preferences → Sensitive answers**. Demographic questions default to "Decline to self-identify". If you haven't answered one, or the form doesn't offer your answer, the field is left for you. These questions never go to the AI, and the Q&A bank is not used for them.
- **Your Q&A answers** for other questions you've answered before.

For the questions left over:

- **Factual questions are computed, not generated.** "How many years of experience do you have with Python?" is worked out from the dates of your confirmed roles that mention Python; "Do you have experience with Kafka?" or "Do you have a bachelor's degree?" gets a Yes only when a confirmed fact says so. A missing fact is never answered "No": the question is left for you.
- **Open questions go to your AI provider with your confirmed facts only**: no contact details, no Q&A bank, no sensitive answers, and nothing you haven't confirmed. Each answer must cite the facts it uses, and is checked before you see it: every number, technology, employer, degree or certification it mentions has to appear in those facts, it has to fit the form's options and length limit, and it can't use stock phrases like "thrilled to apply". An answer that fails is not shown; the question is left for you.

Uploads, consent checkboxes and signatures are always left for you.

On **Greenhouse, Lever and Ashby** forms (including Greenhouse and Ashby forms embedded on a company's site), AutoFill reads only the application form, not search boxes elsewhere on the page, and skips widgets it shouldn't guess, such as Greenhouse's phone-country picker. On every form, after **Apply Selected** it shows any errors the form reports (a field marked invalid, an error message) so you can fix them.

**Things only you can do.** AutoFill checks the page first and tells you when it finds:
- a **sign-in, account-creation, verification-code or verify-your-email** step: it stops and asks you to do that step, then run AutoFill again;
- a **CAPTCHA**: shown as "needs you" if it's on screen, or as a note if the form has an invisible one that may appear when you submit. AutoJobMatch never solves, skips or hides a CAPTCHA;
- **required questions only you can answer**, such as a sensitive question you haven't answered in Preferences.

You always submit the application yourself.

A **Review before fill** panel then lists every proposed answer with where it came from (Profile, Preferences, Q&A or AI) and a checkbox, plus the fields that need you and why. Uncheck anything you don't want filled, then click **Apply Selected** to commit — or **Cancel** to discard. Nothing is written to the form until you click Apply. Forms in cross-origin frames are filled from your own data only, and frames the extension can't reach are reported.

<p align="center">
  <img src="screenshots/autofill-form.png" alt="AutoFill on a Greenhouse form — panel showing score and action buttons, form fields completed" width="900">
</p>
<p align="center"><em>AutoFill on a Greenhouse form (screenshot from an earlier version; the review list now also shows where each answer came from).</em></p>

Works with:
- Standard text inputs and textareas
- Native `<select>` dropdowns
- Searchable dropdowns (comboboxes such as React-Select) that list options as you type
- Radio buttons, checkboxes, and groups of checkboxes that ask one question
- Fields inside open shadow roots

Hidden and internal fields (CSRF tokens, tracking IDs, CAPTCHA tokens, honeypots, framework internals) are skipped: they're never sent to the AI and never written to. File uploads are left for you.

Always review filled fields one more time before submitting.

---

### Cover Letter Generator

After analyzing a job, click **Cover Letter** in the panel. A tailored letter is generated from the job description and your resume — written specifically for that role and your background, not a generic template.

Export the finished letter as **`.docx`** or **`.pdf`** with one click, complete with your name, contact details, and a clean letterhead. Edit it inline in the panel before exporting, or click ↻ to regenerate.

<p align="center">
  <img src="screenshots/cover-letter-bullets.png" alt="Cover letter generated in the side panel alongside resume bullet rewriter cards" width="900">
</p>
<p align="center"><em>Cover letter generated from your resume and the job description — copy it straight from the panel. Resume bullet cards are visible below for the next step.</em></p>

---

### Resume Bullet Rewriter & Tailored Resume

Click **Improve Resume Bullets** after analyzing a job. The AI rewrites every bullet in your experience section to match the job's language and incorporate the missing skills from your analysis.

<p align="center">
  <img src="screenshots/tailored-resume.png" alt="Resume bullet rewriter showing improved bullets, add bullet area, Generate Tailored Resume button, and downloaded file confirmation" width="900">
</p>
<p align="center"><em>Bullet rewriter with improved bullets, Add a Bullet area, and the Generate Tailored Resume button. The downloaded file name is shown once the DOCX is ready.</em></p>

Each bullet card gives you full control before generating:

- **Edit the improved text directly** — the rewritten bullet is a live editable field. Whatever you type is what goes into the tailored resume.
- **Skills panel** — click the **Skills** button on any bullet to see which missing skills are being woven in. Click individual skill chips to exclude skills you don't want added to that bullet.
- **Regenerate (↻)** — rewrites just that one bullet using only the skills currently selected for it. Regenerate as many times as you like.
- **Include / exclude toggle** — uncheck a bullet to exclude it from the tailored resume. Excluded bullets are faded with strikethrough so you can see exactly what's in and out.
- **Add a custom bullet** — write a new bullet from scratch at the bottom of the list and assign it to a specific experience section. It will be inserted into the tailored resume alongside the rewritten ones.

**Generate Tailored Resume** — once you're satisfied, click the button. The extension:

1. Takes every **checked** bullet — rewritten and custom
2. Replaces the original text in the active resume's uploaded DOCX with the improved / edited version (each resume slot keeps its own DOCX; a resume without one asks you to upload it)
3. Inserts custom bullets into their target experience sections
4. Adds the job's **missing skills** to the skills section of your resume
5. Downloads the result as **`{your_resume_name}_{company}.docx`**

Your original resume file is never modified. The tailored version is always a new download.

> **Check the skills before you send it.** "Missing skills" are skills the job asks for that your resume doesn't show. The rewriter works them into bullets, and step 4 adds them to your skills section, whether or not you have them. Exclude the ones you don't have (the **Skills** chips on each bullet), and edit the downloaded resume's skills line. Making tailoring strictly factual is planned work (`PROJECT_PLAN.md`, Phase 5).

---

### Job Notes

Every job has a **Notes** section at the bottom of the panel — a free-text area for observations, interview prep, follow-up reminders, or anything else. Notes save automatically per URL and persist across sessions.

<p align="center">
  <img src="screenshots/notes.png" alt="Notes section at the bottom of the side panel with free-text notes for the current job" width="900">
</p>
<p align="center"><em>Notes section — auto-saved per job URL. Visible at the bottom of the panel on every job page you've visited.</em></p>

---

### The Web App: Profile, Preferences and Onboarding

A full-tab page (right-click the toolbar icon → **Options**, or **Open the new web app** at the top of the classic profile page). A fresh install opens it at **Onboarding**.

- **Onboarding.** Resumes → confirm facts → preferences → sensitive answers → AI budget. Stop at any step; it picks up where you left off.
- **Profile.** Add as many resumes as you like, each with a label and role tracks ("Backend", "Eng Manager"), and pick a default. Each resume is broken into facts (jobs, achievements, education, certifications, skills, projects) that start as *To review*: you confirm, reject or edit each one. A fact found in several resumes is listed once, with every source. When two resumes disagree about a job's dates or title, the page asks which is right instead of picking one. Uploading a new version of a resume shows what's new, changed and removed before anything is applied. Resumes from the three classic slots are imported once, automatically.
- **Preferences.** Target titles (suggested from your confirmed jobs), seniority, locations and remote policy, salary floor and target, must-have and nice-to-have benefits, companies and industries to prefer or skip, and dealbreakers.
- **Sensitive answers.** Work authorization, sponsorship, relocation, criminal history and EEO questions. Only you fill these in: they're never guessed or sent to an AI, and EEO answers start at "Decline to self-identify".
- **Profile coach.** Questions that make thin facts stronger ("What changed because of this work?") and a check-in every 2–4 weeks on your salary target, titles and new achievements. Answers become facts for you to review; nothing changes your preferences without you. With **skill suggestions** on (a 0–100% slider, default 50%), the AI suggests skills your confirmed facts imply, each with how sure it is and which facts it rests on. Say yes and it joins your profile; say no and it's never suggested again. Suggestions never cover employers, titles, dates, degrees, certifications, clearances or numbers.

The panel's match score and AutoFill use these facts and preferences. Its advice, cover letters and tailoring still read the three classic resume slots; moving them onto confirmed facts is planned (`PROJECT_PLAN.md`, Phase 5). Skill suggestions and the coach's check-in run when you open the coach, after onboarding, at browser startup, and once a day while Chrome is open.

### Job Boards and Scored Jobs

The web app's **Jobs** page.

- **Job boards.** Paste a company's careers page on Greenhouse, Lever or Ashby (for example `jobs.lever.co/acme`). Chrome asks once for permission to read that system's public job API. AutoJobMatch checks every board you've turned on every 6 hours while Chrome is open, and once at startup if it missed a check. Requests carry no cookies and nothing about you; each host is asked at most once every 5 seconds, with a longer wait when a board says it's busy. Each board shows its last check and any error in plain words.
- **Saved jobs.** **Save** in the panel on any job page also adds that job to Jobs.
- **Filters.** Before any AI call, jobs are checked against your Preferences: companies to skip, remote, hybrid or on-site, locations, seniority, salary floor (when pay is posted), visa sponsorship (when you said you need it) and dealbreaker words. A filtered job is listed under **Filtered out** with the reason.
- **Scores.** For jobs that pass, the AI reads the posting (only the posting; nothing about you) to list its required and preferred skills, seniority, years, industry, benefits and sponsorship. Up to 30 postings are read per check, within your daily AI budget. The 0–100 score is then worked out on your device: open **Why** on a job for each criterion, its weight and its reason. A criterion with nothing to go on, like pay that isn't posted, is left out instead of counting against the job. Facts you haven't confirmed count for less, and skill suggestions you haven't confirmed are named. Changing your preferences re-scores at once, with no new AI calls.
- **Shortlist.** Jobs at or above your threshold (Preferences, default 60) are on the **Shortlist**; the rest are under **Below threshold**. Without an AI provider, scores leave out skills and the page says so.

Jobs that close on their board are marked closed and removed after 30 days. Removing a board removes the jobs only it found.

### Review: Tailored Resumes and Cover Letters

Click **Review** on a job in **Jobs** to open it in the web app's **Review** page.

- **Tailor resume.** Employers, titles, dates and education come straight from the facts you confirmed on your Profile, with one date format throughout. The AI only rewords your bullets for the job, writes an optional summary and orders your skills. Every line lists the facts it rests on (open **Sources** under it) and is checked against them: a number, technology, employer, degree or certification that isn't in those facts fails the line. A failing line gets one rewrite, then it's left out, and the page lists what was left out and why. A role left with no bullets keeps your own confirmed wording. Without an AI provider, the resume uses your confirmed wording as written.
- **Skill suggestions.** Skills the AI thinks you probably have appear only in the skills section, unticked. Tick the ones you want in the files. When you mark the job applied, the ticked ones become confirmed on your Profile.
- **Write cover letter.** Two to four paragraphs from your confirmed facts, each checked the same way. A letter with fewer than two paragraphs that pass isn't saved.
- **Downloads.** DOCX or PDF, one column with standard headings and contact details in the body (no tables, columns or images). Each file's text is read back before you get it, the way an applicant-tracking system would; if your name, contact details, a title, an employer, a date or a bullet doesn't come through in order, that file isn't offered and the page says what failed. For example, a name in letters the PDF's built-in font can't show fails the PDF; the DOCX still works.
- **Open and fill.** Opens the job's application page and starts AutoFill there. You check the values, attach the files and submit. On LinkedIn, Indeed and sites AutoJobMatch can't run on, it only opens the page.
- **Mark applied.** Records which resume and cover-letter versions you used. Mark applied in the panel on the application page also records what you entered in the form. Everything stays on your device. Up to 10 versions of each job's resume and letter are kept.

---

### Three Resume Slots

Store up to **3 resume profiles** and switch between them with one click directly from the panel. Each slot is independently parsed and stored. Rename any slot to keep them organized — for example, "Backend Eng", "Data Eng", "Lead". **Delete resume** removes the selected slot's profile, name and uploaded file; your Q&A answers and job lists stay.

<p align="center">
  <img src="screenshots/profile.png" alt="Profile page with three resume slots, upload area, and parsed profile fields" width="900">
</p>
<p align="center"><em>Profile page — three named resume slots, drag-and-drop upload (PDF or DOCX), and fully parsed profile fields including contact info, summary, skills, experience, education, projects, and certifications. Autosaves as you edit.</em></p>

---

### LinkedIn Profile Import

Under **Profile → LinkedIn Profile**, click **Import from LinkedIn** to use your own LinkedIn profile as a data source. Chrome asks once for access to linkedin.com. AutoJobMatch then opens your profile in a background tab while you're signed in, reads it and its detail pages (experience, education, skills, certifications, projects), closes the tab, and parses the text with your AI provider.

- Turn on **Use for Q&A suggestions** to include it when suggesting answers.
- **Load into resume slot** copies it into one of your three slots as a starting profile.
- **Delete import** removes it.

If LinkedIn shows a sign-in or security check, the import stops and asks you to sign in; it never tries to get past it. LinkedIn's terms don't allow automated reading, so import sparingly. The extension never submits anything on LinkedIn or Indeed by itself.

---

### Common Q&A Answers

Pre-fill answers to hundreds of standard application questions so AutoFill can complete them instantly. Covers availability, notice period, how you heard about the job, and more. Filter by category to quickly find and update any answer. AutoFill answers work authorization, sponsorship, salary, relocation, criminal-history and EEO questions from **Preferences → Sensitive answers** in the web app, not from this list.

<p align="center">
  <img src="screenshots/qa-answers.png" alt="Q&A Answers tab with category filters and pre-filled answers" width="900">
</p>
<p align="center"><em>Q&A Answers — pre-configured responses with category filtering. Click "Load Common US Job Application Questions" to populate everything at once.</em></p>

**Suggest answers from my data** fills empty answers from your resumes (and your LinkedIn import, if you turn that on). Contact details, links, your current title and employer, education and certifications are matched by rules; open-ended questions go to your AI provider. Every suggestion shows where it came from and stays a suggestion until you accept it, one by one or with **Accept all suggestions**. AutoFill ignores suggestions you haven't accepted.

**Learning from your applications.** When you submit an application you filled in yourself, or click **Mark applied** in the panel, the answers you typed on that page become Q&A suggestions ("You answered this way in your application on jobs.lever.co"). A question already in your list gets the suggestion next to your saved answer, so you can keep it or **Use this instead**; a new question is added under **Learned**. Answers the tool filled and you left unchanged, uploads, checkboxes (consent boxes should be read each time), contact details and sensitive questions are never learned. Learned answers stay on your device. Turn it off with **Learn from applications I fill in myself** on the Q&A tab.

Work authorization, sponsorship, salary, EEO and demographic, disability, veteran, criminal-history and relocation questions are never suggested and never sent to the AI. Only you answer those.

---

### Applied Jobs Tracker

Mark any job as Applied from the panel. Every tracked application is stored with the match score, job title (linked to the original posting), company, location, salary, and date applied.

<p align="center">
  <img src="screenshots/applied-jobs.png" alt="Applied Jobs tab showing tracked applications with score, company, location, salary, and date" width="900">
</p>
<p align="center"><em>Applied Jobs — full application history. Click any job title to go back to the original posting.</em></p>

---

### Job Search Stats

The Stats tab gives you a live overview of your search: total jobs analyzed, total applied, average match score, score distribution, and a ranked list of the skills appearing most often in jobs where you had gaps — so you know exactly what to add to your resume next.

<p align="center">
  <img src="screenshots/stats.png" alt="Stats page showing jobs analyzed, applied, average match score, score distribution, and top missing skills" width="900">
</p>
<p align="center"><em>Stats — job search analytics at a glance, including the top skills to add to your resume based on all the jobs you've analyzed.</em></p>

---

### Saved Jobs

Bookmark any job from the panel. The panel's Saved tab shows score badges, company names, and quick links back to each posting for when you're ready to apply. The ✕ on a card removes it.

---

### Runs Only Where You Ask

The extension doesn't run on a page until you click its **toolbar icon**. That loads it into the current tab and opens the panel. After that, a **★ button** appears that opens and closes the panel; drag it anywhere on the screen, and its position is remembered.

Watching a company's board for new jobs is separate: see [Job Boards and Scored Jobs](#job-boards-and-scored-jobs).

To have it load automatically on applicant-tracking systems (Greenhouse, Lever, Ashby, Workday, iCIMS, SmartRecruiters), turn them on under **AI Settings → Job sites**. Chrome asks you to confirm access to each one. This also covers application forms from those systems that are embedded in a company's own careers page.

---

### Three Themes

Switch between **Ocean Blue** (light), **Dark Mode**, and **Warm Amber** using the theme toggle (☀️ 🌙 🌻) in the panel header or profile page. Your preference is saved automatically.

---

## Where It Works

AutoJobMatch works on any website with a job posting. It has dedicated extraction support for the most widely used platforms, and dedicated form handling (form scoping, error messages) for Greenhouse, Lever and Ashby:

| Site | JD Extraction | Salary | Location | Auto-Fill |
|------|:---:|:---:|:---:|:---:|
| LinkedIn | ✓ | ✓ | ✓ | ✓ |
| Indeed | ✓ | ✓ | ✓ | ✓ |
| Glassdoor | ✓ | ✓ | ✓ | ✓ |
| Greenhouse | ✓ | ✓ | ✓ | ✓ |
| Lever | ✓ | ✓ | ✓ | ✓ |
| Ashby | ✓* | ✓* | ✓* | ✓ |
| Workday | ✓ | ✓ | ✓ | ✓ |
| Any other site | ✓* | ✓* | ✓* | ✓ |

\* *Uses universal selectors and regex fallbacks on sites without dedicated support.*

On SPAs like LinkedIn and Indeed, the extension detects navigation between job postings and resets the panel state automatically — no page reload needed.

---

## AI Providers — Your Key, Your Data

AutoJobMatch uses your own AI API key and calls your chosen provider directly from the browser, or runs models on your own computer with [Ollama](#ollama-local-models). Your resume and answers don't pass through any other server. The one other service it calls is the H1B lookup, which receives only the employer's name (see [Privacy](#privacy)). Your resume, your answers, and your API key are stored locally in the extension's IndexedDB databases. API keys are in a store that only the background service worker reads; web pages and the scripts the extension runs on job pages can't reach any of it.

<p align="center">
  <img src="screenshots/ai-settings.png" alt="AI Settings page showing provider dropdown, API key input, model selection, temperature slider, and Test Connection button" width="900">
</p>
<p align="center"><em>AI Settings — select a provider, paste your API key, pick a model, set temperature, and click Test Connection to verify before saving.</em></p>

Supported providers — several with free tiers:

| Provider | Free Tier | Get Key |
|----------|:---------:|---------|
| **Cerebras** | ✓ | [cloud.cerebras.ai](https://cloud.cerebras.ai) |
| **Groq** | ✓ | [console.groq.com](https://console.groq.com) |
| **Google Gemini** | ✓ | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) |
| **OpenRouter** | ✓ | [openrouter.ai](https://openrouter.ai) |
| **Mistral AI** | ✓ | [console.mistral.ai](https://console.mistral.ai) |
| **Together AI** | ✓ | [api.together.ai](https://api.together.ai) |
| **Cohere** | ✓ | [dashboard.cohere.com](https://dashboard.cohere.com) |
| Anthropic (Claude) | — | [console.anthropic.com](https://console.anthropic.com) |
| OpenAI | — | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) |
| DeepSeek | — | [platform.deepseek.com](https://platform.deepseek.com) |
| **Ollama (local)** | Free, runs on your computer | No key: [ollama.com/download](https://ollama.com/download) |

**Tip:** Cerebras, Groq, and Google Gemini have the most generous free tiers. OpenRouter gives access to dozens of free models through a single key.

**Anthropic:** the default model is Claude Opus 5.5, with Claude Sonnet 5.5 and Claude Haiku 5.5 in the list. Claude models ignore the temperature setting. If you had a retired Claude model saved, it switches to the default automatically.

**Google Gemini:** the default model is Gemini 3.8 Flash, with Gemini 3.5 Flash-Lite and the Gemini 4 models (Hydrogen, Neon, Carbon) in the list. Gemini 3.8 Flash and Gemini 4 Hydrogen have a free tier. Models Google has shut down or deprecated (Gemini 2.0 and 2.5) don't appear, and a saved one switches to the default automatically.

### Live Model Refresh & Per-Provider Keys

- **🔄 Refresh models** — click the refresh button next to the model dropdown and the extension pulls the provider's **current** model list directly from their `/models` API. No more being stuck on a deprecated model id.
- **Custom model entry** — every provider has a `Custom…` option so you can paste in any model id the provider supports, including brand-new ones.
- **Per-provider API key memory** — AutoJobMatch remembers one API key per provider, so switching back to a provider doesn't need the key again. Saved keys are never shown: the key field stays empty and reads "Saved key …abcd" (the last four characters). Type a new key to replace it. A "Clear saved keys" link in Settings wipes the lot.

### Checked AI Replies

Every AI action asks the provider for a reply in a fixed format, using the provider's structured-output option where it has one, and checks the reply before using it. A malformed reply is retried once, then the action fails with a clear error instead of showing half-parsed output. Rate limits and provider outages are retried a few times with backoff; a wrong key isn't.

### Ollama (Local Models)

Pick **Ollama (local)** to run models on your own computer: no API key, no cost, and your resume never leaves the machine. Answers are slower than cloud models and depend on your hardware.

1. Install [Ollama](https://ollama.com/download) and download a model, e.g. `ollama pull llama3.2`.
2. Ollama blocks requests from browser extensions by default. Quit it and start it with `OLLAMA_ORIGINS` set to the extension's origin, for example `OLLAMA_ORIGINS=chrome-extension://<extension id> ollama serve` (the id is on `chrome://extensions`). **Test Connection** shows the exact command, including the macOS `launchctl` variant for the Ollama app.
3. In **AI Settings**, choose **Ollama (local)**. Chrome asks once for access to `localhost`; allow it. The API key field disappears.
4. Click **↻** to list your installed models, pick one, then **Test Connection** and **Save Settings**.

If something's wrong, the error says what to do: Ollama isn't running, the model isn't installed (`ollama pull <model>`), or `OLLAMA_ORIGINS` isn't set.

### AI Usage and Daily Budget

**AI Settings → AI usage and budget** shows today's AI spend, broken down by action (Analyze, AutoFill, Cover Letter, …), against a daily limit of **$5.00** by default. Once the limit is reached, AI actions stop with "Daily AI budget reached" until midnight, or until you raise the limit. Costs are estimated from token counts and a built-in price table for Anthropic, OpenAI and Gemini models. Calls to other providers, and to Ollama, count their tokens at $0.

### Debug Log

**AI Settings → Debug log → Export debug log** downloads a JSON file of recent errors and AI-call summaries (action, provider, model, token counts, cost) for bug reports. It doesn't record prompts or replies, and API keys, email addresses, phone numbers and personal fields are removed before anything is written. **Clear** empties it. It stays on your device unless you share the file.

### Getting a Free Key (Cerebras Example)

1. Go to [cloud.cerebras.ai](https://cloud.cerebras.ai) and sign up
2. Go to **API Keys** in the dashboard
3. Click **Create API Key** and copy it (starts with `csk-...`)
4. Paste it into AutoJobMatch's **AI Settings** tab — done

The same flow applies to every provider: sign up → find API Keys → create → paste into the extension.

---

## Getting Started

### 1. Install and Open

Build and load the extension from source (see [Installation](#installation-developer--local-build)). The web app opens at **Onboarding**; follow it to add your resumes, confirm facts and set preferences. On any job page, click the toolbar icon to open the panel.

### 2. Configure AI

Go to **AI Settings**, select a provider, paste your API key, pick a model, and click **Test Connection**. Click **Save Settings**. To use local models instead, see [Ollama](#ollama-local-models).

### 3. Upload Your Resume

The panel's features read the classic resume slots. Go to **Profile** on the classic profile page, select a slot (Resume 1, 2, or 3), and drag & drop your PDF or DOCX. The AI parses it into a structured profile — name, contact info, summary, skills, experience, education, projects, and certifications — all editable. The profile autosaves as you type.

### 4. Pre-fill Q&A (Optional but Recommended)

Go to **Q&A Answers** and click **Load Common US Job Application Questions** to load the standard questions: work authorization, salary, availability, EEO fields, and more. Click **Suggest answers from my data** to fill what your resume can answer, review the suggestions, then answer the sensitive questions yourself.

### 5. Analyze a Job

Navigate to any job posting, click the **toolbar icon** to open the panel, and click **Analyze Job**. Your match score, insights, skill gaps, ATS keywords, and recommendations are ready in seconds.

### 6. Apply

- Use **AutoFill Application** to complete the form from your profile, sensitive answers and Q&A answers
- Generate a **Cover Letter** tailored to the role
- **Improve Resume Bullets** and download a **Tailored Resume** with missing skills added
- Click **Mark as Applied** to log the application

---

## Privacy

- Your resume, answers, job history, found jobs and API keys are stored **locally** in the extension's IndexedDB databases. Web pages and the scripts the extension runs on job pages can't read them. Nothing about you is sent to any server other than the AI provider you configured.
- All AI analysis happens via direct API calls from your browser to your chosen provider. That includes your LinkedIn profile text, if you import it. With Ollama, AI calls go to `localhost` and nothing leaves your computer.
- Parsing a resume sends its text to your AI provider. Reading job postings for scores sends the posting's title, company, location and text, and nothing about you; jobs your filters remove are never sent. Skill suggestions send your confirmed facts (job titles and dates but not employers, achievements, skills, projects, degrees, certifications) and the skills you said no to. An achievement is sent as written, so a company it names goes too. Coach questions send the facts being asked about. Sensitive answers and preferences are never sent to an AI.
- AI usage records (token counts and estimated cost per action and per job page) and the debug log stay on your device.
- Watching a job board means reading its public job listings from `boards-api.greenhouse.io`, `api.lever.co` or `api.ashbyhq.com`. The request names only the board, without cookies.
- The H1B / PERM lookup sends only the employer's name to a lookup service run by the upstream JobMatchAI project. Nothing about you is sent.
- No analytics, no tracking, no data collection of any kind.

Full privacy policy: [`docs/privacy-policy.html`](./docs/privacy-policy.html)

---

## Installation (Developer / Local Build)

1. Clone the repository:
   ```bash
   git clone https://github.com/somebanditgirl/AutoJobMatch.git
   ```
2. Install dependencies and build (Node 22 or later):
   ```bash
   npm install
   npm run build
   ```
3. Open Chrome and go to `chrome://extensions`
4. Enable **Developer mode** (toggle in the top-right)
5. Click **Load unpacked** and select the `.output/chrome-mv3` folder (not the repo root)
6. Pin the extension from the puzzle icon in the Chrome toolbar

After changing code, run `npm run build` again and click the reload icon on the extension's card. `npm run check` runs the typecheck, lint, tests and build.

---

## Project Structure

The code is mid-migration from the inherited plain-JS files into a typed `src/` tree; new code goes in `src/`.

```
AutoJobMatch/
├── AGENTS.md                # Rules for contributors and coding agents
├── PROJECT_PLAN.md          # Roadmap and phases
├── wxt.config.ts            # Build config; generates the MV3 manifest
├── src/
│   ├── entrypoints/         # WXT entrypoints (background.ts wraps the legacy worker; app/ is the web app page)
│   ├── background/          # Message routing, secrets store, LLM router and usage, debug log, script injection, LinkedIn import, profile, preferences, coach, discovery, scoring and fill-plan services
│   ├── content/             # Page-side fill engine (built as fill.js): field detection, labels, value setters
│   ├── core/                # Pure logic: LLM tasks, prompts, schemas, wire formats, pricing, Ollama; profile facts, merge and skill inference; preferences; interview questions; Q&A suggestions; job-site and source policy; job connectors, dedupe and pacing; filters and the scoring rubric; the field dictionary and fill resolver; HTML-to-text
│   ├── ui/                  # The web app (Preact): shell, routes, Profile, Preferences, Onboarding, Profile coach, Jobs; design tokens
│   ├── storage/             # IndexedDB wrapper, versioned records, repos, migrations from chrome.storage.local
│   └── shared/              # Message schemas, logger and redaction shared across contexts
├── background.js            # Legacy service worker: message handlers, caching
├── content.js               # Side panel UI, job scraping, autofill review, notes, badges
├── aiService.js             # AI providers (11, incl. Ollama), prompts, model listing
├── lib/                     # Small helpers shared by the content scripts and tests
├── profile.html / profile.js # Classic profile page: resume slots, Q&A, Applied Jobs, Stats, AI Settings
├── styles.css               # Content script base styles
├── icons/                   # Extension icons (16, 48, 128px)
├── libs/                    # Vendored pdf.js, mammoth.js, JSZip, jsPDF
├── scripts/                 # CI helpers
├── tests/                   # Vitest unit tests
├── docs/                    # Privacy policy and manual smoke test
└── screenshots/             # README images
```

---

## Contributing

AutoJobMatch is free and open source — built to help job seekers spend less time on repetitive tasks and more time landing the right role. Contributions are welcome.

1. Fork the repo and read [`AGENTS.md`](./AGENTS.md) (the hard rules apply to people too)
2. Create a branch from `main`, e.g. `git switch -c feat/my-improvement` (`feat`, `fix`, `docs`, …)
3. Run `npm run check` (typecheck, lint, tests, build), then open a pull request against `main`

Have an idea but not sure where to start? Open an [issue](https://github.com/somebanditgirl/AutoJobMatch/issues).

---

## License

MIT. AutoJobMatch is derived from [JobMatchAI](https://github.com/wadekarg/JobMatchAI) by [wadekarg](https://github.com/wadekarg), which is published under the MIT License. The upstream project's copyright and license notice apply to the code inherited from it.
