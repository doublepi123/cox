import { closeHistory } from "@tiptap/pm/history";
import { TextSelection } from "@tiptap/pm/state";
import {
  clearAllComposerDraftHistory,
  clearComposerDraftHistory,
  forgetComposerDraftEditorState,
  getOrCreateComposerDraftPayloads,
} from "./chat/composerDraftHistoryCache";
import type { ComposerFileAttachment } from "../composerDraftStore";
import { formatInlineContextReference } from "../lib/composerContextReferences";
import { fileContextReference } from "../lib/composerContextRecords";
import {
  reconcileAttachmentContextReferences,
  type RetainedContextPayloads,
  useRetainedContextPayloads,
} from "./chat/composerContextUndo";

import type { ServerProviderSkill } from "@t3tools/contracts";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { collectComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import type { Editor } from "@tiptap/core";
import { redoDepth, undoDepth } from "@tiptap/pm/history";
import { NodeSelection } from "@tiptap/pm/state";
import { createElement, createRef, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, commands, page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { act, fakeTimers, render } from "../../test/render";

import { flatToMarkdown, pmToFlat, serializeEditorDoc } from "~/composer-rich-text-doc";
import { isMacPlatform } from "~/lib/utils";
import {
  ComposerPromptEditorTiptap as ComposerPromptEditor,
  type ComposerPromptEditorHandle,
  type ComposerPromptEditorProps,
} from "./ComposerPromptEditorTiptap";

vi.mock(import("../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig, DEFAULT_KEYBINDINGS } =
    await import("@t3tools/shared/keybindings");
  return {
    ...(await original()),
    primaryServerKeybindingsAtom: Atom.make(
      compileResolvedKeybindingsConfig([
        ...DEFAULT_KEYBINDINGS,
        { key: "mod+arrowup", command: "thread.previous" },
        { key: "mod+arrowdown", command: "thread.next" },
      ]),
    ),
  };
});

vi.mock(import("@t3tools/shared/composerContextReferences"), async (original) => {
  const module = await original();
  return {
    ...module,
    collectComposerContextReferences: vi.fn(module.collectComposerContextReferences),
  };
});

it("leaves Command-arrow thread navigation bindings to the app on macOS", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  await using screen = await mountEditor("first\nsecond");
  const { editor } = screen;
  await act(async () => {
    editor.commands.focus("end");
  });
  await vi.waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
  const reachedApp: string[] = [];
  const onWindowKeyDown = (event: KeyboardEvent) => {
    if (!event.defaultPrevented && event.key.startsWith("Arrow")) reachedApp.push(event.key);
  };
  window.addEventListener("keydown", onWindowKeyDown);
  using _listener = {
    [Symbol.dispose]: () => window.removeEventListener("keydown", onWindowKeyDown),
  };

  await userEvent.keyboard("{Meta>}{ArrowUp}{ArrowDown}{/Meta}");

  expect(reachedApp).toEqual(["ArrowUp", "ArrowDown"]);
});

const babysit: ServerProviderSkill = {
  name: "babysit",
  path: "/skills/babysit/SKILL.md",
  enabled: true,
};

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    setImeComposition: (text: string) => Promise<void>;
    commitImeText: (text: string) => Promise<void>;
  }
}

function Composer({
  editorRef,
  value,
  richTextEnabled,
  skills,
  onChange,
  placeholder = "",
  placeholderSuffix,
  onCommandKeyDown,
  disabled = false,
}: {
  editorRef?: ComposerPromptEditorProps["editorRef"];
  value: string;
  richTextEnabled: boolean;
  skills: ReadonlyArray<ServerProviderSkill>;
  onChange?: ComposerPromptEditorProps["onChange"] | undefined;
  placeholder?: string;
  placeholderSuffix?: ComposerPromptEditorProps["placeholderSuffix"];
  onCommandKeyDown?: ComposerPromptEditorProps["onCommandKeyDown"];
  disabled?: boolean;
}) {
  const [prompt, setPrompt] = useState({ value, cursor: value.length });
  return (
    <ComposerPromptEditor
      editorRef={editorRef ?? createRef<ComposerPromptEditorHandle>()}
      value={prompt.value}
      cursor={prompt.cursor}
      richTextEnabled={richTextEnabled}
      contextRecords={new Map()}
      skills={skills}
      disabled={disabled}
      placeholder={placeholder}
      placeholderSuffix={placeholderSuffix}
      onChange={(...args) => {
        setPrompt({ value: args[0], cursor: args[1] });
        onChange?.(...args);
      }}
      onPaste={() => {}}
      {...(onCommandKeyDown ? { onCommandKeyDown } : {})}
    />
  );
}

function composer(
  value: string,
  richTextEnabled = true,
  skills: ReadonlyArray<ServerProviderSkill> = [],
  onChange?: ComposerPromptEditorProps["onChange"],
  onCommandKeyDown?: ComposerPromptEditorProps["onCommandKeyDown"],
) {
  return (
    <Composer
      value={value}
      richTextEnabled={richTextEnabled}
      skills={skills}
      onChange={onChange}
      onCommandKeyDown={onCommandKeyDown}
    />
  );
}

function editorIn(container: HTMLElement) {
  const element = container.querySelector<HTMLElement & { editor: Editor }>(".tiptap");
  if (!element) throw new Error("Composer did not mount");
  return element.editor;
}

it("distinguishes text edits from caret moves in change notifications", async () => {
  const onChange = vi.fn<ComposerPromptEditorProps["onChange"]>();
  await using screen = await mountEditor("", true, [], onChange);
  await act(async () => {
    screen.editor.commands.focus("end");
  });
  await vi.waitFor(() => expect(document.activeElement).toBe(screen.editor.view.dom));
  await userEvent.keyboard("/mod ab");
  expect(onChange.mock.lastCall?.[0]).toBe("/mod ab");
  expect(onChange.mock.lastCall?.[5]).toBe(true);

  await userEvent.keyboard("{ArrowLeft}");
  expect(onChange.mock.lastCall?.[0]).toBe("/mod ab");
  expect(onChange.mock.lastCall?.[5]).toBe(false);
});

it.each([
  { value: "`see #4 more`", suppressed: true },
  { value: "```text\nsee #4", suppressed: true },
  { value: "see #4 more", suppressed: false },
  { value: "`see` #4 more", suppressed: false },
])("suppresses triggers typed inside inline code in $value", async ({ value, suppressed }) => {
  const onChange = vi.fn<ComposerPromptEditorProps["onChange"]>();
  await using screen = await mountEditor(value, true, [], onChange);
  const { editor } = screen;
  await act(async () => {
    let caret = -1;
    editor.state.doc.descendants((node, pos) => {
      const index = node.isText ? (node.text ?? "").indexOf("#4") : -1;
      if (index >= 0) caret = pos + index + 2;
    });
    editor.commands.setTextSelection(caret);
    typeText(editor, caret, caret, "2");
  });
  expect(onChange.mock.lastCall?.[0]).toBe(value.replace("#4", "#42"));
  expect(onChange.mock.lastCall?.[3]).toBe(suppressed);
});

async function mountEditor(...props: Parameters<typeof composer>) {
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(await render(composer(...props)));
  const editor = editorIn(screen.container);
  const environment = stack.move();
  return Object.assign(screen, {
    [Symbol.asyncDispose]: () => environment.disposeAsync(),
    editor,
    /** Rerenders the same composer with new props, as a parent would. */
    update: async (...next: Parameters<typeof composer>) => {
      await screen.rerender(composer(...next));
      return editorIn(screen.container);
    },
  });
}

async function replaceDomText(editor: Editor, text: string, isComposing = false) {
  await act(async () => {
    const node = editor.view.dom.querySelector("p")?.firstChild;
    if (!(node instanceof Text)) throw new Error("Composition text is missing");
    node.data = text;
    window.getSelection()?.collapse(node, text.length);
    if (isComposing) {
      editor.view.dom.dispatchEvent(new CompositionEvent("compositionupdate", { data: text }));
    }
    editor.view.dom.dispatchEvent(
      new InputEvent("input", {
        inputType: isComposing ? "insertCompositionText" : "insertText",
        data: text,
        isComposing,
      }),
    );
  });
}

function typeText(editor: Editor, from: number, to: number, text: string) {
  const insert = () => editor.state.tr.insertText(text, from, to);
  if (
    !editor.view.someProp("handleTextInput", (handler) =>
      handler(editor.view, from, to, text, insert),
    )
  ) {
    editor.view.dispatch(insert());
  }
}

function textWithMark(editor: Editor, name: string) {
  const text: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.isText && node.marks.some((mark) => mark.type.name === name)) {
      text.push(node.textContent);
    }
  });
  return text;
}

