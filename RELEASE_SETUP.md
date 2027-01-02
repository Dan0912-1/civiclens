# CapitolKey iOS release automation: one-time setup

This lets you (or Grok Bot, with your OK) ship a new iPhone/iPad build by running one
GitHub Actions workflow instead of doing it by hand in Xcode.

**What it does:** builds the web app, copies it into the Capacitor iOS project, signs the
app, and uploads it to TestFlight. If you pick `app_store`, it also submits the build for
App Store review, and the update goes live by itself once Apple approves it (unless you set
`release_mode = manual`).

**What it does not do:** it cannot skip Apple review, and it never commits to your repo.

## What these files are

| File | Purpose |
| --- | --- |
| `.github/workflows/ios-release.yml` | The manual "iOS Release" workflow |
| `ios/App/fastlane/Fastfile` | Build + sign + upload steps |
| `ios/App/fastlane/Appfile` | Bundle ID + team ID (no secrets) |
| `ios/App/Gemfile` (+ `Gemfile.lock`) | Pins fastlane |

Nothing is active until these files are committed to the `main` branch of
`Dan0912-1/civiclens`. A `workflow_dispatch` workflow only shows up in the Actions tab once
it exists on the default branch.

## One-time checklist

### 1. Create an App Store Connect API key (Kelly's account)

The app's seller is **Kelly Jacius** (Team ID `S6AS72Z2CF`), so the key must be created from
that App Store Connect team. Only the **Account Holder or an Admin** can create keys. If that
is Kelly, she needs to do this step.

1. Sign in at <https://appstoreconnect.apple.com> -> **Users and Access** -> **Integrations**
   -> **App Store Connect API** -> **Team Keys**. (Request access first if prompted.)
2. Click **+**, name it `GitHub iOS Release`, and set the access role:
   - **Admin** is the safest choice for signing. Automatic signing in CI creates and uses
     *cloud-managed* certificates and profiles, and Apple only lets Admin keys (and sometimes
     App Manager keys) do that. If you try **App Manager** first and the build fails with a
     cloud-signing / permission error, make a new Admin key instead.
