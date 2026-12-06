import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { McpSchema } from "effect/ai";

export class McpClientInput extends Context.Service<
  McpClientInput,
  {
    readonly request: Ref.Ref<McpSchema.InputRequired | undefined>;
  }
>()("cox/mcp/McpClientInput") {}

export type Approval = "accepted" | "declined" | "unconfirmed" | "asked" | "unavailable";

const consentForm = { type: "object", properties: {} } as const;
const decodeElicitRequest = Schema.decodeEffect(McpSchema.ElicitRequestFormParams);

export const answered = Effect.fn("McpClientInput.answered")(function* (key: string) {
  const context = Option.getOrUndefined(yield* Effect.serviceOption(McpSchema.McpRequestContext));
  const answer = context?.inputResponses?.[key];
  if (answer === undefined || context?.requestState === undefined) return undefined;
  return {
    state: context.requestState,
    answer: answer.action === "accept" ? ("accepted" as const) : ("declined" as const),
  };
});

export const askApproval = Effect.fn("McpClientInput.askApproval")(function* (input: {
  readonly key: string;
  readonly state: string;
  readonly message: string;
}): Effect.fn.Return<Approval> {
  const context = Option.getOrUndefined(yield* Effect.serviceOption(McpSchema.McpRequestContext));
  const elicitation = context?.clientCapabilities.elicitation;
  if (
    context === undefined ||
    elicitation === undefined ||
    (elicitation.form === undefined && elicitation.url !== undefined)
  ) {
    return "unavailable";
  }
  const params = { mode: "form", message: input.message, requestedSchema: consentForm } as const;
  const session = Option.getOrUndefined(yield* Effect.serviceOption(McpSchema.McpServerClient));
  if (session !== undefined) {
    const request = yield* decodeElicitRequest(params).pipe(Effect.orDie);
    return yield* session.getClient.pipe(
      Effect.flatMap((client) => client.elicit(request)),
      Effect.scoped,
      Effect.map(({ action }) =>
        action === "accept" ? ("accepted" as const) : ("declined" as const),
      ),
      Effect.catchCause(() => Effect.succeed("declined" as const)),
    );
  }
  const pending = Option.getOrUndefined(yield* Effect.serviceOption(McpClientInput));
  if (pending === undefined) return "unavailable";
  const answer = context.inputResponses?.[input.key];
  if (answer !== undefined && context.requestState === input.state) {
    return answer.action === "accept" ? "accepted" : "declined";
  }
  yield* Ref.set(
    pending.request,
    new McpSchema.InputRequired({
      inputRequests: { [input.key]: { method: "elicitation/create", params } },
      requestState: input.state,
    }),
  );
  return "asked";
});
