# AutoJobMatch — Smoke Test Checklist

Run after each refactor batch. ~5 minutes. Stop at the first failure and revert
the batch (`git revert <sha>`) — every batch is one commit, easy to roll back.

## Prereqs
- `npm run build`, then load unpacked from `chrome://extensions` (Developer mode on),
  selecting `.output/chrome-mv3`
- One resume slot already populated and one valid AI provider key configured

## Steps

1. **Extension loads** — open `chrome://extensions`. AutoJobMatch shows no errors.
2. **Panel opens** — visit a LinkedIn job posting. Nothing from the
   extension is on the page yet. Click the toolbar icon: the panel opens and
   the ★ button appears, no console errors. Click the icon again: the panel
   closes.
3. **Analyze** — click **Analyze Job**. Score appears within 30 s.
   Matching skills + missing skills + recommendations all render.
4. **Re-analyze** — click **Re-Analyze**. New score replaces the old one.
5. **Notes save** — type into Notes, switch tabs, come back. Notes persist.
6. **Tailor** — after Analyze, the panel shows **Tailor resume & cover
   letter** (and no Cover Letter, Improve Resume Bullets or Generate
   Tailored Resume buttons). Click it: the web app opens on Review for this
   job.
7. **Tailor on a new page** — on a job page that isn't in Jobs yet, Analyze
   and click Tailor: the job is now in **Jobs** (manual) and Review opens
   for it. Click Tailor again on the same page: the same job opens, with no
   duplicate in Jobs.
8. **Tailor without a title** — on a page where the panel finds no job
   title, Tailor opens Review's list and the panel says the page couldn't
   be added.
9. **AutoFill** — open a Greenhouse job application form (any company on
   `*.greenhouse.io`). Open the panel (toolbar icon, unless Greenhouse is on
   under Job sites) and click **AutoFill Application**. The review lists
   name, email, phone and links tagged "Profile"; EEO questions tagged
   "Preferences" with "Decline to self-identify" (unless you set them);
   the resume upload under "needs you". Work authorization and sponsorship
   show "needs you" until you answer them in Preferences → Sensitive
   answers; answer them, run AutoFill again, and they fill from Preferences.
   With the service worker console open, no sensitive question appears in
   the AutoFill AI request. Apply: fields fill, including React-Select
   dropdowns. No answer text (gender / salary / etc.) leaks into DevTools
   console. Open questions answered by AI are tagged "AI, checked against
   your confirmed facts"; a "How many years of experience with X?" question
   is tagged "Profile" and matches the dates of your confirmed roles that
   mention X. In AI Settings → usage, the call shows as "AutoFill answers".
10. **Mark Applied** — click. Open Profile → Applied tab. Job appears.
11. **SPA navigation** — on LinkedIn, click another job posting in the list.
    Panel resets. New job's title/company/location render. Click Analyze.
    No "wrong job's analysis" flash.
12. **Saved jobs** — bookmark a job. Open the panel's Saved tab. Job appears;
    its ✕ removes it.
13. **Resume slot switch** — switch from Resume 1 to Resume 2 in the panel.
    Click Analyze again. Score updates with the new resume's profile.
14. **Cross-site** — visit a non-job page (e.g. github.com). Open DevTools
    console. Confirm no `[AutoJobMatch]` logs leak, and that the console's
    context dropdown has no AutoJobMatch content-script context: nothing is
    injected until you click the toolbar icon.
15. **Settings survive an upgrade** — with an API key saved in v1.0.7 (or an
    earlier build of this repo), load the new build. In Profile → AI
    Settings, the key field is empty and its placeholder reads "Saved key
    …abcd" (the key's last four characters); Analyze still works. In the
    service worker's DevTools console,
    `await chrome.storage.local.get('aiSettings')` returns `{}` (keys now
    live in the service-worker-only secrets store). Save without typing a
    key: the key is kept. Switch provider: the field stays empty and shows
    that provider's hint, if any. **↻** refreshes models with the saved key.
    In the settings page's console,
    `await chrome.runtime.sendMessage({type: 'GET_SETTINGS'})` shows
    `keyHints`, never a key.