it.each([
  { value: "clean _build and node", code: [] },
  { value: "clean `_build` and `node", code: ["_build"] },
])("keeps a typed underscore literal after $value", async ({ value, code }) => {
  await using screen = await mountEditor(value);
  const { editor } = screen;
  await act(async () => {
    editor.commands.focus("end");
    const { from, to } = editor.state.selection;
    typeText(editor, from, to, "_");
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe(`${value}_`);
  expect(textWithMark(editor, "italic")).toEqual([]);
  expect(textWithMark(editor, "code")).toEqual(code);
});

it.each([
  { word: "ship", prefix: "", source: ["**ship**"] },
  { word: "path\\", prefix: "", source: [] },
  { word: "2*3", prefix: "", source: [] },
  { word: "b", prefix: "*", source: [] },
  { word: "word", prefix: "\\\\*", source: [] },
  { word: "word", prefix: "\\\\**", source: [] },
  { word: "word", prefix: "\\", source: [] },
  { word: "word", prefix: "\\\\", source: ["**word**"] },
  { word: "word", prefix: "\\\\\\", source: [] },
  {
    word: "word",
    prefix: "`path\\`",
    prefixText: "path\\",
    source: ["**word**"],
    code: ["path\\"],
  },
])(
  "bolds $word after '$prefix' with Mod+B only when text is selected",
  async ({ word, prefix, prefixText = prefix, source, code = [] }) => {
    const value = `${prefix}${word} it`;
    await using screen = await mountEditor(value);
    const { editor } = screen;
    const modB = isMacPlatform(navigator.platform) ? "{Meta>}b{/Meta}" : "{Control>}b{/Control}";
    await act(async () => {
      editor.commands.focus("end");
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
    await userEvent.keyboard(modB);
    expect(editor.state.storedMarks).toBeNull();

    await act(async () => {
      editor.commands.setTextSelection({
        from: prefixText.length + 1,
        to: prefixText.length + word.length + 1,
      });
    });
    await userEvent.keyboard(modB);
    await vi.waitFor(() =>
      expect(serializeEditorDoc(editor.state.doc).value).toBe(`${prefix}**${word}** it`),
    );
    expect(textWithMark(editor, "markdownSource")).toEqual(source);
    const depth = undoDepth(editor.state);
    await userEvent.keyboard("{End}");
    expect(serializeEditorDoc(editor.state.doc).value).toBe(`${prefix}**${word}** it`);
    expect(textWithMark(editor, "bold")).toEqual([word]);
    expect(textWithMark(editor, "code")).toEqual(code);
    expect(undoDepth(editor.state)).toBe(depth);
    await act(async () => {
      editor.commands.setTextSelection({
        from: prefixText.length + 1,
        to: prefixText.length + word.length + 1,
      });
    });

    await userEvent.keyboard(modB);
    await vi.waitFor(() => expect(serializeEditorDoc(editor.state.doc).value).toBe(value));
  },
);

it.each([false, true])(
  "composes an umlaut without wrapping the preedit text (rich text: %s)",
  async (richTextEnabled) => {
    // The middle dot stands in for the provisional text shown by the Compose key.
    await using screen = await mountEditor("·", richTextEnabled);
    const { editor } = screen;
    await act(async () => {
      editor.view.focus();
      editor.view.dom.dispatchEvent(new CompositionEvent("compositionstart"));
    });
    await replaceDomText(editor, '"', true);
    expect(serializeEditorDoc(editor.state.doc).value).toBe('"');
    await replaceDomText(editor, "ö", true);
    await act(async () => {
      editor.view.dom.dispatchEvent(new CompositionEvent("compositionend", { data: "ö" }));
    });
    expect(serializeEditorDoc(editor.state.doc).value).toBe("ö");
  },
);

it.each([
  { code: "echo @prod next", from: 11, to: 16, expected: "echo @prod( next)" },
  { code: "echo next @prod", from: 1, to: 11, expected: "(echo next )@prod" },
])(
  "wraps selected code next to a literal mention in $code",
  async ({ code, from, to, expected }) => {
    await using screen = await mountEditor(`\`\`\`\n${code}\n\`\`\``);
    const { editor } = screen;
    await act(async () => {
      editor.commands.setTextSelection({ from, to });
      typeText(editor, from, to, "(");
    });
    expect(serializeEditorDoc(editor.state.doc).value).toBe(`\`\`\`\n${expected}\n\`\`\``);
  },
);

it("leaves an Escape the composer does not handle unclaimed for app commands", async () => {
  const reached: boolean[] = [];
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") reached.push(event.defaultPrevented);
  };
  window.addEventListener("keydown", onKeyDown);
  using _listener = { [Symbol.dispose]: () => window.removeEventListener("keydown", onKeyDown) };
  let composerClaims = false;
  await using screen = await mountEditor("", true, [], undefined, () => composerClaims);
  const { editor } = screen;
  await act(async () => {
    editor.commands.focus();
  });
  await vi.waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
  await userEvent.keyboard("{Escape}");
  expect(reached).toEqual([false]);
  composerClaims = true;
  await userEvent.keyboard("{Escape}");
  expect(reached).toEqual([false]);
});

it("leaves an Escape to the input method while the editor is composing", async () => {
  const reached: boolean[] = [];
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") reached.push(event.defaultPrevented);
  };
  window.addEventListener("keydown", onKeyDown);
  using _listener = { [Symbol.dispose]: () => window.removeEventListener("keydown", onKeyDown) };
  let composerCalls = 0;
  await using screen = await mountEditor("", true, [], undefined, () => {
    composerCalls += 1;
    return false;
  });
  const { editor } = screen;
  await act(async () => {
    editor.view.focus();
    editor.view.dom.dispatchEvent(new CompositionEvent("compositionstart"));
  });
  expect(editor.view.composing).toBe(true);
  // Some browsers report isComposing false on an Escape the input method still owns.
  await act(async () => {
    editor.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        keyCode: 27,
        isComposing: false,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(composerCalls).toBe(0);
  expect(reached.every((claimed) => claimed)).toBe(true);
});

it("keeps replacement behavior at a prose mention boundary", async () => {
  await using screen = await mountEditor("echo @prod next");
  const { editor } = screen;
  await act(async () => {
    editor.commands.setTextSelection({ from: 7, to: 12 });
    typeText(editor, 7, 12, "(");
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe("echo @prod(");
});

it.each([
  { richText: true, composing: true, text: '"', expected: '"' },
  { richText: true, composing: false, text: "*", expected: "*word*" },
  { richText: false, composing: false, text: "*", expected: "*" },
])("replaces or surrounds selected text: %j", async ({ richText, composing, text, expected }) => {
  await using screen = await mountEditor("word", richText);
  const { editor } = screen;
  await act(async () => {
    editor.commands.setTextSelection({ from: 1, to: 5 });
    if (composing) editor.view.dom.dispatchEvent(new CompositionEvent("compositionstart"));
    typeText(editor, 1, 5, text);
  });
  await vi.waitFor(() => expect(serializeEditorDoc(editor.state.doc).value).toBe(expected));
});

it.each([
  { at: "inside bold", selection: 5, composed: "**bo漢ld** after", bold: ["bo漢ld"] },
  {
    at: "over the opening markers",
    selection: { from: 1, to: 3 },
    composed: "漢bold** after",
    bold: [],
  },
  { at: "after the closing markers", selection: 9, composed: "**bold**漢 after", bold: ["bold"] },
])("undoes composition $at in revealed Markdown through the earlier paste", async (row) => {
  await using screen = await mountEditor("");
  const { editor } = screen;
  const value = () => serializeEditorDoc(editor.state.doc).value;
  await act(async () => {
    editor.view.focus();
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "**bold** after");
    editor.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true }));
    editor.commands.insertContent("!");
    editor.commands.undo();
    editor.commands.setTextSelection(3);
  });
  expect(value()).toBe("**bold** after");
  expect(textWithMark(editor, "markdownSource")).toEqual(["**bold**"]);
  await act(async () => {
    editor.commands.setTextSelection(row.selection);
    editor.view.dom.dispatchEvent(new CompositionEvent("compositionstart"));
    editor.view.dom.dispatchEvent(new CompositionEvent("compositionend", { data: "" }));
  });
  expect([undoDepth(editor.state), redoDepth(editor.state)]).toEqual([1, 1]);
  await act(async () => {
    editor.view.dom.dispatchEvent(new CompositionEvent("compositionstart"));
    editor.view.dispatch(editor.state.tr.insertText("漢").setMeta("composition", 2));
    editor.view.dom.dispatchEvent(new CompositionEvent("compositionend", { data: "漢" }));
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  });
  expect(value()).toBe(row.composed);
  await act(async () => {
    editor.commands.undo();
  });
  expect(value()).toBe("**bold** after");
  await act(async () => {
    editor.commands.undo();
  });
  expect(value()).toBe("");
  await act(async () => {
    editor.commands.redo();
    editor.commands.redo();
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  });
  expect(value()).toBe(row.composed);
  expect(textWithMark(editor, "bold")).toEqual(row.bold);
});

it.each([false, true])(
  "keeps the preedit DOM through repeated pinyin Backspace and a delayed controlled echo (rich text: %s)",
  async (richTextEnabled) => {
    let echo = () => {};
    let commit = () => {};
    let pending = { value: "nihao", cursor: 5 };
    let delayed = pending;
    function DelayedComposer() {
      const [prompt, setPrompt] = useState(pending);
      useEffect(() => {
        echo = () => setPrompt(delayed);
        commit = () => setPrompt(pending);
      }, []);
      return (
        <ComposerPromptEditor
          editorRef={createRef<ComposerPromptEditorHandle>()}
          value={prompt.value}
          cursor={prompt.cursor}
          richTextEnabled={richTextEnabled}
          contextRecords={new Map()}
          skills={[]}
          disabled={false}
          placeholder=""
          onChange={(value, cursor) => {
            pending = { value, cursor };
          }}
          onPaste={() => {}}
        />
      );
    }
    await using screen = await render(<DelayedComposer />);
    const editor = editorIn(screen.container);
    await act(async () => {
      editor.view.focus();
      editor.view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    });
    const node = editor.view.dom.querySelector("p")!.firstChild;
    for (const text of ["niha", "nih"]) {
      delayed = pending;
      await act(async () => {
        editor.view.dom.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Backspace",
            code: "Backspace",
            keyCode: 229,
            isComposing: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await replaceDomText(editor, text, true);
      await vi.waitFor(() => expect(serializeEditorDoc(editor.state.doc).value).toBe(text));
      expect(pending.value).toBe(text);
      await act(async () => echo());
      expect(editor.view.dom.querySelector("p")!.firstChild).toBe(node);
      expect(editor.view.dom.textContent).toBe(text);
      expect(editor.view.composing).toBe(true);
    }
    await replaceDomText(editor, "你好", true);
    await act(async () => {
      commit();
      editor.view.dom.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "你好" }),
      );
    });
    expect(serializeEditorDoc(editor.state.doc).value).toBe("你好");
    expect(document.activeElement).toBe(editor.view.dom);
    await userEvent.keyboard("{Backspace}");
    await vi.waitFor(() => expect(serializeEditorDoc(editor.state.doc).value).toBe("你"));
  },
);

it("defers an external draft replacement until composition ends", async () => {
  const prompt = (value: string) => (
    <ComposerPromptEditor
      editorRef={createRef<ComposerPromptEditorHandle>()}
      value={value}
      cursor={value.length}
      contextRecords={new Map()}
      skills={[]}
      disabled={false}
      placeholder=""
      onChange={() => {}}
      onPaste={() => {}}
    />
  );
  await using screen = await render(prompt("nihao"));
  const editor = editorIn(screen.container);
  await act(async () => {
    editor.view.focus();
    editor.view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  });
  await screen.rerender(prompt("replacement"));
  expect(editor.view.dom.textContent).toBe("nihao");
  await act(async () => {
    editor.view.dom.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true, data: "nihao" }),
    );
  });
  await vi.waitFor(() => expect(editor.view.dom.textContent).toBe("replacement"));
});

it.each([
  { richTextEnabled: false, value: "" },
  { richTextEnabled: true, value: "" },
  { richTextEnabled: false, value: "前文 " },
  { richTextEnabled: true, value: "前文 " },
])(
  "keeps native pinyin composition active through repeated Backspace (rich text: $richTextEnabled, prefix: '$value')",
  async ({ richTextEnabled, value }) => {
    await using screen = await mountEditor(value, richTextEnabled);
    const { editor } = screen;
    const compositionStart = vi.fn();
    const compositionEnd = vi.fn();
    editor.view.dom.addEventListener("compositionstart", compositionStart);
    editor.view.dom.addEventListener("compositionend", compositionEnd);
    await act(async () => editor.view.focus());
    await commands.setImeComposition("nihao");
    await vi.waitFor(() =>
      expect(serializeEditorDoc(editor.state.doc).value).toBe(`${value}nihao`),
    );
    for (const text of ["niha", "nih", "ni", "n"]) {
      const event = new KeyboardEvent("keydown", {
        key: "Backspace",
        code: "Backspace",
        keyCode: 229,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      });
      editor.view.dom.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      await commands.setImeComposition(text);
      await vi.waitFor(() =>
        expect(serializeEditorDoc(editor.state.doc).value).toBe(`${value}${text}`),
      );
      expect(editor.view.dom.textContent).toBe(`${value}${text}`);
      expect(editor.view.composing).toBe(true);
      expect(compositionStart).toHaveBeenCalledOnce();
      expect(compositionEnd).not.toHaveBeenCalled();
    }
    await commands.setImeComposition("nihao");
    await commands.commitImeText("你好");
    await vi.waitFor(() => expect(serializeEditorDoc(editor.state.doc).value).toBe(`${value}你好`));
    expect(editor.view.composing).toBe(false);
    expect(compositionEnd).toHaveBeenCalledOnce();
    await userEvent.keyboard("{Backspace}{Backspace}");
    await vi.waitFor(() => expect(serializeEditorDoc(editor.state.doc).value).toBe(value));
  },
);

