# Run a computer step without the main chat history

In an existing chat, choose **Hand off to computer** to review what the isolated task receives, or type `/computer` at the start of a message to start a blank task. A `/computer` side chat does not fork the provider conversation, replay the main chat, or include recent activity. The main chat stays where it is. The side chat follows the existing workspace and computer permissions; it is not an access sandbox.

## Reviewed handoff

**Hand off to computer** opens a review dialog. It starts with **Start blank**, so nothing from the chat is copied unless you choose it. You can add a goal, choose **Recent summary (generated locally)** or **Selected messages**, select existing attachments, or include a composer screenshot. The dialog states that nothing is copied unless you choose it. Handoffs accept images and files only. Review the goal and selected context, then choose **Start computer task**. Include field values and completed steps explicitly when they matter.

## Control panel, takeover, and app access

The floating control strip shows what Cox is doing. You can pause, take over or stop without expanding it. Click the thread title to return to the conversation. Expand the strip for the target window, preview, owner, recent activity, task receipt and app access. The thread's **Computer control** panel also has **Show preview** and **Show pointer and highlight** controls.

- **Pause** holds further computer input until you choose **Resume**.
- **Take over** puts you in control (`You are in control`) and makes the agent wait. Hand control back with **Resume**; the agent does not continue while you are in control.
- **Stop** stops computer control across the Cox Desktop connection, cancels prompts, and clears window and foreground grants. Use **Resume** in the panel (when a task receipt is available) or in **Settings → Tools → Computer control**.
- **Abandon and replan** ends task access, abandons the workflow checkpoint, revokes that thread's app and Chrome access, and adds a replanning prompt to the composer.
- The task receipt shows completed steps and marks uncertain steps. If steps may not have finished, **Resume** stays disabled until you review the desktop and check **I reviewed the uncertain steps**.
- **App access** lists permissions for this thread and app process. The approval prompt first offers **Don't Allow** (the default), **Allow for This Task** to avoid repeat prompts during the current task, and **More Options…**. **More Options…** opens **Cancel**, **Once** for a single request, **This Conversation** to keep app access across tasks, and **Observe Only**, which never grants input or foreground control. Choosing **More Options…** is not a decision. Restarting the app requires fresh permission. You can switch to **Observe only**, **Ask each time**, or **Revoke** from the panel.

## Defaults, explicit scope, and protection

Input defaults to background. An explicit foreground request can ask for app access and temporary control of the selected window together in one prompt; **Allow for This Task** covers both. If you already granted app access, Cox asks separately for foreground control with a short **Cancel** / **Allow** prompt. The same thread can reuse that permission while the same window stays focused. Switching focus requires fresh confirmation. Pausing, taking over, stopping, revoking access or ending the task releases foreground control, even with **This Conversation**.

Each foreground action still requires `delivery: "foreground"`. A background workflow cannot resume in the foreground. Re-selecting an already focused, authorized window does not raise it again. Window layout changes, closing windows and uploading files still require separate confirmation.

Cox does not send input to protected apps and does not read or write secure or password fields; ask the user to perform those steps. Passwords, one-time codes, and raw credentials are not collected. Computer programs are bounded flat lists of supported operations (up to 40 steps, 30 seconds by default and 60 seconds maximum, waits up to 5 seconds) for internal Cox threads; they cannot run arbitrary scripts, shell commands, direct filesystem operations, or use credentials. A program write stays uncertain until an `expect`, `assert`, or wait verifies it. Interruption, deadline, or an unverified write returns an uncertain or blocked result with a scoped continuation token; resume with the same program and token, and never replay an uncertain write before checking the target.

## Platform differences

- **macOS:** **Settings → Tools → Computer control** guides you through Screen Recording, Accessibility, and Input Monitoring. On macOS 15 and later, Input Monitoring lets the Control+Option+Command+Escape stop shortcut work. Quit and reopen Cox after granting permissions. Background pointer, pixel, and key delivery that could borrow focus is stopped by default; use a linked browser, a background accessibility value write, or explicitly approved foreground delivery. Pop-up selection, checkbox changes, and menu opening through generic accessibility actions may change focus. Foreground approval prompts may wait for you to return to Cox.
- **Windows:** setup uses Screen capture, UI Automation, and Input and stop shortcut; no extra permissions are listed. Apps running as administrator cannot be controlled unless Cox also runs as administrator. UI Automation value writes can take focus, so native value writes are not sent in background; use a linked browser or an explicitly approved foreground workflow instead.

## Screenshot artifacts and timing

Saved screenshots and display captures are private Cox artifacts with an `artifactId`, SHA-256, and local path. Up to 50 artifacts and 200 MB are retained for 7 days; each image is capped at 20 MB. `computer_screenshot_artifact` can list, get, delete, or clear them. An artifact with an in-progress document insertion is skipped by clear and cannot be deleted. Saving is not verification: only count an image in a document after an independent read-back, and never treat a file picker, capture count, or model statement as proof.

After a run ends, expand **Computer run timing** in thread details or the embedded side chat. Elapsed time runs from the turn request to terminal completion and includes queueing, not side-chat creation. Tool wall time merges overlapping calls; recorded user waits come from blocking runtime requests, and desktop confirmations may be absent. Do not add these values together. The direct computer workflow does not call a model; its result reports separate elapsed time, tool operations, and explicitly awaited user time. Local fixtures and loopback benchmarks do not establish live-provider latency or results on a real document.
