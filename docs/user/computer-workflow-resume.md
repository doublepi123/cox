# Continue a stopped desktop computer workflow

When a bounded desktop workflow is interrupted, Cox keeps a receipt in the desktop app.
Each step shows its number, kind and whether it is waiting, verified, or needs verification.
The receipt contains no control labels, input values or screenshots. Use
`computer_workflow_status` in the same conversation to retrieve it if the original tool
response did not arrive.

If you used **Stop Computer Control**, use Cox's **Resume** control before asking the agent
to continue. This re-enables future computer operations; it does not run the workflow.
Ask the agent to resume the interrupted workflow. Cox will ask you to confirm that specific
continuation. The agent must use `computer_workflow` with the returned `resume_token`, the
same window/process, the same delivery mode, and the original ordered plan. A background
workflow cannot become a foreground one on resume. A foreground workflow still needs an
explicit foreground grant; a desktop Stop clears any earlier grant.

Cox does not rerun the verified prefix. Before continuing, it checks the latest completed
persistent write still matches, unless the interrupted step itself targets that value.
If the interrupted step might already have changed
the app, Cox first checks its expected result in the same target with fresh accessibility
data. If it can verify the result, the receipt marks the step as recovered and Cox continues.
If the result is missing or ambiguous, Cox stops without sending that operation again.
Inspect the app yourself rather than starting the same batch over. A previous receipt's
verified steps describe what was observed then, not any later changes made while you had
control.

The receipt is available in that conversation for 15 minutes after the last attempt while
the same desktop executor is running. It survives a dropped agent or server connection, but
not an app or computer-control engine restart. An expired or restarted checkpoint cannot
resume. Workflows that insert files into browser documents use the separate document
checkpoint and read-back process described in [workflow verification](computer-workflow-verification.md).