it.each([false, true])(
  "can cancel native pinyin composition after deleting its final character (rich text: %s)",
  async (richTextEnabled) => {
    await using screen = await mountEditor("前文 ", richTextEnabled);
    const { editor } = screen;
    const compositionStart = vi.fn();
    const compositionEnd = vi.fn();
    editor.view.dom.addEventListener("compositionstart", compositionStart);
    editor.view.dom.addEventListener("compositionend", compositionEnd);
    await act(async () => editor.view.focus());
    for (const text of ["ni", "n", ""]) {
      await commands.setImeComposition(text);
      await vi.waitFor(() =>
        expect(serializeEditorDoc(editor.state.doc).value).toBe(`前文 ${text}`),
      );
    }
    expect(editor.view.composing).toBe(false);
    expect(compositionStart).toHaveBeenCalledOnce();
    expect(compositionEnd).toHaveBeenCalledOnce();
    await commands.setImeComposition("hao");
    await commands.commitImeText("好");
    await vi.waitFor(() => expect(serializeEditorDoc(editor.state.doc).value).toBe("前文 好"));
  },
);

it("skips only inert transactions during composition", async () => {
  await using screen = await mountEditor("nihao");
  const { editor } = screen;
  await act(async () => {
    editor.view.focus();
    editor.view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  });
  const onTransaction = vi.fn();
  editor.on("transaction", onTransaction);
  await act(async () => editor.view.dispatch(editor.state.tr));
  expect(onTransaction).not.toHaveBeenCalled();
  for (const buildTransaction of [
    () => editor.state.tr.setMeta("addToHistory", false),
    () => editor.state.tr.setSelection(editor.state.selection),
    () => editor.state.tr.scrollIntoView(),
    () => editor.state.tr.insertText("你好"),
    () => editor.state.tr.setStoredMarks([]),
  ]) {
    const transaction = buildTransaction();
    await act(async () => editor.view.dispatch(transaction));
    expect(onTransaction).toHaveBeenCalledWith(expect.objectContaining({ transaction }));
  }
  await act(async () => {
    editor.view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  });
  onTransaction.mockClear();
  const transaction = editor.state.tr;
  await act(async () => editor.view.dispatch(transaction));
  expect(onTransaction).toHaveBeenCalledWith(expect.objectContaining({ transaction }));
});

