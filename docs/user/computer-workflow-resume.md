# Continue a stopped or interrupted computer workflow

Use the thread's **Computer control** panel or the floating overlay to see whether the agent is `Active`, `Paused`, `You are in control`, or `Stopped`. The panel also shows the current app and window, live preview, recent activity, task receipt, and app access.

- **Pause** holds the agent and cancels pending prompts for that thread. Choose **Resume** to continue.
- **Take over** gives you control, releases foreground control, and stops the agent with `You are in control`. Hand control back with **Resume** before the agent continues.
- **Stop** stops computer control across the Cox Desktop connection and clears window and foreground grants. Use **Resume** in the panel when a task receipt is offered, or in **Settings → Tools → Computer control**; this re-enables future operations and does not run the workflow itself.
- **Abandon and replan** revokes the thread's app and Chrome access, abandons its workflow checkpoint, and adds a replanning prompt to the composer.

## Resume a desktop workflow

Each task receipt shows completed steps and identifies uncertain steps. It contains no control labels, input values, or screenshots. Use `computer_workflow_status` in the same conversation to retrieve it if the original tool response did not arrive. If the receipt marks uncertain steps, review the desktop and check **I reviewed the uncertain steps** before resuming.

Ask the agent to resume the interrupted workflow. Cox asks you to confirm that specific continuation. The agent must use `computer_workflow` with the returned `resume_token`, the same window and process identity, the same delivery mode, and the original ordered steps. A background workflow cannot become foreground on resume. A foreground workflow still needs an explicit foreground grant; a desktop **Stop** clears any earlier grant.

Cox does not rerun the verified prefix. Before continuing, it checks that the latest completed persistent write still matches, unless the interrupted step itself targets that value. If the interrupted step might already have changed the app, Cox first checks the expected result in the same target with fresh accessibility data. If it can verify the result, the receipt marks the step recovered and continues. If the result is missing or ambiguous, Cox stops without sending that operation again. Inspect the app yourself rather than starting the same batch over. A previous receipt's verified steps describe what was observed then, not later changes made while you had control.

The receipt is available in that conversation for 15 minutes after the last attempt while the same desktop executor is running. It survives a dropped agent or server connection, but not an app, Cox Desktop, or computer-control engine restart. An expired or restarted checkpoint cannot resume.

## Resume a computer program

`computer_program` is a bounded flat program in one internal Cox thread, with no arbitrary scripts, shell, direct filesystem operations, or credentials. It returns receipts with `verified` or `uncertain` status and, when interrupted by the deadline, an uncertain write, or a block, a scoped `continuationToken`. The token is valid for 15 minutes, belongs to that thread, exact program, and timeout, and only one program can run per thread at a time.

Pass the same program and token to resume. Cox replays only recorded read steps and never replays a write that was already dispatched; a write that may have landed remains uncertain until a postcondition (`expect`, `assert`, or a later wait) verifies it. If the token expired or cannot be proven, inspect the target and do not repeat dispatched writes before starting over. Starting a new program without the token while an interrupted program exists is rejected with that program's token.

## Resume a document insertion

Screenshot artifacts and their document checkpoints are separate from desktop workflow checkpoints. Use `computer_screenshot_artifact` to list or get the artifact and checkpoint, optionally filtered by canonical document ID. An insertion starts with `begin`, which binds the document and target and claims the first attempt. Record `inserted` only when the exact attachment is present at that target, and `verified` only after an independent read-back. If `begin` returns `mayInsert: false`, or a previous attempt timed out or was interrupted, inspect the same target first; do not insert again. If no exact attachment is found and the connector cannot deduplicate, stop rather than guessing.

Artifacts are retained for 7 days (up to 50 artifacts and 200 MB). An artifact with an in-progress insertion checkpoint is not deleted or cleared, while expired artifacts are removed on access. The workflow verification page describes the read-back and same-origin browser checks: [workflow verification](computer-workflow-verification.md).
