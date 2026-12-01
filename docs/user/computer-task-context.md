# Run a computer step without the main chat history

In an existing main chat, choose `/computer` from the slash menu or type it at the start of a message. Then give the goal, the relevant field values, and the steps already completed. The agent reads the latest available interface using Cox Desktop's computer tools. For example:

```text
/computer Goal: preview the form, not submit it.
Relevant fields: display name Ada; theme Forest.
Completed: the form is open and both fields are filled.
```

Cox opens a new side chat for the step. It does not fork the provider's native conversation, replay the main chat, or include its recent activity. The main chat and its history stay where they are. The side chat follows the existing workspace and computer permissions. It is not an access sandbox. Attachments and thread references are not sent from the main chat; include only the relevant facts in the command. Use a new `/computer` command when a later step needs a fresh context as well.

## Compare first-content latency

`node scripts/benchmark-computer-context.mjs` sends the same task to a loopback fixture with and without synthetic main-chat history. It alternates request order, discards warmup runs, and measures from the start of each request until the first streamed content. It prints request bytes and median and p95 latency. No provider credentials are used.

This test measures local framing and transport, not provider inference, cache behavior, or the time to open a real side chat. A live-model comparison should use the same task, provider, model, tool list, and reasoning effort on both paths, with matched warm/cold conditions. Record both click-to-first-content and request-to-first-content so any side-chat startup cost is visible. Compare input tokens, median, and p95 separately.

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