16. **Content scripts can't read settings** — on any job page, click the
    toolbar icon, open DevTools,
    pick the extension's content-script context in the console's context
    dropdown, and run `await chrome.runtime.sendMessage({type: 'GET_SETTINGS'})`.
    It returns `success: false` with "not allowed from a web page".
17. **Job-site opt-in** — Profile → AI Settings → Job sites: turn on
    Greenhouse and accept Chrome's prompt. Open a `*.greenhouse.io` job page:
    the ★ button appears without clicking the toolbar icon. Turn Greenhouse
    off, reload: it no longer appears.
18. **Q&A suggestions** — with a resume uploaded and an API key set, open
    Q&A, load the common questions, and click **Suggest answers from my
    data**. Name, contact and link questions show "From Resume …"
    suggestions; some free-text questions may show "AI suggestion …". Work
    authorization, salary, demographics, background and relocation questions
    show nothing. Before accepting, run AutoFill on a form: suggested values
    are not used. Accept all, save, and AutoFill uses them.
19. **Panel mouse-wheel scroll** — open the panel on a long job page (Workday
    and LinkedIn are good tests) and analyze a job so the panel overflows.
    With the pointer over the panel, the wheel and trackpad scroll the panel
    up and down; the page behind it does not move, even at the panel's top
    or bottom. Over the AutoFill review list, the inner box
    scrolls first, then the panel. Ctrl+wheel still zooms the page.
20. **LinkedIn import** — signed in to LinkedIn in this browser, open
    Profile → LinkedIn Profile → **Import from LinkedIn** and accept
    Chrome's linkedin.com prompt. A background tab opens and closes on its
    own; within about a minute the card shows your name and counts. Click
    **Load into resume slot** on an empty slot: it fills and is renamed
    "LinkedIn". Q&A suggestions now list LinkedIn as a source; untick
    **Use for Q&A suggestions** and they don't. Sign out of LinkedIn and
    import again: it fails with "Sign in to LinkedIn…" and leaves no tab.
21. **Your data survives the upgrade to IndexedDB** — on a browser that has
    used an earlier build (resumes in slots, Q&A answers, applied and saved
    jobs, notes on a job, an analyzed job), load this build and reload it on
    `chrome://extensions`. Everything is still there: Profile (all three
    slots and names), Q&A, Applied, Stats, the Notes box and the Analyze
    result on that job (no new AI call), and the panel's slot switcher. In
    the service worker console, `Object.keys(await chrome.storage.local.get(null))`
    lists only `jm_theme` / `jm_visaOpen`.
22. **Pages can't reach other pages' data** — on job page A, write a note.
    Open job page B: its Notes box is empty. In B's content-script console,
    `await chrome.runtime.sendMessage({type: 'GET_JOB_NOTES', url: '<A's URL>'})`
    returns B's (empty) note: the URL is ignored. `GET_RESUME_SLOTS` returns
    "not allowed from a web page".
23. **Debug log** — with a wrong API key saved, click **Test connection**
    (it fails). AI Settings → Debug log → **Export debug log** downloads
    `autojobmatch-debug-log-<date>.json` with a "handler failed" entry.
    Search the file for your key, email, phone and name: none appear.
    **Clear** empties it (export again: no entries).
24. **LLM router** — with a valid key, run Test connection, Analyze, AutoFill,
    **Tailor resume** and **Write cover letter** on Review, and **Suggest
    answers** on the Q&A tab. Each works as before. Export the
    debug log: there is one `llm call` entry per call with `task` (e.g.
    `analyze_job@3`), `provider`, `model`, `mode`, `requests`,
    `inputTokens` and `outputTokens`, and no prompt or reply text. Repeat
    Test connection and Analyze with another provider (e.g. OpenAI or Groq).
