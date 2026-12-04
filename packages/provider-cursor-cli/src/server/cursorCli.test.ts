import { assert, describe, it } from "@effect/vitest";
import { AcpRequestError } from "effect-acp/errors";

import { ProviderAdapterV2RuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";

import {
  cursorCliAcpArgs,
  cursorCliLaunchRuntimeMode,
  grokBuildEnvironment,
  explainGrokBuildResumeFailure,
  resolveCursorCliModelId,
} from "./acpSupport.ts";
import { parseGrokBuildLogin } from "./auth.ts";
import {
  cursorAskQuestions,
  cursorPlanMarkdown,
  makeCursorAskQuestionResponse,
  type CursorAskQuestionRequest,
} from "./extensions.ts";
describe("Cursor CLI launch", () => {
  it.each([
    [undefined, ["--permission-mode", "default", "agent", "stdio"]],
    ["approval-required", ["--permission-mode", "default", "agent", "stdio"]],
    ["auto", ["--permission-mode", "auto", "agent", "stdio"]],
    ["full-access", ["--permission-mode", "bypassPermissions", "agent", "stdio"]],
  ] as const)("maps runtime mode %s to CLI flags", (runtimeMode, expected) => {
    assert.deepStrictEqual(cursorCliAcpArgs({ apiEndpoint: "" }, runtimeMode), expected);
  });

  it("does not forward the legacy endpoint or credentials to Grok Build", () => {
    const args = cursorCliAcpArgs({ apiEndpoint: "https://legacy.example" }, "auto");
    assert.deepStrictEqual(args, ["--permission-mode", "auto", "agent", "stdio"]);
    const environment = grokBuildEnvironment({
      cursor_api_key: "legacy-secret",
      CURSOR_API_ENDPOINT: "https://legacy.example",
      CURSOR_ACCESS_TOKEN: "old-token",
      GROK_AUTH: "old-grok-token",
      XAI_API_KEY: "current",
      GROK_MODELS_BASE_URL: "https://new.example",
      GROK_AUTO_UPDATE: "true",
    });
    assert.isUndefined(environment.cursor_api_key);
    assert.isUndefined(environment.CURSOR_API_ENDPOINT);
    assert.isUndefined(environment.CURSOR_ACCESS_TOKEN);
    assert.isUndefined(environment.GROK_AUTH);
    assert.equal(environment.XAI_API_KEY, "current");
    assert.equal(environment.GROK_MODELS_BASE_URL, "https://new.example");
    assert.isUndefined(environment.GROK_AUTO_UPDATE);
    assert.equal(environment.GROK_DISABLE_AUTOUPDATER, "1");
  });

  it("launches supervised when an explicit approval policy overrides full access", () => {
    assert.equal(
      cursorCliLaunchRuntimeMode(
        ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/work",
          approvalPolicy: "on-request",
        }),
      ),
      "approval-required",
    );
  });

  it.each([
    [undefined, "default"],
    ["auto", "default"],
    ["grok-4.7", "grok-4.7"],
    ["claude-opus-5[thinking=true,effort=high]", "claude-opus-5"],
  ] as const)("sends model %s as %s", (model, expected) => {
    assert.equal(resolveCursorCliModelId(model), expected);
  });
});

const question: CursorAskQuestionRequest = {
  toolCallId: "call-1",
  title: "Need input",
  questions: [
    {
      id: "q1",
      prompt: "Which mode should I use?",
      options: [
        { id: "agent", label: "Agent" },
        { id: "plan", label: "Plan" },
      ],
      allowMultiple: true,
    },
  ],
};

describe("cursor/ask_question", () => {
  it("offers each option with its Cursor id as the answer value", () => {
    assert.deepStrictEqual(cursorAskQuestions(question), [
      {
        id: "q1",
        header: "Need input",
        question: "Which mode should I use?",
        multiSelect: true,
        options: [
          { label: "Agent", description: "Agent", value: "agent" },
          { label: "Plan", description: "Plan", value: "plan" },
        ],
      },
    ]);
  });

  it("answers with the selected option ids, accepting values or labels", () => {
    assert.deepStrictEqual(makeCursorAskQuestionResponse(question, { q1: ["plan", "Agent"] }), {
      outcome: {
        outcome: "answered",
        answers: [{ questionId: "q1", selectedOptionIds: ["plan", "agent"] }],
      },
    });
  });

  it("skips when no answer names an option and cancels a dismissed question", () => {
    assert.equal(
      makeCursorAskQuestionResponse(question, { q1: "something else" }).outcome.outcome,
      "skipped",
    );
    assert.deepStrictEqual(makeCursorAskQuestionResponse(question, null), {
      outcome: { outcome: "cancelled" },
    });
  });
});