3. **Download the `.p8` file right away.** Apple only lets you download it once.
4. Write down:
   - **Issuer ID** (a UUID at the top of the Keys page)
   - **Key ID** (10 characters, in the key's row)
5. Keep the `.p8` private. Never email it, put it in the repo, or paste it in chat.

### 2. Allow cloud-managed signing

Automatic signing from CI uses Apple's "cloud signing". Make sure it hasn't been blocked:
- The Apple Developer account membership is active.
- The team does not already have the maximum number of **Distribution** certificates
  (limit is 3). If it does, revoke one you don't use at
  <https://developer.apple.com/account/resources/certificates/list>. Do not revoke the one
  your Mac currently uses if you still release from Xcode.
- At least one **iPhone/iPad is registered** under Devices
  (<https://developer.apple.com/account/resources/devices/list>). Automatic signing creates a
  development profile first, and Apple refuses to if the team has no devices.

### 3. Add the GitHub repository secrets

Repo -> **Settings** -> **Secrets and variables** -> **Actions** -> **New repository secret**.
Create each of these names exactly:

**Required (App Store Connect):**

| Secret | Value |
| --- | --- |
| `APP_STORE_CONNECT_ISSUER_ID` | Issuer ID (UUID) |
| `APP_STORE_CONNECT_KEY_ID` | Key ID (10 chars) |
| `APP_STORE_CONNECT_API_KEY` | The **entire raw contents** of `AuthKey_XXXXXXXXXX.p8`, including the `-----BEGIN PRIVATE KEY-----` and `-----END PRIVATE KEY-----` lines. Not base64. |

**Required (web build baked into the app):**

| Secret | Value |
| --- | --- |
| `VITE_API_BASE_URL` | The backend URL the app must call, with no trailing slash. The iOS app has no Vercel rewrites, so it needs a full address: `https://capitolkey.org` (Vercel forwards its `/api` to the backend) or the Railway URL. Both are allowed by `connect-src` in `index.html`; a host that is not listed there is blocked in the app. |
| `VITE_SUPABASE_URL` | Same value as in Vercel |
| `VITE_SUPABASE_ANON_KEY` | Same value as in Vercel (the public anon key, not the service key) |

**Optional (leave unset to use code defaults; copy from Vercel if the website uses them):**

| Secret | Notes |
| --- | --- |
| `VITE_SENTRY_DSN` | Error tracking in the app. Without it, Sentry is off. |
| `VITE_POSTHOG_KEY` | PostHog is off in the native app anyway; leave unset. |
| `VITE_POSTHOG_HOST` | Only if you override PostHog's host. |
| `VITE_GA_MEASUREMENT_ID` | Defaults to the ID hardcoded in `src/lib/analytics.js`. |

Do **not** add `SUPABASE_SERVICE_KEY` or any other backend key. None are needed or wanted
in an app that ships to users' phones. `VITE_*` values are embedded in the app bundle.

### 4. Commit the files (needs your go-ahead)

Copy the four paths above into the repo and commit them to `main` (or open a PR and merge).
Grok Bot can do this with the `gh` CLI **only after you say yes**.

### 5. Do a TestFlight-only dry run first

Run the workflow with `destination = testflight` and check the build appears in
App Store Connect -> TestFlight. Don't submit to review until this works end to end.

## How to run a release

1. GitHub -> **Actions** -> **iOS Release** -> **Run workflow** (or
   `gh workflow run ios-release.yml -f marketing_version=1.2.1 -f build_number=auto -f destination=testflight`).
2. Fill in:
   - **marketing_version**: the public version, e.g. `1.2.1`. Must be higher than the last
     version released on the App Store. The repo is at 1.2.0, so a new release after that one
     needs a higher number.
   - **build_number**: a whole number, or `auto` (default) to use the latest TestFlight build
     for that version + 1. A build number can never be reused for the same version.
   - **destination**: `testflight` (upload only) or `app_store` (upload and submit for review).
   - **release_mode**: `auto` (default) or `manual`. Only matters when submitting for review.
   - **whats_new**: release notes. Required for `app_store`.
3. Wait. Typical time: 15-30 minutes (longer for `app_store` because it waits for Apple to
   process the build). The run's Summary tab shows the result. Apple emails you when
   processing finishes or if something is wrong.
4. For `app_store`: Apple reviews it (usually 24-48 hours). After approval it goes live
   automatically. With `release_mode = manual`, press **Release this version** in App Store
   Connect (or run the workflow with `destination = release` and that version and build number).
5. The workflow does not commit anything. To keep the repo in step, download the
   `version-bump.patch` artifact and apply/commit it (`git apply version-bump.patch`).

Downloads: the signed `.ipa` and build logs are attached to every run as artifacts
(IPA kept 30 days, logs 14 days).

## Cost

Standard `macos` runners are **free and unlimited for public repositories**. `civiclens` is
public today. If you ever make it private, a macOS runner costs about **$0.062 per minute**
(a release is roughly 15-30 minutes, about $1-2) and draws from your free monthly allowance first.

## App Review reminders

- Every binary goes through App Review. TestFlight external testing may need a one-time Beta
  App Review.
- Keep bundling the web build in the app (as it is now). Do not switch the app to load the
  live website (`server.url`): Apple Guideline 4.2 rejects apps that are just a web wrapper.
- `deliver` only sends the "What's New" text. App description, screenshots, keywords, age
  rating and the App Review contact info are reused from what's already in App Store Connect.
  (Heads-up: `STORE_METADATA.md` says age rating 13+, the live listing says 4+. Align them.)
- Export compliance is answered "no non-exempt encryption", matching
  `ITSAppUsesNonExemptEncryption = false` in `Info.plist`.

## Troubleshooting

| Error you see | What it means / fix |
| --- | --- |
| `Required secret ... is not set` | Add the missing secret (names above). Names are case-sensitive. |
| `Authentication credentials are missing or invalid` / `401` | Wrong Issuer ID, Key ID, or key contents. Re-copy all three. The `.p8` must include the BEGIN/END lines. |
| `Provisioning profile ... doesn't include signing certificate` / `No signing certificate "iOS Distribution" found` | Cloud signing couldn't make or use a distribution cert. Use an **Admin** key, and check you aren't at the 3-certificate Distribution limit (revoke an unused one). |
| `You are not allowed to perform this action` / `Cloud signing permission error` | The API key role is too low. Create a new key with **Admin**. |
| `Your team has no devices from which to generate a provisioning profile` | Register at least one iPhone/iPad in the developer portal (Certificates, Identifiers & Profiles -> Devices). |
| `No profiles for 'com.danieljacius.capitolkey' were found` | Bundle ID isn't on the team behind the key, or the key belongs to a different team. Confirm Team `S6AS72Z2CF` and the bundle ID in the developer portal. |
| `Communication with Apple failed: Your team has no devices` / `Maximum number of certificates generated` | Same as above: revoke an unused Development or Distribution certificate. |
| `The bundle version must be higher than the previously uploaded version` / `redundant binary upload` | Build number already used for this version. Use `auto` or a higher number. |
| `The provided entity includes an attribute with a value that has already been used` (version) | A version `X.Y.Z` is already live or in review. Pick a higher `marketing_version`. |
| `Invalid Pre-Release Train. The train version is closed` | That marketing version has already been released. Use a higher one. |
| `Unsupported SDK` / `must be built with Xcode 26` | Apple raised the minimum. Bump `XCODE_VERSION` in the workflow to a newer Xcode that exists on the runner (see the `actions/runner-images` macOS README). |
| `Could not find scheme "App"` / `The workspace/project does not contain a scheme` | The repo has no committed shared scheme. Open `ios/App/App.xcodeproj` in Xcode once, Product -> Scheme -> Manage Schemes, tick **Shared**, and commit `ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme`. |
| `Missing package product 'CapApp-SPM'` / `local package ... node_modules ... not found` | `npm ci` or `npm run cap:sync` didn't run, or failed. Check those earlier steps. |
| `Missing compliance` / export compliance error on submit | Info.plist key is missing or the build was already marked. Re-run; the lane also sends the answer. |
| Build is in TestFlight but "What to Test" is empty | Expected for `testflight` runs (the lane doesn't wait for processing). Add it in App Store Connect, or use `app_store`, which waits. |
| Submission fails on "What's New" / localization `en-US` | The app's primary language in App Store Connect isn't English (U.S.). Change `release_notes: { "en-US" => ... }` in the Fastfile to the right locale. |
| Submit fails: "version is not in an editable state" | An earlier version is still in review. Wait, or cancel that review in App Store Connect. |
| Run "waiting for a runner" for a long time | macOS runners can queue in busy periods. It will start; don't cancel (concurrency queues a second run rather than cancelling the first). |

## Rolling back / turning it off

Delete (or disable) the workflow in the Actions tab, and delete the API key in App Store
Connect -> Integrations -> Team Keys. A leaked or retired key stops working immediately.
