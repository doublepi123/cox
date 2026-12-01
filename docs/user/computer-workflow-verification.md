# Verify a Cox computer workflow without touching real documents

Run `node scripts/computer-workflow-fixture.mjs` from the checkout. It prints an address on
`127.0.0.1`. Use a separate browser profile or a disposable local desktop session. The pages
are local fixtures: signing in generates a test cookie only, configuration has no real secrets,
and uploaded images disappear when the fixture process exits. Do not use a real gateway key or
a real document for this check.

1. Open **Model gateway**. Fill Gateway URL with `https://example.invalid/v1`, Gateway name
   with `Demo gateway`, select **OpenAI-compatible**, and enable the draft checkbox. Capture
   the configured draft. The page must still say **Draft only**.
2. Open the **Guide**, sign in to the synthetic guide if needed, select **gateway-figure** and
   insert the screenshot. On the first insert enable **Simulate interruption after insert**.
   The fixture deliberately inserts the image and drops the response; it does not deduplicate.
3. Reopen the guide after the interrupted step. Check for the marker and verify the image
   before continuing. Do not submit the same image a second time. The guide must contain
   exactly one `gateway-figure` entry.
4. Open **Codex binding**. Select **Codex**, wait for **Model services ready**, select
   **Demo gateway**, and capture the second image. Insert it as **binding-figure** and
   verify the guide shows exactly one image for each marker.
5. Repeat with user activity or a different window appearing during a batch. It must stop
   rather than apply another action or submit a draft. Resume against a fresh view of the
   target, using the completed steps and existing screenshot, not the old window or element
   handle.

For browser access, use only the selected tab in the disposable profile. Check a second tab
and a navigation to a new document are not silently granted access. The screenshot or file
must be visibly selected and approved before attaching it to a draft or uploading it.

The **Linked Chrome** extension directory ships with Cox Desktop. Open it from the thread's
Linked Chrome setup, load that directory as an unpacked extension in Chrome, and pair from the
extension popup. The install does not link a tab: deliberately share the active tab in the
popup after inspecting the origin. A new document or another origin needs a new share. Stop
or disconnect when the task ends. The extension does not copy browser cookies into Cox or
give access to every tab.

Pin the extension to see `ON` while a tab is shared and `ASK` or `FILE` when the agent is waiting
for you. Choose **Review Chrome request**, confirm the visible site and target label, and approve
only the requested click or file. Files up to 4 MB in PDF, PNG, JPEG, WebP, GIF, TXT and CSV formats
are supported when the page's visible file input accepts them. File selection is not proof that
the page stored the file. Re-read independent, site-specific UI markers to verify the result.
The agent can fill ordinary text fields; never use this feature to enter credentials or security
codes. Sharing applies only to the exact document, not to frames or other tabs, and expires after
30 minutes. Once a browser action has already been dispatched, stopping cannot undo it.

On Linux, the isolated headed test can be repeated after installing the Playwright Chromium
browser, Xvfb, xauth and xdotool:

```sh
xvfb-run -a node apps/desktop/scripts/test-linked-chrome.mjs
```

When using a document connector, save a screenshot and note its `artifactId`. Use
`computer_screenshot_artifact` to bind the exact document and insertion position before
writing. Use the returned operation key as the connector's idempotency key, or keep it as
an attachment marker if the connector can read that marker back. If the result is uncertain,
start by checking the document. If the attachment cannot be found and the connector cannot
deduplicate, do not guess that no write happened. Cox records the checkpoint but does not itself
call a document API or mark an image verified without a separate read-back supplied by the caller.

For latency comparisons, use the same provider, model, task, and settings in a normal long chat
and in a new `/computer` task. Compare model response count, elapsed time to the first model
output (where reported), local tool time, user wait, and time until both images are verified.
Distinguish missing provider timings from zero and synthetic fixture results from live provider
measurements.