25. **AI usage and budget** — after a few AI actions, Settings → **AI usage
    and budget** shows today's spend against $5.00, with a row per action
    type. Set the limit to $0.10 and save; once spend passes it, the next AI
    action fails with "Daily AI budget reached…" and the provider's dashboard
    shows no new request. Set it back to 5. With a provider that has no known
    price (e.g. Groq), calls show "at an unknown price" and cost $0.
26. **Ollama (local models)** — install Ollama and pull a small model
    (`ollama pull llama3.2`). In AI Settings pick **Ollama (local)**: Chrome
    asks for access to localhost (allow it), and the API key field disappears.
    Start Ollama normally and click **Test Connection**: it fails with steps
    to set `OLLAMA_ORIGINS` to this extension's origin. Restart Ollama with
    that set: ↻ lists your installed models, Test Connection succeeds, and
    Analyze works on a job page (slower than a cloud model). The usage card
    counts the calls at $0. Stop Ollama: Test Connection says it can't reach it.
27. **Delete resume** — with two resumes in slots (upload a DOCX to the
    second), select the first and click **Delete resume**, then confirm.
    The slot shows its default name with no ● and the page switches to the
    other resume; Analyze still works with it. Delete
    that one too: the form is blank and the upload prompt is back. Q&A
    answers, applied and saved jobs are unchanged. Cancel at the prompt
    changes nothing.
28. **Analyze reads the active slot** — with different resumes in Resume 1
    and Resume 2, switch slots in the panel and click **Re-Analyze** each
    time: the strengths and gaps follow the active resume.
29. **Web app shell** — right-click the toolbar icon → **Options**: the web
    app opens in a full tab at Profile. The sidebar lists six sections
    (Onboarding, Profile, Profile coach, Preferences, Jobs, Review) and,
    below them, a **Classic profile page** link that opens `profile.html`.
    Click a few: the heading, the highlighted nav item and the tab title
    follow, and Back/Forward move between them. Jobs and Review open their
    pages. Type `#/nope` or `#/inbox` in the address bar:
    "Page not found". Switch the theme to Dark, then open the classic
    profile page (its header also links to the web app): it is Dark too.
    Change it there and the web app tab follows without a reload.
    Keyboard: Tab from the top reaches "Skip to content" first.
30. **Profile import (P2.2)** — with resumes in two or more classic slots,
    reload the extension. In DevTools for the service worker → Application
    → IndexedDB → `autojobmatch-data`: `resumes` has one `legacy-slot-N`
    entry per filled slot (the active slot has `isDefault: true`), and
    `claims` has their roles, achievements, skills and so on, all
    `proposed`. The `kv` store has `profileLegacyImport`. Reload again:
    nothing is duplicated. The classic profile page and the in-page panel
    still work as before. Uploading a new resume on the classic page still
    parses it into the form (the parse prompt is now version 2).