it("leaves IME fallback key events to the browser without running composer commands", async () => {
  const onCommandKeyDown = vi.fn(() => false);
  await using screen = await render(
    <ComposerPromptEditor
      editorRef={createRef<ComposerPromptEditorHandle>()}
      value="nihao"
      cursor={5}
      contextRecords={new Map()}
      skills={[]}
      disabled={false}
      placeholder=""
      onChange={() => {}}
      onCommandKeyDown={onCommandKeyDown}
      onPaste={() => {}}
    />,
  );
  const editor = editorIn(screen.container);
  for (const composition of [
    { isComposing: true, keyCode: 8 },
    { isComposing: false, keyCode: 229 },
  ]) {
    const event = new KeyboardEvent("keydown", {
      key: "Backspace",
      code: "Backspace",
      bubbles: true,
      cancelable: true,
      ...composition,
    });
    editor.view.dom.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(onCommandKeyDown).not.toHaveBeenCalled();
});

it.each(["Check why __init__ is called twice", "a _note_ here"])(
  "restores the typed underscores of the draft %j",
  async (value) => {
    await using screen = await mountEditor(value);
    expect(screen.editor.state.doc.textContent).toBe(value);
  },
);

it("italicizes a selection beside a restored double-underscore identifier", async () => {
  await using screen = await mountEditor("why __init__");
  const { editor } = screen;
  await act(async () => {
    editor.commands.setTextSelection({ from: 1, to: 4 });
    typeText(editor, 1, 4, "*");
  });
  await act(async () => {
    editor.commands.focus("end");
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe("*why* __init__");
  expect(textWithMark(editor, "italic")).toEqual(["why"]);
});

it("shows and parses back the markers of a restored styled identifier", async () => {
  const value = "*__init__* after";
  await using screen = await mountEditor(value);
  const { editor } = screen;
  await act(async () => {
    editor.commands.focus(3);
  });
  expect(textWithMark(editor, "markdownSource")).toEqual([value.slice(0, 10)]);
  await act(async () => {
    editor.commands.focus("end");
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe(value);
  expect(textWithMark(editor, "italic")).toEqual(["__init__"]);
});

it("keeps unknown dollar names editable when restoring and pasting a draft", async () => {
  const value = "echo $HOME $PATH $anything $notaskill $20 $20k $babysit ";
  await using screen = await mountEditor(value, true, [babysit]);
  const { editor } = screen;
  expect(editor.state.doc.textContent).toBe(value.replace("$babysit", ""));
  expect(serializeEditorDoc(editor.state.doc).value).toBe(value);
  await act(async () => {
    editor.commands.setTextSelection("echo $HO".length + 1);
    editor.commands.insertContent("X");
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe(value.replace("$HOME", "$HOXME"));
  await act(async () => {
    editor.commands.selectAll();
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", value);
    editor.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true }));
  });
  expect(editor.state.doc.textContent).toBe(value.replace("$babysit", ""));
  expect(serializeEditorDoc(editor.state.doc).value).toBe(value);
});

it("keeps the caret inside unknown dollar text across rich and plain remounts", async () => {
  const value = "echo $HOME now";
  await using screen = await mountEditor(value);
  let { editor } = screen;
  await act(async () => {
    editor.commands.setTextSelection("echo $HO".length + 1);
  });
  editor = await screen.update(value, false);
  await act(async () => {
    editor.commands.insertContent("X");
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe("echo $HOXME now");
  editor = await screen.update(value, true);
  await act(async () => {
    editor.commands.insertContent("Y");
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe("echo $HOXYME now");
});

it.each([
  { selection: 5, prefix: "**bo", suffix: "ld** after", bold: ["bo你好ld"] },
  { selection: { from: 1, to: 3 }, prefix: "", suffix: "bold** after", bold: [] },
  { selection: 9, prefix: "**bold**", suffix: " after", bold: ["bold"] },
])("keeps native pinyin preedit intact in revealed source at $selection", async (row) => {
  await using screen = await mountEditor("");
  const { editor } = screen;
  const value = () => serializeEditorDoc(editor.state.doc).value;
  await focusAt(editor, "end");
  await act(async () => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "**bold** after");
    editor.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true }));
    editor.commands.insertContent("!");
    editor.commands.undo();
    editor.commands.setTextSelection(3);
    editor.commands.setTextSelection(row.selection);
  });
  expect([undoDepth(editor.state), redoDepth(editor.state)]).toEqual([1, 1]);
  const compositionStart = vi.fn();
  const compositionEnd = vi.fn();
  editor.view.dom.addEventListener("compositionstart", compositionStart);
  editor.view.dom.addEventListener("compositionend", compositionEnd);
  for (const text of ["nihao", "niha", "nih", "ni", "n"]) {
    await commands.setImeComposition(text);
    await vi.waitFor(() => expect(value()).toBe(`${row.prefix}${text}${row.suffix}`));
    expect(editor.view.composing).toBe(true);
    expect(compositionStart).toHaveBeenCalledOnce();
    expect(compositionEnd).not.toHaveBeenCalled();
    const event = new KeyboardEvent("keydown", {
      key: "Backspace",
      keyCode: 229,
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    editor.view.dom.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
  await commands.commitImeText("你好");
  await vi.waitFor(() => expect(value()).toBe(`${row.prefix}你好${row.suffix}`));
  expect(compositionEnd).toHaveBeenCalledOnce();
  await userEvent.keyboard("{End}");
  expect(textWithMark(editor, "bold")).toEqual(row.bold);
  await act(async () => editor.commands.undo());
  expect(value()).toBe("**bold** after");
  await act(async () => editor.commands.undo());
  expect(value()).toBe("");
  await act(async () => {
    editor.commands.redo();
    editor.commands.redo();
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  });
  expect(value()).toBe(`${row.prefix}你好${row.suffix}`);
  expect(textWithMark(editor, "bold")).toEqual(row.bold);
});

it.each([false, true])(
  "keeps a %s source selection across reveal and serialization",
  async (reverse) => {
    const value = "**first** and *second* end";
    await using screen = await mountEditor(value);
    const { editor } = screen;
    await act(async () => {
      editor.commands.setTextSelection(reverse ? { from: 17, to: 1 } : { from: 1, to: 17 });
    });
    const { selection } = editor.state;
    expect(selection.anchor > selection.head).toBe(reverse);
    expect(editor.state.doc.textBetween(selection.from, selection.to)).toBe(
      "**first** and *second*",
    );
    expect(serializeEditorDoc(editor.state.doc).value).toBe(value);
    await act(async () => {
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    });
    expect(textWithMark(editor, "bold")).toEqual(["first"]);
    expect(textWithMark(editor, "italic")).toEqual(["second"]);
    expect(undoDepth(editor.state)).toBe(0);
  },
);

async function focusAt(editor: Editor, position: number | "end") {
  using _timers = fakeTimers();
  await act(async () => {
    editor.commands.focus(position);
  });
  await vi.waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
  vi.runOnlyPendingTimers();
}

it("reopens a long draft scrolled to its caret without taking focus", async () => {
  // App CSS is not loaded here; give the editor its own scroll box.
  const style = document.head.appendChild(document.createElement("style"));
  // The bottom padding stands in for space reserved under overlaid controls.
  style.textContent =
    ".composer-tiptap { max-height: 120px; overflow-y: auto; padding-bottom: 48px; }";
  using _style = { [Symbol.dispose]: () => style.remove() };
  const value = Array.from({ length: 40 }, (_, line) => `line ${line + 1}`).join("\n");
  await using screen = await mountEditor(value);
  const { editor } = screen;
  const scroller = editor.view.dom;
  await vi.waitFor(() => expect(scroller.scrollTop).toBeGreaterThan(0));
  expect(document.activeElement).not.toBe(scroller);
  const caret = editor.view.coordsAtPos(editor.state.selection.head);
  expect(caret.bottom).toBeLessThanOrEqual(scroller.getBoundingClientRect().bottom - 48 + 1);
});

it.each(["none", "caret", "selection"] as const)(
  "keeps the reading position when a draft rewraps (focus: %s)",
  async (focus) => {
    const focused = focus !== "none";
    const value = "A long wrapped paragraph should keep the sentence being read in view. ".repeat(
      100,
    );
    const style = document.head.appendChild(document.createElement("style"));
    style.textContent = ".composer-tiptap { width: 700px; max-height: 160px; overflow-y: auto; }";
    using _style = { [Symbol.dispose]: () => style.remove() };
    await using screen = await mountEditor(value);
    const { editor } = screen;
    const scroller = editor.view.dom;
    await vi.waitFor(() => expect(scroller.scrollTop).toBeGreaterThan(500));
    if (focused) await focusAt(editor, 2000);
    scroller.scrollTop = 300;
    scroller.dispatchEvent(new Event("scroll"));
    const box = scroller.getBoundingClientRect();
    const position = editor.view.posAtCoords({
      left: box.left + box.width / 2,
      top: box.top + 25,
    })!;
    const before = editor.view.coordsAtPos(position.pos).top - box.top;
    if (focused) await focusAt(editor, position.pos);
    if (focus === "selection") {
      editor.commands.setTextSelection({ from: position.pos, to: position.pos + 20 });
    }
    document.dispatchEvent(new Event("selectionchange"));
    const selection = editor.state.selection.toJSON();
    for (const width of [420, 700]) {
      // The panel toggle shortcut reaches the focused editor before the width changes.
      if (focused) {
        scroller.dispatchEvent(
          new KeyboardEvent("keydown", { key: "b", ctrlKey: true, altKey: true, bubbles: true }),
        );
      }
      scroller.style.width = `${width}px`;
      await vi.waitFor(() => {
        const after =
          editor.view.coordsAtPos(position.pos).top - scroller.getBoundingClientRect().top;
        expect(Math.abs(after - before)).toBeLessThan(25);
      });
      expect(editor.state.selection.toJSON()).toEqual(selection);
      expect(editor.view.hasFocus()).toBe(focused);
    }
  },
);

describe("Markdown markers around styled text", () => {
  it.each([
    { keys: "{Backspace}", expected: "**** after" },
    { keys: "X", expected: "**X** after" },
  ])("keeps a styled chip selected for $keys when showing source", async ({ keys, expected }) => {
    await using screen = await mountEditor("$babysit after", true, [babysit]);
    const { editor } = screen;
    await focusAt(editor, "end");
    await act(async () => {
      editor.view.dispatch(editor.state.tr.addMark(1, 2, editor.schema.marks.bold!.create()));
    });
    expect(editor.state.doc.nodeAt(1)?.type.name).toBe("composer-skill");
    await act(async () => {
      editor.commands.setNodeSelection(1);
    });
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    expect((editor.state.selection as NodeSelection).node.type.name).toBe("composer-skill");
    await userEvent.keyboard(keys);
    await userEvent.keyboard("{End}");
    await vi.waitFor(() => expect(serializeEditorDoc(editor.state.doc).value).toBe(expected));
  });

  it.each([
    {
      name: "deleting the opening markers removes bold",
      value: "**bold** after",
      caret: 1,
      keys: "{Delete}{Delete}",
      expected: "bold** after",
      marks: {},
    },
    {
      name: "turning ** into * makes it italic",
      value: "**bold** after",
      caret: 1,
      keys: "{Delete}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{Delete}",
      expected: "*bold* after",
      marks: { italic: ["bold"] },
    },
    {
      name: "backspacing from the closing edge keeps italic",
      value: "**bold** after",
      caret: 1,
      keys: async (editor: Editor) => {
        await userEvent.keyboard("{Delete}");
        await vi.waitFor(() => expect(editor.state.doc.textContent).toBe("*bold** after"));
        for (let position = 2; position <= 8; position += 1) {
          await userEvent.keyboard("{ArrowRight}");
          await vi.waitFor(() => expect(editor.state.selection.from).toBe(position));
        }
        await userEvent.keyboard("{Backspace}");
        await vi.waitFor(() =>
          expect(serializeEditorDoc(editor.state.doc).value).toBe("*bold* after"),
        );
      },
      expected: "*bold* after",
      marks: { italic: ["bold"] },
    },
    {
      name: "retyping deleted closing markers restores bold",
      value: "**bold** after",
      caret: 3,
      keys: "{ArrowRight}{ArrowRight}{Delete}{Delete}**",
      expected: "**bold** after",
      marks: { bold: ["bold"] },
    },
    {
      name: "retyping the closing backtick restores code",
      value: "`code` after",
      caret: 3,
      keys: "{ArrowRight}{ArrowRight}{Delete}`",
      expected: "`code` after",
      marks: { code: ["code"] },
    },
    {
      name: "retyping the closing star restores italic",
      value: "*word* after",
      caret: 3,
      keys: "{ArrowRight}{ArrowRight}{Delete}*",
      expected: "*word* after",
      marks: { italic: ["word"] },
    },
    {
      name: "retyping the closing tildes restores strike",
      value: "~~word~~ after",
      caret: 3,
      keys: "{ArrowRight}{ArrowRight}{Delete}{Delete}~~",
      expected: "~~word~~ after",
      marks: { strike: ["word"] },
    },
    {
      name: "deleting a backtick removes inline code",
      value: "`code` after",
      caret: 1,
      keys: "{Delete}",
      expected: "code` after",
      marks: {},
    },
    {
      name: "deleting strike delimiters removes strike",
      value: "~~word~~ after",
      caret: 1,
      keys: "{Delete}{Delete}",
      expected: "word~~ after",
      marks: {},
    },
    {
      name: "wrapping shown source with typed delimiters nests its style",
      value: "**bold** after",
      caret: 3,
      keys: async (editor: Editor) => {
        await act(async () => editor.commands.setTextSelection({ from: 3, to: 7 }));
        await userEvent.keyboard("_");
      },
      expected: "***bold*** after",
      marks: { bold: ["bold"], italic: ["bold"] },
    },
    {
      name: "a line break inside bold keeps both halves bold",
      value: "**bold** after",
      caret: 3,
      keys: "{Shift>}{Enter}{/Shift}",
      expected: "**bo**\n**ld** after",
      marks: { bold: ["bo", "ld"] },
    },
    {
      name: "a line break after typed inline code leaves the next line plain",
      value: "",
      caret: 1,
      keys: "`Test`{Shift>}{Enter}{/Shift}f",
      expected: "`Test`\nf",
      marks: { code: ["Test"] },
    },
    {
      name: "a line break after typed bold leaves the next line plain",
      value: "",
      caret: 1,
      keys: "**Test**{Shift>}{Enter}{/Shift}f",
      expected: "**Test**\nf",
      marks: { bold: ["Test"] },
    },
    {
      name: "Mod+B without a selection after typed bold leaves the next line plain",
      value: "",
      caret: 1,
      keys: `**Test**${isMacPlatform(navigator.platform) ? "{Meta>}b{/Meta}" : "{Control>}b{/Control}"}{Shift>}{Enter}{/Shift}f`,
      expected: "**Test**\nf",
      marks: { bold: ["Test"] },
    },
    {
      name: "splitting a list item inside bold keeps both halves bold",
      value: "- **bold** after",
      caret: 5,
      keys: "{Enter}",
      expected: "- **bo**\n- **ld** after",
      marks: { bold: ["bo", "ld"] },
    },
  ])("edits the markers as text: $name", async ({ value, caret, keys, expected, marks }) => {
    await using screen = await mountEditor(value);
    const { editor } = screen;
    await focusAt(editor, caret);
    if (typeof keys === "string") await userEvent.keyboard(keys);
    else await keys(editor);
    await userEvent.keyboard("{End}");
    await vi.waitFor(() => expect(serializeEditorDoc(editor.state.doc).value).toBe(expected));
    for (const name of ["bold", "italic", "strike", "code"] as const) {
      expect(textWithMark(editor, name)).toEqual(marks[name as keyof typeof marks] ?? []);
    }
  });

  it.each([
    { pasted: "X", expected: "**helloXworld** after", bold: ["helloXworld"] },
    { pasted: "*new*", expected: "**hello*new*world** after", bold: ["hello", "new", "world"] },
    {
      pasted: "one\ntwo",
      expected: "**hello**\none\ntwo\n**world** after",
      bold: ["hello", "world"],
    },
    {
      pasted: "<script>alert(1)</script>",
      expected: "**hello<script>alert(1)</script>world** after",
      bold: ["hello<script>alert(1)</script>world"],
    },
  ])(
    "preserves Markdown when pasting $pasted into shown source",
    async ({ pasted, expected, bold }) => {
      await using screen = await mountEditor("**helloworld** after");
      const { editor } = screen;
      await focusAt(editor, "hello".length + 1);
      await act(async () => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", pasted);
        editor.view.dom.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, cancelable: true }),
        );
        editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      });
      expect(serializeEditorDoc(editor.state.doc).value).toBe(expected);
      expect(textWithMark(editor, "bold")).toEqual(bold);
      expect(editor.view.dom.querySelector("script")).toBeNull();
      await act(async () => editor.commands.undo());
      expect(serializeEditorDoc(editor.state.doc).value).toBe("**helloworld** after");
      await act(async () => {
        editor.commands.redo();
        editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      });
      expect(serializeEditorDoc(editor.state.doc).value).toBe(expected);
    },
  );

  it.each([
    "foo****bar",
    "foo____bar",
    "foo~~~~bar",
    "foo.****.bar",
    "foo.____.bar",
    "foo.~~~~.bar",
  ])(
    "keeps literal delimiter pairs when deleting the opening code backtick around %s",
    async (content) => {
      const original = `\`${content}\` after`;
      const expected = `${content}\` after`;
      await using screen = await mountEditor(original);
      const { editor } = screen;
      const value = () => serializeEditorDoc(editor.state.doc).value;
      await focusAt(editor, 1);
      expect(textWithMark(editor, "markdownSource")).toEqual([`\`${content}\``]);
      await userEvent.keyboard("{Delete}");
      expect(value()).toBe(expected);
      await userEvent.keyboard("{End}");
      expect(value()).toBe(expected);
      expect(editor.state.doc.textContent).toBe(expected);
      expect(undoDepth(editor.state)).toBe(1);
      await act(async () => {
        editor.commands.undo();
        editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      });
      expect(value()).toBe(original);
      await act(async () => {
        editor.commands.redo();
        editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      });
      expect(value()).toBe(expected);
      for (const name of ["bold", "italic", "strike", "code"]) {
        expect(textWithMark(editor, name)).toEqual([]);
      }
    },
  );

  describe.each(["", "before "])("pasting at source boundaries after %j", (prefix) => {
    it.each([
      { at: "outside the opener", from: 0, to: 0 },
      { at: "inside the opener", from: 1, to: 1 },
      { at: "after the opener", from: 2, to: 2 },
      { at: "inside the content", from: 4, to: 4 },
      { at: "before the closer", from: 6, to: 6 },
      { at: "inside the closer", from: 7, to: 7 },
      { at: "outside the closer", from: 8, to: 8 },
      { at: "over the opener", from: 0, to: 2 },
      { at: "over the reversed opener", from: 2, to: 0 },
      { at: "over the content", from: 2, to: 6 },
      { at: "over the closer", from: 6, to: 8 },
      { at: "over the reversed closer", from: 8, to: 6 },
      { at: "over the whole source", from: 0, to: 8 },
      { at: "over the closer and following space", from: 6, to: 9 },
    ])("replaces exactly $at and preserves the caret and undo", async ({ from, to }) => {
      const original = `${prefix}**bold** after`;
      const start = prefix.length + Math.min(from, to);
      const end = prefix.length + Math.max(from, to);
      const expected = `${original.slice(0, start)}X${original.slice(end)}`;
      await using screen = await mountEditor(original);
      const { editor } = screen;
      const value = () => serializeEditorDoc(editor.state.doc).value;
      await focusAt(editor, prefix.length + 1);
      await act(async () => {
        editor.commands.setTextSelection({
          from: prefix.length + from + 1,
          to: prefix.length + to + 1,
        });
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "X");
        editor.view.dom.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, cancelable: true }),
        );
      });
      expect(value()).toBe(expected);
      const map = serializeEditorDoc(editor.state.doc);
      expect(flatToMarkdown(map, pmToFlat(map, editor.state.selection.from))).toBe(start + 1);
      await userEvent.keyboard("{End}");
      expect(value()).toBe(expected);
      expect(undoDepth(editor.state)).toBe(1);
      await act(async () => editor.commands.undo());
      expect(value()).toBe(original);
      await act(async () => {
        editor.commands.redo();
        editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      });
      expect(value()).toBe(expected);
    });
  });

  it.each(["copy", "cut"])(
    "puts selected opening delimiters on the clipboard on %s",
    async (type) => {
      await using screen = await mountEditor("**bold** after");
      const { editor } = screen;
      await focusAt(editor, 1);
      const clipboardData = new DataTransfer();
      await act(async () => {
        editor.commands.setTextSelection({ from: 1, to: 3 });
        editor.view.dom.dispatchEvent(
          new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }),
        );
      });
      expect(clipboardData.getData("text/plain")).toBe("**");
      expect(serializeEditorDoc(editor.state.doc).value).toBe(
        type === "cut" ? "bold** after" : "**bold** after",
      );
      if (type === "cut") {
        await act(async () => editor.commands.undo());
        expect(serializeEditorDoc(editor.state.doc).value).toBe("**bold** after");
      }
    },
  );

  it.each([0, 1, 2, 4, 7, 8])("restores exact Markdown offset %s on focus", async (cursor) => {
    const editorRef = createRef<ComposerPromptEditorHandle>();
    await using screen = await render(
      <ComposerPromptEditor
        editorRef={editorRef}
        value="**bold** after"
        cursor={cursor}
        richTextEnabled
        contextRecords={new Map()}
        skills={[]}
        disabled={false}
        placeholder=""
        onChange={() => {}}
        onPaste={() => {}}
      />,
    );
    const editor = editorIn(screen.container);
    await act(async () => editorRef.current!.focusAt(cursor));
    expect(editorRef.current!.readSnapshot().expandedCursor).toBe(cursor);
    expect(serializeEditorDoc(editor.state.doc).value).toBe("**bold** after");
    expect(undoDepth(editor.state)).toBe(0);
  });

  it("shows nested formatting as Markdown and restores it when the caret leaves", async () => {
    const value = "**a *b* c** d";
    await using screen = await mountEditor(value);
    const { editor } = screen;
    await focusAt(editor, "a b".length + 1);
    expect(editor.state.doc.textContent).toBe(value);
    expect(textWithMark(editor, "bold")).toEqual([]);
    await userEvent.keyboard("{End}");
    await vi.waitFor(() => expect(editor.state.doc.textContent).toBe("a b c d"));
    expect(textWithMark(editor, "bold")).toEqual(["a ", "b", " c"]);
    expect(textWithMark(editor, "italic")).toEqual(["b"]);
    expect(serializeEditorDoc(editor.state.doc).value).toBe(value);
  });

  it("undoes a marker edit in one step without an extra step for showing markers", async () => {
    await using screen = await mountEditor("**bold** after");
    const { editor } = screen;
    await focusAt(editor, "end");
    await userEvent.keyboard("!");
    await act(async () => {
      editor.commands.setTextSelection(1);
    });
    await userEvent.keyboard("{Delete}{Delete}{End}");
    const value = () => serializeEditorDoc(editor.state.doc).value;
    await vi.waitFor(() => expect(value()).toBe("bold** after!"));
    await act(async () => {
      editor.commands.undo();
    });
    expect(value()).toBe("**bold** after!");
    expect(textWithMark(editor, "markdownSource")).toEqual(["**bold**"]);
    const end = () => editor.state.doc.content.size - 1;
    await act(async () => {
      editor.commands.setTextSelection(end());
    });
    expect(value()).toBe("**bold** after!");
    const hidden = editor.view.dom.querySelectorAll(".composer-rich-marker-hidden");
    expect(Array.from(hidden, (marker) => marker.textContent)).toEqual(["**", "**"]);
    await act(async () => {
      editor.commands.undo();
    });
    expect(value()).toBe("**bold** after");
    await act(async () => {
      editor.commands.setTextSelection(3);
    });
    expect(editor.state.doc.textContent).toBe("**bold** after");
    expect(textWithMark(editor, "markdownSource")).toEqual(["**bold**"]);
    await act(async () => {
      editor.commands.redo();
    });
    expect(value()).toBe("**bold** after!");
    await act(async () => {
      editor.commands.setTextSelection(1);
    });
    await act(async () => {
      editor.commands.redo();
    });
    expect(value()).toBe("bold** after!");
    expect(textWithMark(editor, "bold")).toEqual([]);
    await act(async () => {
      editor.commands.undo();
      editor.commands.undo();
    });
    await act(async () => {
      editor.commands.redo();
    });
    await act(async () => {
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    });
    await act(async () => {
      editor.commands.undo();
    });
    expect(editor.state.doc.textContent).toBe("**bold** after");
    await act(async () => {
      editor.commands.setTextSelection(end());
    });
    expect(editor.state.doc.textContent).toBe("bold after");
    expect(textWithMark(editor, "bold")).toEqual(["bold"]);
    await userEvent.keyboard("?");
    await act(async () => {
      editor.commands.undo();
    });
    await act(async () => {
      editor.commands.redo();
    });
    expect(editor.state.doc.textContent).toBe("bold after?");
    await act(async () => {
      editor.commands.setTextSelection(1);
    });
    expect(editor.state.doc.textContent).toBe("**bold** after?");
    expect(textWithMark(editor, "markdownSource")).toEqual(["**bold**"]);
    await act(async () => {
      editor.commands.setTextSelection(end());
    });
    expect(editor.state.doc.textContent).toBe("bold after?");
    expect(textWithMark(editor, "bold")).toEqual(["bold"]);
    await act(async () => {
      editor.commands.setTextSelection(1);
    });
    await userEvent.keyboard("{Delete}");
    expect(value()).toBe("*bold** after?");
    await act(async () => {
      editor.commands.undo();
    });
    expect(value()).toBe("**bold** after?");
    expect(textWithMark(editor, "markdownSource")).toEqual(["**bold**"]);
    await act(async () => {
      editor.commands.setTextSelection(end());
    });
    expect(editor.state.doc.textContent).toBe("bold after?");
    expect(textWithMark(editor, "bold")).toEqual(["bold"]);
  });

  it("keeps text a mouse drag selects still, and shows markers for a click on release", async () => {
    await using screen = await mountEditor("start **bold words** end");
    const { editor } = screen;
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const point = (pos: number) => {
      const { left, top, bottom } = editor.view.coordsAtPos(pos);
      return { x: frame.left + left, y: frame.top + (top + bottom) / 2 };
    };
    const mouse = (
      type: "mousePressed" | "mouseMoved" | "mouseReleased",
      { x, y }: { x: number; y: number },
    ) => cdp().send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    const end = editor.state.doc.content.size - 1;
    const hidden = editor.state.doc.textContent;
    // A press that focuses the editor starts ProseMirror's 20ms focus timer, which can
    // take the first drag move's selection as already read and never dispatch it.
    await focusAt(editor, "end");
    await mouse("mousePressed", point(end));
    for (const pos of [end - 2, "start bold wo".length + 1, "start bo".length + 1]) {
      await mouse("mouseMoved", point(pos));
      await vi.waitFor(() => expect(editor.state.selection.head).toBe(pos));
      expect(editor.state.doc.textContent).toBe(hidden);
    }
    const released = point("start bo".length + 1);
    await mouse("mouseReleased", released);
    await vi.waitFor(() => expect(editor.state.selection.head).toBe("start bo".length + 1));
    const { from, to } = editor.state.selection;
    expect(editor.state.doc.textBetween(from, to)).toBe("ld words end");
    expect(editor.state.doc.textContent).toBe(hidden);

    await mouse("mousePressed", released);
    await mouse("mouseReleased", released);
    await vi.waitFor(() => expect(editor.state.doc.textContent).toBe("start **bold words** end"));
    expect(editor.state.selection.empty).toBe(true);
  });

  it("keeps bold around a skill pasted inside it", async () => {
    await using screen = await mountEditor("**helloworld** after", true, [babysit]);
    const { editor } = screen;
    await focusAt(editor, "hello".length + 1);
    await act(async () => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "$babysit");
      editor.view.dom.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, cancelable: true }),
      );
    });
    await userEvent.keyboard("{End}");
    await vi.waitFor(() =>
      expect(serializeEditorDoc(editor.state.doc).value).toBe("**hello** $babysit **world** after"),
    );
    expect(textWithMark(editor, "bold")).toEqual(["hello", "world"]);
  });
});

