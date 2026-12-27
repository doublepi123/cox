# Recover a workflow and rerun port tests

## Choose the right action

Open the run, read the reason it stopped and fix the blocker. Check what already changed before you confirm: **repeated steps can repeat side effects and incur new agent charges.**

- **Resume from checkpoint** opens a new run for an eligible blocked result. Only completed steps the workflow explicitly listed for reuse can carry over.
- **Recover from checkpoint** opens a new run after cancellation. It requires cleanup to finish and the workflow source fingerprint to match.
- **Resume** or **Retry step** continues a paused run in place.
- **Run again** opens the launcher for a fresh run. Use it for older blocked results without a retained checkpoint. Updating the workflow can't add one retroactively.

Both checkpoint actions require run and resume permissions. The server checks eligibility again on confirmation. Studio sends `{ action: "recover", runId: sourceId }` and opens the returned `runId`. **View original run** goes back one recovery, not necessarily to the first run.

## Make a blocked result recoverable

Set `checkpointRevision: "port-v1"` in the `Cox.workflow` options. For example, save a stable workspace ID with `yield* Cox.step("run-identity", { returns: Schema.String }, Effect.succeed(run.id))`. Use its returned value for paths because each recovery has a new `run.id`.

If verification blocks the port before any public operation, return this result normally instead of calling `Cox.stop()`:

```js
return {
  status: "stopped",
  outcome: "blocked",
  checkpoint: { revision: "port-v1", reuse: ["run-identity"] },
};
```

The engine records a `completed` run with a blocked outcome. Any `returns` schema must preserve these fields. Keep the same workflow name, version and matching revision across source edits only if the saved values remain compatible. Change the revision when they don't.

List at least one unique, nonblank step name. Each must have a completed checkpoint, excluding queues and `onEnd`. Verify external artifacts yourself and leave checks out of `reuse` so they run again.

**Public operations:** Recovery is refused even after cancellation if the run entered a step named with `merge-main`, `release-cox`, `public`, `publish`, `push` or `deploy` as a distinct segment, such as `base/release-cox` or `base:public-upload`. The guard checks names, not commands inside scripts. Review remote state before starting over.

## Run port tests

From the checkout root with Node 26 and dependencies installed, choose an absolute `--state-dir` outside the checkout, including after resolving symlinks. Keep the same directory to reuse verified test results independently of workflow checkpoints.

```sh
state="$HOME/.cox/port-tests"
node scripts/upstream-port-tests.mjs --state-dir "$state" --suite all --plan
node scripts/upstream-port-tests.mjs --state-dir "$state" --suite all
node scripts/upstream-port-tests.mjs --state-dir "$state" --suite web-browser --workers 2 --shards 4
```

`--plan` writes a manifest without running tests. The default `--suite all` covers `server`, `web-unit` and `web-browser`. Sensitive files get separate shards beyond the regular groups.

After an interruption, repeat the same command. `[cached]` means a successful receipt matched the inputs, shard and worker setting, and its report, file list and log passed validation. Changes to checkout contents, HEAD, runtime, selected environment variables or dependency metadata can invalidate receipts. Use a fresh state directory for changes the fingerprint misses, such as ignored fixtures.

Failed shards can get one more attempt with one worker. Discovery or I/O errors can stop the command without a retry. Inspect `run.log` and `report.json` for failures. For a full pass, require the `--suite all` execution to exit zero with `success: true` and `unchanged: true` in `summary.json` beside the printed manifest. If inputs changed, rerun on a stable checkout.