describe("cursor/create_plan", () => {
  it("uses the plan markdown Cursor sent", () => {
    assert.equal(
      cursorPlanMarkdown({ toolCallId: "call-2", plan: "# Ship it\n\n1. Build" }),
      "# Ship it\n\n1. Build",
    );
  });

  it("builds markdown from the name, overview and todos when the plan is empty", () => {
    assert.equal(
      cursorPlanMarkdown({
        toolCallId: "call-3",
        name: "Refactor tabs",
        overview: "Tighten layout.",
        plan: " ",
        todos: [
          { id: "1", content: "Inspect sizing", status: "completed" },
          { id: "2", content: "Update layout", status: "pending" },
        ],
      }),
      "# Refactor tabs\n\nTighten layout.\n\n- [x] Inspect sizing\n- [ ] Update layout",
    );
  });
});

describe("Grok Build sign-in", () => {
  it("waits for the complete browser sign-in URL", () => {
    assert.isUndefined(
      parseGrokBuildLogin("Open this URL:\n  https://cursor.com/api/auth/login?redirect_uri=part"),
    );
  });

  it("extracts the official device URL and code", () => {
    assert.deepStrictEqual(
      parseGrokBuildLogin(
        "Visit https://accounts.spacexsi.com/device and enter the code ABCD-1234\n",
      ),
      { type: "deviceCode", url: "https://accounts.spacexsi.com/device", userCode: "ABCD-1234" },
    );
    assert.deepStrictEqual(
      parseGrokBuildLogin("Open https://accounts.x.ai/oauth/device?user_code=ABCD-1234"),
      {
        type: "deviceCode",
        url: "https://accounts.x.ai/oauth/device?user_code=ABCD-1234",
        userCode: "ABCD-1234",
      },
    );
  });

  it.each([
    "https://accounts.spacexsi.com.evil.example/device",
    "https://example.com/device",
    "http://accounts.x.ai/device",
    "https://user@accounts.x.ai/device",
    "https://accounts.x.ai/not-device",
    "https://cursor.com.example.org/api/auth/login",
    "https://user@cursor.com/api/auth/login",
    "https://cursor.com/api/auth/login/other",
  ])("rejects an unsupported sign-in URL %s", (url) => {
    assert.isUndefined(parseGrokBuildLogin(`Open ${url} and enter ABCD-1234`));
  });
});

describe("Grok Build resume errors", () => {
  it("explains a missing native session, preserving ACP classification", () => {
    const error = new AcpRequestError({
      code: -32603,
      method: "session/load",
      errorMessage: "Path not found.",
      data: { code: "FS_NOT_FOUND" },
    });
    const actual = explainGrokBuildResumeFailure(error);
    assert.instanceOf(actual, AcpRequestError);
    assert.equal((actual as AcpRequestError).code, error.code);
    assert.equal((actual as AcpRequestError).method, error.method);
    assert.deepStrictEqual((actual as AcpRequestError).data, error.data);
    assert.include(actual.message, "Cox conversation is still available");
  });

  it("does not relabel missing workspace or authentication errors", () => {
    const missingWorkspace = new AcpRequestError({
      code: -32603,
      method: "session/new",
      errorMessage: "Path not found.",
      data: { code: "FS_NOT_FOUND" },
    });
    const authRequired = new AcpRequestError({
      code: -32000,
      method: "session/load",
      errorMessage: "Authentication required",
    });
    assert.strictEqual(explainGrokBuildResumeFailure(missingWorkspace), missingWorkspace);
    assert.strictEqual(explainGrokBuildResumeFailure(authRequired), authRequired);
  });
});
