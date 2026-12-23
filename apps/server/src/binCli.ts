import { doctorCommand } from "./cli/doctor.ts";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as References from "effect/References";
import * as Runtime from "effect/Runtime";
import { Command } from "effect/cli";

import * as NetService from "@t3tools/shared/Net";
import packageJson from "../package.json" with { type: "json" };
import { acpMcpBridgeCommand, acpMcpCallCommand } from "./cli/acpMcpBridge.ts";
import { authCommand } from "./cli/auth.ts";
import { browserCommand } from "./cli/browser.ts";
import {
  extendConnectionAttemptTimeout,
  keepOutboundFetchOnHttp1,
  trustSystemCertificates,
} from "./outboundHttp.ts";
import { sharedServerCommandFlags } from "./cli/config.ts";
import { projectCommand } from "./cli/project.ts";
import { feedbackCommand } from "./cli/feedback.ts";
import { threadCommand } from "./cli/thread.ts";
import { workflowCommand } from "./cli/workflow.ts";
import { runDefaultServerCommand, serveCommand, startCommand } from "./cli/server.ts";
import { isServerRunning } from "./cli/serverStop.ts";
import { claudeHistoryCommand } from "./cli/claudeHistory.ts";
import { themeCommand } from "./cli/theme.ts";
import { traceCommand } from "./cli/trace.ts";
import { usageCommand } from "./cli/usage.ts";

const layerCliRuntime = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer);

export const makeCli = () =>
  Command.make("cox", { ...sharedServerCommandFlags }).pipe(
    Command.withDescription("Run Cox locally and open it in your browser."),
    Command.withHandler(runDefaultServerCommand),
    Command.withSubcommands([
      acpMcpBridgeCommand,
      acpMcpCallCommand,
      startCommand,
      serveCommand,
      authCommand,
      browserCommand,
      projectCommand,
      threadCommand,
      workflowCommand,
      usageCommand,
      feedbackCommand,
      claudeHistoryCommand,
      themeCommand,
      traceCommand,
      doctorCommand,
    ]),
  );

export const cli = makeCli();

export function runCli() {
  extendConnectionAttemptTimeout();
  keepOutboundFetchOnHttp1();
  trustSystemCertificates();
  let terminated = false;
  const onSigterm = () => {
    terminated = true;
  };
  process.on("SIGTERM", onSigterm);
  Command.run(cli, { version: packageJson.version }).pipe(
    Effect.scoped,
    Effect.provide(layerCliRuntime),
    // runMain reports a fatal error with console.log, which corrupts `--json` output on stdout.
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause) || !Runtime.getErrorReported(Cause.squash(cause))
        ? Effect.void
        : Effect.logError(cause).pipe(Effect.provideService(References.LogToStderr, true)),
    ),
    NodeRuntime.runMain({
      disableErrorReporting: true,
      teardown: (exit, onExit) => {
        process.removeListener("SIGTERM", onSigterm);
        if (
          terminated &&
          isServerRunning() &&
          Exit.isFailure(exit) &&
          Cause.hasInterruptsOnly(exit.cause)
        ) {
          return onExit(0);
        }
        return Runtime.defaultTeardown(exit, onExit);
      },
    }),
  );
}
