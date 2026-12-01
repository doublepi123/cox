# Run a computer step without the main chat history

In an existing main chat, choose `/computer` from the slash menu or type it at the start of a message. Then give the goal, the relevant field values, and the steps already completed. The agent reads the latest available interface using Cox Desktop's computer tools. For example:

```text
/computer Goal: preview the form, not submit it.
Relevant fields: display name Ada; theme Forest.
Completed: the form is open and both fields are filled.
```

For desktop control in Cox, including ordinary chats and `/computer` side chats, the agent is instructed to check Cox Desktop first. If Cox control is unavailable or stopped, it should report the blocker rather than switch to ChatGPT computer use or another controller without your direction.

Cox opens a new side chat for the step. It does not fork the provider's native conversation, replay the main chat, or include its recent activity. The main chat and its history stay where they are. The side chat follows the existing workspace and computer permissions. It is not an access sandbox. Attachments and thread references are not sent from the main chat; include only the relevant facts in the command. Use a new `/computer` command when a later step needs a fresh context as well.

## Compare first-content latency

`node scripts/benchmark-computer-context.mjs` sends the same task to a loopback fixture with and without synthetic main-chat history. It alternates request order, discards warmup runs, and measures from the start of each request until the first streamed content. It prints request bytes and median and p95 latency. No provider credentials are used.

This test measures local framing and transport, not provider inference, cache behavior, or the time to open a real side chat. A live-model comparison should use the same task, provider, model, tool list, and reasoning effort on both paths, with matched warm/cold conditions. Record both click-to-first-content and request-to-first-content so any side-chat startup cost is visible. Compare input tokens, median, and p95 separately.

### Read the actual timings recorded by Cox

After a computer run ends, expand **Computer run timing** in thread details or at the bottom of its embedded side chat. The run number identifies the measurement window. Elapsed time starts at the turn request and ends at terminal completion, including any run queueing; it does not include creating the side chat before requesting the turn. The wall time of recorded computer tools merges overlapping calls. Recorded user waits come from blocking runtime requests with both endpoints. Desktop confirmation or other waiting that did not create a runtime request may be absent; a listed wait can overlap tool time. Do not add these values together to reconstruct the total.

OMO Native records model HTTP responses observed by its provider hooks and uses a monotonic clock from before sending a request to the first nonempty streamed model delta (text, reasoning, or tool-call arguments). This is not the time to the first displayed text or the transport-only loopback benchmark above. The displayed TTFT is the earliest measured sample for that run, not an average of all model calls. The roundtrip count shows measured Cox provider turns over total provider turns in parentheses. If response or stream hooks are unavailable, Cox reports **Not measured** rather than zero. Internal model calls that bypass the hooks and subagent sessions not represented by the current run's provider turns are not counted. No prompts, request bodies, screenshots, or approval responses are duplicated in these metrics.

The direct computer workflow does not call a model. Its result can report its own elapsed time, tool operations, and explicitly awaited user time, separate from its calling agent turn. Only count inserted images if their presence is verified in the target document; a file picker completion, capture count, or model statement is not proof.

### Matched live-model A/B for two-image insertion

On a fresh, disposable document, use two non-sensitive fixtures with known names. In both arms give the exact same goal, field names, image roles/order, already-completed steps, and stop point. Use the same mounted fixture, provider endpoint, model, reasoning effort, tool set, and permissions. Alternate the order of a normal turn on a prepared long conversation and a new `/computer` task with no main-chat history. Repeat separately for warm and cold cache; report cache-hit input tokens or tag the run unknown if the provider does not supply them. Do not reuse a document whose images the previous arm already inserted.

For each arm, record: request bytes or input tokens if exposed, observed model roundtrips, native first-token timing, computer tool wall time, recorded user wait, full send-to-completion time, and whether both images were independently verified in the document. Keep failures and approval deferrals separate from successful trials. Compare median and p95 across matched successful pairs rather than interpreting a single run as a model speedup. The local tests use only a fake model service and do not establish real-provider latency or actual insertion into a personal live document.

For a no-credentials check of the native runner's matching and instrumentation, set `COX_OMO_NPM_TEST_LAUNCHER` to the installed OMO npm launcher, and run `pnpm --filter @t3tools/provider-omo test -- retry.native.test.ts`. Optionally set `COX_OMO_CONTEXT_TIMING_TEST_REPORT` to a new local output path for one synthetic pair of bytes, observed roundtrips, and native first-token timings. These values are from a loopback mock and should not be used as a live-model speed claim.

## Fill and capture one form at a time

With Cox Desktop 0.2.46 and Cox 0.2.54 or later, ask the agent to inspect the intended window,
fill its example fields with `computer_fill_form`, and capture the result without submitting it.
The tool matches up to six editable text fields by exact accessibility label, writes locally in
order, and checks each value. It does not operate menus, password fields, or submit buttons.
Applications can still react to an edit (including auto-save), so use an unsaved draft or a test
form when no configuration should change. Sample documents should use dummy credentials only.

For a document task, ask the agent to capture with `save: true`, insert that image into the
document using its scoped document tool, and verify the insertion before starting the next image.
Use `include_image: false` if the next step only needs the saved file, not an extra model image.
If interrupted, resume from the returned completed-field count and saved image path. When a
field may have changed without verification, refresh the window before retrying it. Cox does not
retry writes, submit the form, or write to the document by itself.