const file = {
  type: "file",
  id: "file-1",
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 5,
  file: new File(["notes"], "notes.txt", { type: "text/plain" }),
} satisfies ComposerFileAttachment;

describe("composer context undo lifetime", () => {
  async function mountComposer(destinationValue = "", disabled = false, richTextEnabled = false) {
    let setExternalDraft:
      | ((key: string, next: { value: string; files: ComposerFileAttachment[] }) => void)
      | null = null;
    const initialValue = `Draft A ${formatInlineContextReference(fileContextReference(file))}`;
    const editorRef = createRef<ComposerPromptEditorHandle>();
    let current: { value: string; files: ComposerFileAttachment[] };
    let retained: RetainedContextPayloads;

    function Composer({
      targetKey,
      mountKey,
    }: {
      targetKey: string;
      mountKey?: string | undefined;
    }) {
      const [drafts, setDrafts] = useState<
        Record<string, { value: string; files: ComposerFileAttachment[] }>
      >({
        a: { value: initialValue, files: [file] },
        b: { value: destinationValue, files: [] },
      });
      const payloads = useRetainedContextPayloads(targetKey);
      const draft = drafts[targetKey]!;
      useEffect(() => {
        current = draft;
        retained = payloads;
        setExternalDraft = (key, next) =>
          setDrafts((previous) => ({
            ...previous,
            [key]: next,
          }));
      });
      const editorProps = {
        draftKey: targetKey,
        editorRef,
        richTextEnabled,
        value: draft.value,
        cursor: 0,
        contextRecords: new Map(
          draft.files.map((entry) => [
            fileContextReference(entry).contextId,
            { kind: "file" as const, record: entry },
          ]),
        ),
        skills: [],
        disabled,
        placeholder: "",
        onChange: (value, _cursor, _expandedCursor, _adjacent, contextIds) => {
          const changes = reconcileAttachmentContextReferences({
            referencedContextIds: new Set(contextIds),
            files: draft.files,
            images: [],
            previewAnnotations: [],
            retained: payloads,
          });
          setDrafts((previous) => ({
            ...previous,
            [targetKey]: {
              value,
              files: [
                ...draft.files.filter((entry) => !changes.filesToRemove.includes(entry.id)),
                ...changes.filesToRestore,
              ],
            },
          }));
        },
        onPaste: () => {},
      } satisfies ComposerPromptEditorProps;
      // A new key remounts the composer, as moving between a new-thread draft and a thread does.
      return createElement(ComposerPromptEditor, { ...editorProps, key: mountKey });
    }

    await using stack = new AsyncDisposableStack();
    stack.defer(() => clearAllComposerDraftHistory());
    const screen = stack.use(await render(createElement(Composer, { targetKey: "a" })));
    const editor = () => editorIn(screen.container);
    const environment = stack.move();
    return Object.assign(screen, {
      [Symbol.asyncDispose]: () => environment.disposeAsync(),
      initialValue,
      show: (targetKey: string, mountKey?: string) =>
        screen.rerender(createElement(Composer, { targetKey, mountKey })),
      setExternalDraft: async (
        key: string,
        next: { value: string; files: ComposerFileAttachment[] },
      ) => {
        await act(async () => {
          setExternalDraft?.(key, next);
        });
      },
      editor,
      draft: () => current,
      retained: () => retained,
      deleteDraft: async () => {
        await act(async () => {
          const currentEditor = editor();
          currentEditor.view.dispatch(
            currentEditor.state.tr.delete(1, currentEditor.state.doc.content.size - 1),
          );
        });
      },
      insertText: async (text: string) => {
        await act(async () => {
          const currentEditor = editor();
          const end = currentEditor.state.doc.content.size - 1;
          currentEditor.view.dispatch(currentEditor.state.tr.insertText(text, end));
        });
      },
      undo: async () => {
        await act(async () => {
          editor().commands.undo();
        });
      },
      redo: async () => {
        await act(async () => {
          editor().commands.redo();
        });
      },
    });
  }

  it("restores a deleted chip and its file bytes on same-draft undo, including after the store clears the draft and other drafts fill the cache", async () => {
    await using composer = await mountComposer();
    await composer.deleteDraft();
    expect(composer.draft()).toEqual({ value: "", files: [] });
    const retained = composer.retained();
    expect(retained.files.get(fileContextReference(file).contextId)?.file).toBe(file.file);

    await composer.show("a");
    await composer.undo();
    expect(serializeEditorDoc(composer.editor().state.doc).value).toBe(composer.initialValue);
    expect(composer.draft()).toEqual({ value: composer.initialValue, files: [file] });
    expect(composer.draft().files[0]?.file).toBe(file.file);

    await composer.deleteDraft();
    forgetComposerDraftEditorState("a");
    // Drafts edited in other windows fill the shared cache past its limit meanwhile.
    for (let index = 0; index < 21; index += 1) {
      getOrCreateComposerDraftPayloads(
        `other-${index}`,
        () => new Set(),
        () => {},
      );
    }
    await composer.undo();
    expect(composer.draft()).toEqual({ value: composer.initialValue, files: [file] });
    await composer.deleteDraft();
    await composer.unmount();
    clearComposerDraftHistory("a");
    expect(retained.files.size).toBe(0);
  });

  it.each(["", "Draft B"])(
    "isolates undo and restores the original attachment after switching to %j",
    async (destinationValue) => {
      await using composer = await mountComposer(destinationValue);
      await composer.deleteDraft();
      expect(composer.draft()).toEqual({ value: "", files: [] });
      const retained = composer.retained();
      expect(retained.files.get(fileContextReference(file).contextId)?.file).toBe(file.file);

      const editorBeforeSwitch = composer.editor();
      await composer.show("b");
      // Thread switches swap the draft into the same editor rather than rebuilding it.
      expect(composer.editor()).toBe(editorBeforeSwitch);
      expect(composer.retained().files.size).toBe(0);
      await composer.undo();
      expect(serializeEditorDoc(composer.editor().state.doc).value).toBe(destinationValue);
      expect(composer.draft()).toEqual({ value: destinationValue, files: [] });

      await composer.show("a");
      await composer.undo();
      expect(composer.draft()).toEqual({ value: composer.initialValue, files: [file] });
      expect(composer.draft().files[0]?.file).toBe(file.file);
      await composer.redo();
      expect(serializeEditorDoc(composer.editor().state.doc).value).toBe("");
      expect(composer.draft()).toEqual({ value: "", files: [] });
    },
  );

  it("keeps redo after remounting with the caret inside styled text", async () => {
    await using composer = await mountComposer("**bold** x", false, true);
    const placeCaret = (position: (editor: Editor) => number) =>
      act(async () => {
        const editor = composer.editor();
        const selection = TextSelection.create(editor.state.doc, position(editor));
        editor.view.dispatch(editor.state.tr.setSelection(selection));
      });
    const caretInsideBold = () => placeCaret(() => 3);
    await composer.show("b");
    await placeCaret((editor) => editor.state.doc.content.size - 1);
    await composer.insertText(" y");
    await act(async () => {
      composer.editor().view.dispatch(closeHistory(composer.editor().state.tr));
    });
    await composer.insertText(" z");
    await composer.undo();
    await caretInsideBold();

    // The remounted editor has a new schema, so the history is rebuilt rather than reused.
    await composer.show("a", "draft-a");
    await composer.show("b", "draft-b");
    await caretInsideBold();
    await composer.redo();
    expect(composer.draft().value).toBe("**bold** x y z");
  });

  it("rebuilds an undone select-all delete after remounting", async () => {
    await using composer = await mountComposer("Draft B");
    await composer.show("b");
    const selectAll = () =>
      act(async () => {
        const editor = composer.editor();
        editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 });
      });
    await selectAll();
    await act(async () => {
      composer.editor().commands.deleteSelection();
    });
    await composer.undo();
    await selectAll();

    // Redoing that delete wakes Tiptap's clearDocument plugin of the saved editor,
    // which the remount destroys.
    using _timers = fakeTimers();
    const savedEditor = composer.editor();
    await composer.show("a", "draft-a");
    // Only the remount's scheduled destruction: background work can keep rescheduling timers.
    vi.runOnlyPendingTimers();
    expect(savedEditor.isDestroyed).toBe(true);
    await composer.show("b", "draft-b");
    await composer.redo();
    expect(composer.draft().value).toBe("");
  });

  it("discards stale undo history and releases deleted payloads when the draft changes externally while away", async () => {
    await using composer = await mountComposer("Draft B");
    await composer.deleteDraft();
    const retainedA = composer.retained();
    expect(retainedA.files.size).toBe(1);

    await composer.show("b");
    await composer.setExternalDraft("a", { value: "Externally updated", files: [] });

    await composer.show("a");
    expect(retainedA.files.size).toBe(0);
    await composer.undo();
    expect(composer.draft()).toEqual({ value: "Externally updated", files: [] });
  });

  function QuestionComposer({
    answering,
    skills = [],
    initialDraft = "",
  }: {
    answering: boolean;
    skills?: ReadonlyArray<ServerProviderSkill>;
    initialDraft?: string;
  }) {
    const [draft, setDraft] = useState(initialDraft);
    const [answer, setAnswer] = useState("");
    return createElement(ComposerPromptEditor, {
      draftKey: "a",
      answeringQuestion: answering,
      editorRef: createRef<ComposerPromptEditorHandle>(),
      richTextEnabled: true,
      value: answering ? answer : draft,
      cursor: answering ? answer.length : draft.length,
      contextRecords: new Map(),
      skills,
      disabled: false,
      placeholder: "",
      onChange: (value) => (answering ? setAnswer(value) : setDraft(value)),
      onPaste: () => {},
    });
  }

  it("keeps the draft's undo history while a question answer takes over the composer", async () => {
    const undo = isMacPlatform(navigator.platform) ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}";
    await using screen = await render(createElement(QuestionComposer, { answering: false }));
    const editor = () => editorIn(screen.container);
    const value = () => serializeEditorDoc(editor().state.doc).value;
    const focusEnd = async () => {
      // ProseMirror rewrites the DOM caret 20ms after focus; run that before typing.
      using _timers = fakeTimers();
      await act(async () => {
        editor().commands.focus("end");
      });
      await vi.waitFor(() => expect(document.activeElement).toBe(editor().view.dom));
      vi.runOnlyPendingTimers();
    };
    await focusEnd();
    await userEvent.keyboard("Keep this");
    await act(async () => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", " draft");
      editor().view.dom.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, cancelable: true }),
      );
    });
    expect(value()).toBe("Keep this draft");

    await screen.rerender(createElement(QuestionComposer, { answering: true }));
    expect(value()).toBe("");
    // Undo in the answer does not reach back into the draft.
    await focusEnd();
    await userEvent.keyboard(undo);
    expect(value()).toBe("");
    await userEvent.keyboard("x{Backspace}");
    expect(value()).toBe("");

    await screen.rerender(createElement(QuestionComposer, { answering: false }));
    expect(value()).toBe("Keep this draft");
    await focusEnd();
    // The answer's last deletion does not join this one with the paste before it.
    await userEvent.keyboard("{Backspace}");
    await userEvent.keyboard(undo);
    expect(value()).toBe("Keep this draft");
    await userEvent.keyboard(undo);
    expect(value()).toBe("Keep this");
  });

  it("restores the draft with skill chips for the current skills", async () => {
    const draft = "$babysit go";
    await using screen = await render(
      createElement(QuestionComposer, { answering: false, skills: [babysit], initialDraft: draft }),
    );
    const editor = () => editorIn(screen.container);
    expect(editor().state.doc.textContent).toBe(" go");

    await screen.rerender(createElement(QuestionComposer, { answering: true, skills: [babysit] }));
    await screen.rerender(createElement(QuestionComposer, { answering: true }));
    await screen.rerender(createElement(QuestionComposer, { answering: false }));
    expect(editor().state.doc.textContent).toBe(draft);
    expect(serializeEditorDoc(editor().state.doc).value).toBe(draft);
  });
});