31. **Web app Profile (P2.2)** — open the web app at Profile. Your
    imported resumes are listed (the active classic slot marked Default).
    Facts shows "To review" first. Confirm a skill: it moves to Confirmed
    and the counts update. Reject one, then Undo. Add a PDF, then a DOCX,
    then a TXT resume: each reports how many facts were new, already known
    and conflicting, and appears in the list (a DOCX has no "no DOCX
    template" note). Upload a .doc or a scanned PDF: a clear error, nothing
    added. Add a resume that gives different dates for a role you already
    have: "Settle 1 conflict" appears; pick an answer and it closes. Edit a
    resume's label and role tracks; make another one Default; Remove one
    and check that facts you confirmed from it stay. With no AI key set,
    adding a resume shows the "No API key" message.
32. **Edit facts and re-upload (P2.2)** — on Profile, Edit a role's dates
    and Save: it shows Confirmed and "edited by you". Add a skill by hand:
    it appears under Skills, Confirmed, "added by you". On a resume, click
    **Upload new version** and pick an edited copy of the same file (change
    one role's dates, drop a skill, add a skill): the diff shows the new,
    changed, removed and unchanged counts before anything is saved. Cancel:
    nothing changed. Do it again and **Apply**: the facts match the diff,
    a skill you had confirmed and the new version dropped is still there,
    and a confirmed role whose dates changed shows up under "Settle
    conflicts". Reload the extension between preview and Apply: Apply
    still works (the preview survives a worker restart).
33. **Preferences and onboarding (P2.3, P2.4)** — install the unpacked
    build fresh (remove it first, or use a new Chrome profile): the web app
    opens at Onboarding, step 1. Reloading the extension later does not
    open it again. Add a resume (Continue stays disabled until you do),
    confirm a fact, fill Preferences (a title suggested from a confirmed
    role can be added with one click), answer Sensitive answers, set the
    AI budget: "You're set up". Close the tab mid-way and reopen
    Onboarding: it resumes at the same step, with finished steps ticked.
    On Preferences, the EEO answers start at "Decline to self-identify"
    and sponsorship, relocation and criminal history start unanswered;
    save, reload: the values stick. A target below the floor won't save.
    The budget set in onboarding shows on the classic AI settings tab.
34. **Profile coach (P2.5, P2.6)** — with an AI key set and onboarding
    finished, open **Profile coach**. "Ask me about my facts" adds a
    question for each confirmed job with no achievements and each
    achievement without a number; answer one: a new "To review" fact
    appears under that job on Profile, marked "from your answer in
    Profile coach". Skip one: it doesn't come back. Click "Suggest skills
    now": cards show a skill, its tier, a % and the facts it's based on;
    none repeats a skill you already have. Say **No** to one, suggest
    again: it never returns. Say **Yes** to one: it shows as Confirmed on
    Profile. On Profile the remaining suggestions have a dashed outline
    and a "Why?" with the evidence. Move the slider to 20% and save:
    "Often used with your stack" and "Typical for your roles" cards
    disappear at once. Set it to 0%: every suggestion goes. Remove the
    AI key: "Suggest skills now" is disabled and the page says an AI
    provider is needed; "Ask me about my facts" still works (fixed
    wording).
35. **Job boards and discovery (P3.1–P3.3)** — open **Jobs**. Paste
    `https://jobs.lever.co/leverdemo` (company name "Lever demo") and
    **Add board**: Chrome asks to read `api.lever.co`. Allow: "Added …:
    N open jobs", and the jobs list fills, newest first, each title
    linking to its posting. Add a Greenhouse board (for example
    `https://boards.greenhouse.io/gitlab`) and an Ashby one
    (`https://jobs.ashbyhq.com/ashby`): each asks for its own API host
    only, and Greenhouse job pages don't start showing the panel by
    themselves. Deny the prompt for one: nothing is added. Add
    `https://jobs.lever.co/no-such-board-xyz`: it's listed with "Board not
    found". **Turn off** a board, **Check all now**: it isn't checked.
    Remove a board: its jobs go. In the service worker's DevTools →
    Application → Storage, `chrome.alarms.getAll()` in the console lists
    `discovery` (360 min) and `coach` (1440 min). Restart Chrome after
    more than 6 hours (or clear `discoveryState` in IndexedDB `kv`): the
    boards are checked once at startup. On any job page, open the panel,
    analyze, and **Save**: the job appears in Jobs as "Saved from the
    panel".
36. **Filters and scores (P3.4–P3.5)** — with an AI provider set and a
    board added, open **Preferences**: add a target title, pick a
    seniority, add "clearance" as a dealbreaker, and set **Shortlist jobs
    scoring at least** to 60. Save, open **Jobs**: the tabs show
    Shortlist, Below threshold and Filtered out with counts. Jobs
    mentioning "clearance" are under Filtered out with that reason. Each
    scored job has a score and **Why N** with the criteria, the
    percentages and their reasons (criteria with nothing to go on say "not
    counted"). Right after adding a board, postings are read (the page
    says how many are waiting) and scores gain the skills criteria. In AI
    Settings → usage, `extract_job` calls appear; none for filtered jobs.
    Change a preference: scores change at once, with no new AI calls.
    Remove the AI key: the page says AI isn't set up, and scores leave
    out skills. On any job page, **Analyze** in the panel: the score
    circle lists its reasons under it, and the matching and missing
    skills come from your profile.
37. **ATS forms, errors and blockers (P4.3, P4.5)** — run AutoFill on a
    live Greenhouse, Lever and Ashby application (don't submit). The
    review header names the system ("Greenhouse · N to fill"). On
    Greenhouse, the phone-country picker and any job-search box on the
    page are not listed. Each form's CAPTCHA shows as an ℹ note (invisible
    CAPTCHA), not a blocker. Clear a required field the fill set (e.g.
    email), type an invalid email, and Apply only that row: the panel
    lists the form's own error message under the field's label. Open a
    Workday or iCIMS sign-in page and run AutoFill: the panel says to
    sign in yourself and fills nothing. On a create-account page it says
    to create the account. With Preferences → Sensitive answers empty, a
    form with a required sponsorship question shows "⛔ Needs you" naming
    it. Nothing on the page (CAPTCHA, sign-in) is clicked or changed by
    the probes.
38. **Learning from applications** — on a Greenhouse or Lever application
    test page (or any form where the panel is open), type an answer to an
    open question (e.g. "How did you hear about us?"), a salary and a
    consent checkbox, then click **Mark applied** (don't submit a real
    application). Open Q&A: the open question shows "You answered this way
    in your application on …" under a new **Learned** entry; salary and the
    checkbox are not there. AutoFill doesn't use it until you accept and
    save. Change an answer AutoFill filled from Q&A and click Mark applied
    again: the existing entry offers **Use this instead**. With the Q&A tab
    open in another tab and no unsaved edits, switch back: the suggestion
    shows without reloading. Untick **Learn from applications I fill in
    myself** and repeat: nothing is added.

39. **Review, files and Mark applied (P5.3, P5.5)** — with an AI provider
    set and at least one confirmed role, open **Jobs** and click
    **Review** on a Greenhouse, Lever or Ashby job. Click **Tailor
    resume**: lines appear under Summary and Experience, each with
    **Sources** listing confirmed facts; dates read "Jan 2021 – Present"
    style throughout. If the AI suggested skills, they're listed unticked;
    tick one. Click **Download DOCX** and **Download PDF**: both open in a
    word processor or viewer, one column, contact details at the top, the
    ticked skill under Skills. Click **Write cover letter**, then download
    both formats. Click **Open and fill**: the application page opens and
    the panel's AutoFill review list appears; apply, attach the downloaded
    files, but don't submit a real application (use Mark applied in the
    panel instead). Back in Review, reload: **Applied** shows the resume
    and letter versions and "What you submitted" lists the form's values;
    the ticked skill is now confirmed on Profile. On a LinkedIn job, Open
    and fill only opens the page.
40. **Prompt checks (P5.4)** — `npm test` runs the injection suite
    (`tests/unit/promptInjection.test.ts`), one case per AI task. In the
    extension: Analyze still shows recommendations, strengths, gaps and
    keywords; **Suggest answers** on the Q&A tab still suggests answers for
    open questions, including ones under **Learned**; Tailor resume and
    Write cover letter on Review still work. AI usage shows older panel rows
    (cover letters, bullet rewrites, custom bullets) marked "retired".

## Per-site sanity checks (do at least one of each per batch)

| Site | Smoke check |
|---|---|
| LinkedIn | Analyze + Tailor (Review opens) + Mark Applied |
| Indeed | Analyze + Score |
| Greenhouse | AutoFill + Score |
| Lever | AutoFill + Score |
| Workday | AutoFill (often the trickiest) |

If any step fails: capture the console error, note which step, then
`git revert <sha>` and tell me what broke.
