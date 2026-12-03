# Phase 4e fixes screenshots

Before and after for the Phase 4e follow-up fixes: the profile wizard (/profile) and the native first-launch welcome. Shown at 390×844 and 1280×900, plus 360×740 for the two pinned-bar fixes. These are local production builds of main (d703dac) and this branch. Supabase auth and the profile table are mocked in the browser: a signed-in student whose profile read returns HTTP 500. The welcome screen is shown on the web by stubbing the native bridge. Phone shots show the viewport, so the pinned bar is in place. 1280 shots are the full page.

**Step 1, signed out: "Sign in or create account"** (before: under the card, behind the pinned bar; after: in step 1, above the fields)

![Step 1 signed out before 390](step1-before-390.jpg) ![Step 1 signed out after 390](step1-after-390.jpg)

![Step 1 signed out before 360](step1-before-360.jpg) ![Step 1 signed out after 360](step1-after-360.jpg)

![Step 1 signed out before 1280](step1-before-1280.jpg) ![Step 1 signed out after 1280](step1-after-1280.jpg)

**Under 13, after Next** (before: the age is blanked and disabled, and the notice's last line is behind the bar; after: the age stays, read-only, and the whole notice clears the bar)

![COPPA notice before 390](coppa-before-390.jpg) ![COPPA notice after 390](coppa-after-390.jpg)

![COPPA notice before 360](coppa-before-360.jpg) ![COPPA notice after 360](coppa-after-360.jpg)

![COPPA notice before 1280](coppa-before-1280.jpg) ![COPPA notice after 1280](coppa-after-1280.jpg)

**Signed in, the saved profile can't be read** (before: an empty form, as if there were no profile; after: an error with Try again)

![Profile read failure before 390](readfail-before-390.jpg) ![Profile read failure after 390](readfail-after-390.jpg)

![Profile read failure before 1280](readfail-before-1280.jpg) ![Profile read failure after 1280](readfail-after-1280.jpg)

**The same, after Try again succeeds** (the saved profile fills the form, and focus is on "Tell us the basics")

![Profile read retried after 390](readfail-retried-after-390.jpg)

**Native welcome, Skip focused from the keyboard** (the ring is the same in both; what changed is that Tab now wraps between Skip and Get started instead of leaving to the body)

![Welcome Skip focus before 390](welcome-skip-focus-before-390.jpg) ![Welcome Skip focus after 390](welcome-skip-focus-after-390.jpg)

![Welcome Skip focus before 1280](welcome-skip-focus-before-1280.jpg) ![Welcome Skip focus after 1280](welcome-skip-focus-after-1280.jpg)

**Side-by-side versions** (each before/after pair as one image, as embedded in the PR body; PR bodies here keep only 10 image links)

![Step 1 signed out, 390](compare-step1-390.jpg)

![Step 1 signed out, 360](compare-step1-360.jpg)

![Step 1 signed out, 1280](compare-step1-1280.jpg)

![COPPA notice, 390](compare-coppa-390.jpg)

![COPPA notice, 360](compare-coppa-360.jpg)

![COPPA notice, 1280](compare-coppa-1280.jpg)

![Profile read failure, 390](compare-readfail-390.jpg)

![Profile read failure, 1280](compare-readfail-1280.jpg)

![Welcome Skip focus, 390](compare-welcome-skip-focus-390.jpg)

![Welcome Skip focus, 1280](compare-welcome-skip-focus-1280.jpg)