describe("an Arabic line", () => {
  async function focusEnd(editor: Editor) {
    // ProseMirror rewrites the DOM caret 20ms after focus. Run that now, or it
    // can undo the first arrow key before ProseMirror reads the native move.
    using _timers = fakeTimers();
    await act(async () => {
      editor.commands.focus("end");
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
    vi.runOnlyPendingTimers();
  }

  it("walks back through inline code and its backticks with ArrowRight", async () => {
    const value = "اكتب `sumBy` الان";
    await using screen = await mountEditor(value);
    const { editor } = screen;
    await focusEnd(editor);
    const offset = () => {
      const map = serializeEditorDoc(editor.state.doc);
      return flatToMarkdown(map, pmToFlat(map, editor.state.selection.head));
    };
    const visited = [offset()];
    let sawSource = false;
    while (visited.at(-1)! > "اكتب".length) {
      const before = visited.at(-1)!;
      await userEvent.keyboard("{ArrowRight}");
      await vi.waitFor(() => expect(offset()).toBe(before - 1));
      sawSource ||= editor.state.doc.textContent === value;
      visited.push(offset());
    }
    expect(sawSource).toBe(true);
    expect(textWithMark(editor, "code")).toEqual(["sumBy"]);
  });

  it("shows the backticks on either side of inline code it is editing", async () => {
    await using screen = await mountEditor("اكتب `sumBy` الان");
    const { editor } = screen;
    await act(async () => {
      editor.commands.setTextSelection("اكتب su".length + 1);
    });
    const code = editor.view.dom.querySelector("code")!;
    const text = [...code.childNodes].find((node) => node instanceof Text)!;
    expect(text.data).toBe("`sumBy`");
    const rect = (from: number, to: number) => {
      const range = document.createRange();
      range.setStart(text, from);
      range.setEnd(text, to);
      return range.getBoundingClientRect();
    };
    const [open, word, close] = [rect(0, 1), rect(1, 6), rect(6, 7)];
    expect(open.right).toBeLessThanOrEqual(word.left + 1);
    expect(close.left).toBeGreaterThanOrEqual(word.right - 1);
  });

  it("starts the next line on the right", async () => {
    await using screen = await mountEditor("اكتب الدالة");
    const { editor } = screen;
    await focusEnd(editor);
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await vi.waitFor(() => expect(editor.state.doc.childCount).toBe(2));
    const box = editor.view.dom.getBoundingClientRect();
    expect(editor.view.coordsAtPos(editor.state.selection.head).left).toBeGreaterThan(
      box.left + box.width / 2,
    );
  });
});

// CDP drives Chrome's own IME path, which skips deleting a range bounded by an uneditable chip.
describe("an IME composition over a selection with a chip", () => {
  const chip = "[Seed · 2](t3-context://v1/thread/thread_seed)";
  it.each([
    { range: "text and the chip after it", anchor: 1, head: 6, composed: `あ ${chip} RIGHT` },
    { range: "a chip and the text after it", anchor: 5, head: 7, composed: `LEFTあ${chip} RIGHT` },
    {
      range: "a chip and the text after it, backward",
      anchor: 14,
      head: 7,
      composed: `LEFT${chip} あ`,
    },
  ])("replaces $range as typing would", async ({ anchor, head, composed }) => {
    const value = `LEFT${chip} ${chip} RIGHT`;
    await using screen = await mountEditor(`LEFT${chip} ${chip} `);
    const { editor } = screen;
    await act(async () => {
      editor.commands.focus("end");
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
    await userEvent.keyboard("RIGHT");
    expect(serializeEditorDoc(editor.state.doc).value).toBe(value);
    await act(async () => {
      editor.commands.setTextSelection({ from: anchor, to: head });
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
    const session = cdp();
    for (const text of ["u", "u3", "u30", "u304", "u3042"]) {
      await session.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    }
    await session.send("Input.insertText", { text: "あ" });
    await vi.waitFor(() => expect(serializeEditorDoc(editor.state.doc).value).toBe(composed));
    await act(async () => {
      editor.commands.undo();
    });
    expect(serializeEditorDoc(editor.state.doc).value).toBe(value);
    expect(editor.state.selection.toJSON()).toEqual({ type: "text", anchor, head });
  });
});

it("does not outline the line under a click made with the node-select modifier held", async () => {
  await using screen = await mountEditor("ship it");
  const { editor } = screen;
  const paragraph = editor.view.dom.querySelector("p")!;
  const mod = isMacPlatform(navigator.platform) ? "Meta" : "Control";
  await userEvent.keyboard(`{${mod}>}`);
  await userEvent.click(paragraph);
  await userEvent.keyboard(`{/${mod}}`);
  await vi.waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
  expect(getComputedStyle(paragraph).outlineStyle).toBe("none");
});

it.each([240, 640])(
  "keeps wrapped prompt suggestions inside the composer at %spx",
  async (width) => {
    const suggestion = Array.from(
      { length: 8 },
      () => "Describe the behavior and check the result.",
    ).join(" ");
    await using screen = await render(
      <div style={{ width }}>
        <ComposerPromptEditor
          editorRef={createRef<ComposerPromptEditorHandle>()}
          value=""
          cursor={0}
          contextRecords={new Map()}
          skills={[]}
          disabled={false}
          placeholder={suggestion}
          onChange={() => {}}
          onPaste={() => {}}
        />
        <button type="button">Composer toolbar</button>
      </div>,
    );
    const placeholder = screen.getByText(suggestion).element();
    const toolbar = screen.getByRole("button", { name: "Composer toolbar" }).element();
    expect(placeholder.getBoundingClientRect().height).toBeGreaterThan(0);
    expect(placeholder.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      toolbar.getBoundingClientRect().top,
    );
  },
);

it("lets a one-line placeholder's button take clicks and passes the rest to the editor", async () => {
  const onClick = vi.fn();
  await using screen = await render(
    <Composer
      value=""
      richTextEnabled
      skills={[]}
      placeholder="Run the tests"
      placeholderSuffix={
        <button type="button" className="pointer-events-auto" onClick={onClick}>
          Tab
        </button>
      }
    />,
  );
  const editor = editorIn(screen.container);
  await userEvent.click(editor.view.dom, { position: { x: 12, y: 12 } });
  await vi.waitFor(() => expect(editor.view.hasFocus()).toBe(true));
  await userEvent.click(screen.getByRole("button", { name: "Tab" }));
  expect(onClick).toHaveBeenCalledOnce();
});

it.each([
  ["**DEV**", "**DEV**!"],
  ["*DEV*", "*DEV*!"],
  ["~~DEV~~", "~~DEV~~!"],
  ["`DEV`", "`DEV`!"],
  ["***DEV***", "***DEV***!"],
])("types after the closing markers of pasted %s", async (pasted, typed) => {
  await using screen = await mountEditor("");
  const { editor } = screen;
  await act(async () => {
    editor.view.focus();
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", pasted);
    editor.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true }));
  });
  await userEvent.keyboard("!");
  expect(serializeEditorDoc(editor.state.doc).value).toBe(typed);
});

// A drag leaves the code styled; a caret in it shows its backticks, one position each.
it.each([
  { place: "at the caret", from: 9, to: 9, expected: "run `fooone $babysit bar` out" },
  { place: "over a keyboard selection", from: 6, to: 9, expected: "run `one $babysit bar` out" },
  { place: "over a mouse selection", from: 5, to: 8, expected: "run `one $babysit bar` out" },
])("keeps a paste $place in inline code", async ({ place, from, to, expected }) => {
  const value = "run `foo bar` out";
  await using screen = await mountEditor(value, true, [babysit]);
  const { editor } = screen;
  await act(async () => {
    if (place.includes("mouse")) editor.view.dom.dispatchEvent(new MouseEvent("mousedown"));
    else editor.commands.setTextSelection(7);
    editor.commands.setTextSelection({ from, to });
  });
  await act(async () => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "one\n$babysit");
    clipboardData.setData("text/html", 'one<br><a href="https://example.com/">$babysit</a>');
    editor.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true }));
  });
  window.dispatchEvent(new MouseEvent("mouseup"));
  expect(serializeEditorDoc(editor.state.doc).value).toBe(expected);
  await act(async () => {
    editor.commands.undo();
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe(value);
});

