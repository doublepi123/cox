# Run a computer step without the main chat history

In an existing chat, choose **Hand off to computer** to review what the isolated task receives, or type `/computer` at the start of a message to start a blank task. A `/computer` side chat does not fork the provider conversation, replay the main chat, or include recent activity. The main chat stays where it is. The side chat follows the existing workspace and local Computer control setting; it is not an access sandbox.

## Reviewed handoff

**Hand off to computer** opens a review dialog. It starts with **Start blank**, so nothing from the chat is copied unless you choose it. You can add a goal, choose **Recent summary (generated locally)** or **Selected messages**, select existing attachments, or include a composer screenshot. The dialog states that nothing is copied unless you choose it. Handoffs accept images and files only. Review the goal and selected context, then choose **Start computer task**. Include field values and completed steps explicitly when they matter.

## Control panel, takeover, and direct control

The floating control strip shows what Cox is doing. You can pause, take over or stop without expanding it. Click the thread title to return to the conversation. Expand the strip for the target window, preview, owner, recent activity and task receipt. The thread's **Computer control** panel also has **Show preview** and **Show pointer and highlight** controls.

- **Pause** holds further computer input until you choose **Resume**.
- **Take over** puts you in control (`You are in control`) and makes the agent wait. Hand control back with **Resume**; the agent does not continue while you are in control.
- **Stop** stops computer control across the Cox Desktop connection and releases active window and foreground control. Use **Resume** in the panel (when a task receipt is available) or in **Settings → Tools → Computer control**.
- **Abandon and replan** ends task access, abandons the workflow checkpoint, disconnects that thread's Linked Chrome access, and adds a replanning prompt to the composer.
- The task receipt shows completed steps and marks uncertain steps. If steps may not have finished, **Resume** stays disabled until you review the desktop and check **I reviewed the uncertain steps**.

## Direct control boundaries

Enable Computer control locally in **Settings → Tools → Computer control** before an agent can act. Remote connections cannot use computer control. Once enabled, actions run directly without per-app or per-action Cox prompts. Every action is bound to its thread and verified window, process identity and target; a changed window, process or stale reference is refused instead of retargeted.

Unfocused windows are valid targets. Cox keeps reads and ordinary macOS text field writes in the background. On a Chrome tab you already shared, prefer linked browser actions within that grant. Native macOS button presses and scrolling may need foreground control. If a safe background method is unavailable, Cox should stop unless you explicitly chose foreground for that step. A failed background action alone never authorizes a switch.

Use `delivery: "foreground"` only for the necessary action. Native menu, launch, window management, paste and file dialog commands require this choice. A separate `computer_foreground` call is reserved for an explicit request to bring a window forward and requires `intent: "user_requested_window_selection"`. These fields express the caller's choice. They do not prompt for separate approval. A background workflow cannot resume in the foreground. Foreground control is shared: another thread waits while one thread holds it, and Cox releases it when the target window loses focus or its identity changes, or when you pause, take over, stop or end the task.

Cox does not send input to protected apps and does not read or write secure or password fields; ask the user to perform those steps. Passwords, one-time codes, and raw credentials are not collected. Computer programs are bounded flat lists of supported operations (up to 40 steps, 30 seconds by default and 60 seconds maximum, waits up to 5 seconds) for internal Cox threads; they cannot run arbitrary scripts, shell commands, direct filesystem operations, or use credentials. A program write stays uncertain until an `expect`, `assert`, or wait verifies it. Interruption, deadline, or an unverified write returns an uncertain or blocked result with a scoped continuation token; resume with the same program and token, and never replay an uncertain write before checking the target.

## Platform setup

**Settings → Tools → Computer control** includes an optional setup guide for the operating-system grants Cox needs. You can enable Computer control first and finish system permissions later.

- **macOS:** the guide opens the Privacy & Security panes for Screen Recording, Accessibility and Input Monitoring, and Cox can restart to apply changes. On macOS 15 and later, Input Monitoring lets the Control+Option+Command+Escape stop shortcut work. Background pointer, pixel, and key delivery that could borrow focus is not sent; use Linked Chrome, a background accessibility value write, or explicit foreground delivery. Pop-up selection, checkbox changes, and menu opening through generic accessibility actions may change focus.
- **Windows:** the guide covers screen capture, UI Automation and the stop shortcut; no extra permissions are required. Apps running as administrator cannot be controlled unless Cox also runs as administrator. UI Automation value writes can take focus, so native value writes are not sent in background; use Linked Chrome or an explicit foreground workflow instead.

## Screenshot artifacts and timing

Saved screenshots and display captures are private Cox artifacts with an `artifactId`, SHA-256, and local path. Up to 50 artifacts and 200 MB are retained for 7 days; each image is capped at 20 MB. `computer_screenshot_artifact` can list, get, delete, or clear them. An artifact with an in-progress document insertion is skipped by clear and cannot be deleted. Saving is not verification: only count an image in a document after an independent read-back, and never treat a file picker, capture count, or model statement as proof.

After a run ends, expand **Computer run timing** in thread details or the embedded side chat. Elapsed time runs from the turn request to terminal completion and includes queueing, not side-chat creation. Tool wall time merges overlapping calls; recorded user waits come from blocking runtime requests. Do not add these values together. The direct computer workflow does not call a model; its result reports separate elapsed time, tool operations, and explicitly awaited user time. Local fixtures and loopback benchmarks do not establish live-provider latency or results on a real document.