// Pasted lines land as if typed: the first continues the caret's line, the last runs into the text after it.
it.each([
  {
    value: "Fix this error: ",
    caret: "Fix this error: ".length,
    expected: "Fix this error: foo\nbar",
  },
  { value: "before after", caret: "before ".length, expected: "before foo\nbarafter" },
])("pastes two lines into $value at $caret", async ({ value, caret, expected }) => {
  await using screen = await mountEditor(value);
  const { editor } = screen;
  await act(async () => {
    editor.commands.setTextSelection(caret + 1);
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "foo\nbar");
    editor.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true }));
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe(expected);
  await act(async () => {
    const { from, to } = editor.state.selection;
    typeText(editor, from, to, "!");
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe(expected.replace("bar", "bar!"));
});

// regression: #31079 paste rules restyled dropped text, and dropped Markdown skipped the composer's parser
it.each([
  ["signal = (7 * 2**3 * 5)**4", "signal = (7 * 2**3 * 5)**4"],
  ["a **bold** and *soft* word", "a bold and soft word"],
])("drops %s like a paste", async (dropped, shown) => {
  await using screen = await mountEditor("");
  const { editor } = screen;
  await act(async () => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", dropped);
    const { left, top } = editor.view.coordsAtPos(1);
    editor.view.dom.dispatchEvent(
      new DragEvent("drop", {
        dataTransfer,
        clientX: left,
        clientY: top + 1,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe(dropped);
  expect(editor.state.doc.textContent).toBe(shown);
  expect(editor.view.hasFocus()).toBe(true);
});

it("keeps web links from HTML paste and leaves links literal in fenced code", async () => {
  for (const value of ["", "```text\nExisting answer\n```"]) {
    await using screen = await mountEditor(value);
    const { editor } = screen;
    await act(() => {
      editor.commands.setTextSelection(value ? 1 : 1);
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "Setup guide");
      clipboardData.setData("text/html", '<a href="https://example.com/setup">Setup guide</a>');
      editor.view.dom.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    });
    expect(serializeEditorDoc(editor.state.doc).value).toBe(
      value
        ? "```text\nSetup guideExisting answer\n```"
        : "[Setup guide](https://example.com/setup)",
    );
  }
});

it("keeps the destination of a link dropped from a web page", async () => {
  await using screen = await mountEditor("");
  const { editor } = screen;
  await act(async () => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", "Setup guide");
    dataTransfer.setData("text/html", '<a href="https://example.com/setup">Setup guide</a>');
    const { left, top } = editor.view.coordsAtPos(1);
    editor.view.dom.dispatchEvent(
      new DragEvent("drop", {
        dataTransfer,
        clientX: left,
        clientY: top + 1,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe(
    "[Setup guide](https://example.com/setup)",
  );
});

it.each([
  {
    label: "inside inline code as plain text",
    value: "`sumBy` after",
    caret: "su".length,
    pasted: "`suGuidemBy` after",
  },
  {
    label: "as a link in italic text that also holds inline code",
    value: "*`a` bold* after",
    caret: "a bo".length,
    pasted: "*`a` bo[Guide](https://example.com/guide)ld* after",
  },
])("pastes a linked word $label", async ({ value, caret, pasted }) => {
  await using screen = await mountEditor(value);
  const { editor } = screen;
  await act(async () => {
    editor.commands.setTextSelection(caret + 1);
  });
  await act(async () => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "Guide");
    clipboardData.setData("text/html", '<a href="https://example.com/guide">Guide</a>');
    editor.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true }));
  });
  await act(async () => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe(pasted);
});

it("parses markdown dropped below the first line of an empty composer", async () => {
  await using screen = await mountEditor("");
  const { editor } = screen;
  const box = editor.view.dom.getBoundingClientRect();
  await act(async () => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", "a **bold** word");
    editor.view.dom.dispatchEvent(
      new DragEvent("drop", {
        dataTransfer,
        clientX: box.left + 4,
        clientY: box.bottom - 1,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe("a **bold** word");
  expect(editor.state.doc.textContent).toBe("a bold word");
});

it("drops plain text on a new line below the last line", async () => {
  await using screen = await mountEditor("before");
  const { editor } = screen;
  const box = editor.view.dom.getBoundingClientRect();
  await act(async () => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", "Docs https://example.com/document\n\nsecond");
    dataTransfer.setData("text/html", '<a href="https://example.com/document">Docs</a>');
    editor.view.dom.dispatchEvent(
      new DragEvent("drop", {
        dataTransfer,
        clientX: box.left + 4,
        clientY: box.bottom - 1,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe(
    "before\nDocs https://example.com/document\n\nsecond",
  );
  await act(async () => {
    editor.commands.undo();
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe("before");
});

it("drops text on a list marker inside the list", async () => {
  await using screen = await mountEditor("- one\n- two");
  const { editor } = screen;
  const item = editor.view.dom.querySelectorAll("li")[1]!.getBoundingClientRect();
  await act(async () => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", "added");
    editor.view.dom.dispatchEvent(
      new DragEvent("drop", {
        dataTransfer,
        clientX: item.left - 8,
        clientY: item.top + item.height / 2,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(serializeEditorDoc(editor.state.doc).value).toMatch(/^- one\n.*added[\s\S]*- two$/);
});

it("drops text on a rule's edge without replacing the rule", async () => {
  await using screen = await mountEditor("before\n\n---\n\nafter");
  const { editor } = screen;
  let rulePos = -1;
  editor.state.doc.forEach((node, offset) => {
    if (node.type.name === "horizontalRule") rulePos = offset;
  });
  const rule = (editor.view.nodeDOM(rulePos) as HTMLElement).getBoundingClientRect();
  await act(async () => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", "dropped");
    editor.view.dom.dispatchEvent(
      new DragEvent("drop", {
        dataTransfer,
        clientX: rule.left + rule.width / 2,
        clientY: rule.top,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  const value = serializeEditorDoc(editor.state.doc).value;
  expect(value).toContain("---");
  expect(value).toContain("dropped");
});

it.each([
  ["- a\n- b\n- c", "- a\n- b\n- c"],
  ["- a\n- b\n", "- a\n- b\n- "],
  ["- a\n- b\n\n", "- a\n- b\n- \n- "],
  [
    "First example line.\nSecond example line.\nThird example line.\nFourth example line.",
    "- First example line.\n- Second example line.\n- Third example line.\n- Fourth example line.",
  ],
])("pastes %j into an empty list item as separate items", async (pasted, items) => {
  await using screen = await mountEditor("- test\n- test\n- \n- test");
  const { editor } = screen;
  let emptyItemAt = -1;
  editor.state.doc.descendants((node, pos) => {
    if (emptyItemAt === -1 && node.type.name === "paragraph" && node.content.size === 0) {
      emptyItemAt = pos + 1;
    }
  });
  expect(emptyItemAt).toBeGreaterThan(0);
  await act(async () => {
    editor.commands.setTextSelection(emptyItemAt);
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", pasted);
    editor.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true }));
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe(`- test\n- test\n${items}\n- test`);
});

it.each([
  ["1. a\n2. b\n   - c", "8. x\n9. a\n10. b\n    - c\n11. y\n    - z"],
  ["1. a\n2. b\n   - c\n3. d", "8. x\n9. a\n10. b\n    - c\n11. d\n12. y\n    - z"],
])("pastes %j into item 9 with nested items kept under item 10", async (pasted, expected) => {
  await using screen = await mountEditor("8. x\n9. \n10. y\n    - z");
  const { editor } = screen;
  let emptyItemAt = -1;
  editor.state.doc.descendants((node, pos) => {
    if (emptyItemAt === -1 && node.type.name === "paragraph" && node.content.size === 0) {
      emptyItemAt = pos + 1;
    }
  });
  await act(async () => {
    editor.commands.setTextSelection(emptyItemAt);
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", pasted);
    editor.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true }));
  });
  expect(serializeEditorDoc(editor.state.doc).value).toBe(expected);
});

it.each([
  ["- verbose\n- -help\n- version", "-help", "-", "- verbose\n- --help\n- version"],
  ["1. Intro\n2. May", "May", "2026. ", "1. Intro\n2. 2026. May"],
])(
  "pastes one line at the start of a list item as text",
  async (initial, target, pasted, result) => {
    await using screen = await mountEditor(initial);
    const { editor } = screen;
    let at = -1;
    editor.state.doc.descendants((node, pos) => {
      if (at === -1 && node.type.name === "paragraph" && node.textContent === target) at = pos + 1;
    });
    expect(at).toBeGreaterThan(0);
    await act(async () => {
      editor.commands.setTextSelection(at);
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", pasted);
      editor.view.dom.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, cancelable: true }),
      );
    });
    expect(serializeEditorDoc(editor.state.doc).value).toBe(result);
  },
);

it("detects visual start and end edges for prompt history in a thread pop-out", async () => {
  const popoutWindow = window.open("about:blank", "", "popup,width=480,height=320");
  if (popoutWindow === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popoutWindow.close() };
  const editorRef = createRef<ComposerPromptEditorHandle>();
  const wrapped = "alpha beta gamma delta epsilon zeta eta theta";
  await using _screen = await render(
    createPortal(
      <div style={{ width: "120px", font: "14px/20px sans-serif" }}>
        <Composer value={wrapped} richTextEnabled={false} skills={[]} editorRef={editorRef} />
      </div>,
      popoutWindow.document.body,
    ),
  );
  const editorDom = popoutWindow.document.querySelector<HTMLElement>('[contenteditable="true"]');
  if (editorDom === null) throw new Error("expected pop-out composer editor");

  await act(async () => {
    editorRef.current!.focusAt(0);
  });
  await vi.waitFor(() =>
    expect(editorDom.contains(popoutWindow.document.getSelection()?.anchorNode ?? null)).toBe(true),
  );
  expect(editorRef.current!.isCaretOnVisualEdge("start")).toBe(true);
  expect(editorRef.current!.isCaretOnVisualEdge("end")).toBe(false);

  await act(async () => {
    editorRef.current!.focusAtEnd();
  });
  await vi.waitFor(() => {
    expect(editorDom.contains(popoutWindow.document.getSelection()?.anchorNode ?? null)).toBe(true);
    expect(editorRef.current!.isCaretOnVisualEdge("start")).toBe(false);
    expect(editorRef.current!.isCaretOnVisualEdge("end")).toBe(true);
  });
});

describe("Backspace at the start of a nested item", () => {
  it.each([
    ["9. a\n   - y\n   - z", "9. a\n10. y\n    - z"],
    ["9. a\n   - x\n   - y\n   - z\n     - deep", "9. a\n   - x\n10. y\n    - z\n      - deep"],
  ])("keeps the items after it nested when it becomes item 10 in %j", async (value, expected) => {
    await using screen = await mountEditor(value);
    const { editor } = screen;
    let caret = -1;
    editor.state.doc.descendants((node, pos) => {
      if (caret < 0 && node.isText && node.text === "y") caret = pos;
    });
    await focusAt(editor, caret);
    await userEvent.keyboard("{Backspace}");
    await vi.waitFor(() => expect(serializeEditorDoc(editor.state.doc).value).toBe(expected));
  });
});

it("moves the caret to the line start and end with Home and End in a thread pop-out", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  const popoutWindow = window.open("about:blank", "", "popup,width=480,height=320");
  if (popoutWindow === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popoutWindow.close() };
  const editorRef = createRef<ComposerPromptEditorHandle>();
  await using _screen = await render(
    createPortal(
      <Composer value="alpha beta" richTextEnabled={false} skills={[]} editorRef={editorRef} />,
      popoutWindow.document.body,
    ),
  );
  await act(async () => {
    editorRef.current!.focusAt(5);
  });
  const press = (key: string) =>
    act(async () => {
      const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
      popoutWindow.document.activeElement?.dispatchEvent(
        new PopoutKeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    });

  await press("Home");
  expect(editorRef.current!.readSelectionRange()).toEqual({ start: 0, end: 0 });
  await press("End");
  expect(editorRef.current!.readSelectionRange()).toEqual({ start: 10, end: 10 });
});

it("applies a cursor-only update to a focused composer in a thread pop-out", async () => {
  const popoutWindow = window.open("about:blank", "", "popup,width=480,height=320");
  if (popoutWindow === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popoutWindow.close() };
  const editorRef = createRef<ComposerPromptEditorHandle>();
  const popoutComposer = (cursor: number) =>
    createPortal(
      <ComposerPromptEditor
        editorRef={editorRef}
        value="alpha beta"
        cursor={cursor}
        richTextEnabled={false}
        contextRecords={new Map()}
        skills={[]}
        disabled={false}
        placeholder=""
        onChange={() => {}}
        onPaste={() => {}}
        onCommandKeyDown={() => false}
      />,
      popoutWindow.document.body,
    );
  await using screen = await render(popoutComposer(10));
  await act(async () => {
    editorRef.current!.focusAt(10);
  });
  await vi.waitFor(() =>
    expect(popoutWindow.document.activeElement?.getAttribute("contenteditable")).toBe("true"),
  );

  await screen.rerender(popoutComposer(3));

  expect(editorRef.current!.readSelectionRange()).toEqual({ start: 3, end: 3 });
});

it("collects a typed draft's context references once per keystroke", async () => {
  const chip = (id: string) => `[${id}](t3-context://v1/thread/${id})`;
  const value = [
    "```ts",
    "const a = 1;",
    "```",
    `Compare ${chip("a")} with @src/a.ts and ${chip("b")}`,
    "~~~",
    "still code",
    "~~~",
    `Then ${chip("c")}`,
  ].join("\n");
  await using screen = await mountEditor(value);
  const { editor } = screen;
  await act(async () => {
    editor.commands.focus("end");
  });
  const collect = vi.mocked(collectComposerContextReferences);
  collect.mockClear();
  await act(async () => {
    const { from, to } = editor.state.selection;
    typeText(editor, from, to, "!");
  });
  const next = `${value}!`;
  expect(serializeEditorDoc(editor.state.doc).value).toBe(next);
  expect(collect.mock.calls.filter(([text]) => text === next)).toHaveLength(1);
});

it("syncs the code block language picker with the composer editable state", async () => {
  const ui = (disabled: boolean) => (
    <Composer value={"```ts\nconst x = 1\n```"} richTextEnabled skills={[]} disabled={disabled} />
  );
  await using screen = await render(ui(true));
  const editor = editorIn(screen.container);
  const picker = screen.getByRole("combobox", { name: /Code language:/ });
  await expect.element(picker).toBeDisabled();
  await screen.rerender(ui(false));
  await expect.element(picker).toBeEnabled();
  await screen.rerender(ui(true));
  await expect.element(picker).toBeDisabled();
  await screen.rerender(ui(false));
  await picker.click();
  const python = page.getByRole("option", { name: "Python" });
  await expect.element(python).toBeVisible();
  await screen.rerender(ui(true));
  await python.click();
  expect(editor.state.doc.firstChild?.attrs.language).toBe("ts");
});

it("focuses the composer while a voice typing edit is still unread", async () => {
  const editorRef = createRef<ComposerPromptEditorHandle>();
  await using screen = await render(
    <Composer value="hello send" richTextEnabled skills={[]} editorRef={editorRef} />,
  );
  const editor = editorIn(screen.container);
  await act(async () => editorRef.current!.focusAtEnd());
  const text = editor.view.dom.querySelector("p")!.firstChild!;

  await act(async () => {
    window.getSelection()!.setBaseAndExtent(text, 5, text, 10);
    // Voice typing takes a spoken command back out; ProseMirror reads the DOM only after this task.
    document.execCommand("delete");
    editorRef.current!.focusAtEnd();
  });

  await vi.waitFor(() => expect(editor.state.doc.textContent).toBe("hello"));
});
