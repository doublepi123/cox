package main

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/translator/builtin"
)

func sseJSONEvents(t *testing.T, chunks [][]byte) []map[string]any {
	t.Helper()
	var events []map[string]any
	for _, chunk := range chunks {
		for _, line := range strings.Split(string(chunk), "\n") {
			if !strings.HasPrefix(line, "data: ") {
				continue
			}
			data := strings.TrimPrefix(line, "data: ")
			if data == "[DONE]" {
				continue
			}
			var event map[string]any
			if err := json.Unmarshal([]byte(data), &event); err != nil {
				t.Fatal(err)
			}
			events = append(events, event)
		}
	}
	return events
}

func TestClaudeToGeminiAlignsOutOfOrderParallelToolResults(t *testing.T) {
	_, translated := start(t, "claude", "gemini", `{"messages":[{"role":"user","content":"Run bash and read file"},{"role":"assistant","content":[{"type":"tool_use","id":"call_bash_19","name":"Bash","input":{"cmd":"pwd"}},{"type":"tool_use","id":"call_read_20","name":"Read","input":{"file_path":"main.go"}}]},{"role":"user","content":[{"type":"tool_result","tool_use_id":"call_read_20","content":"package main"}]},{"role":"user","content":[{"type":"text","text":"note"},{"type":"tool_result","tool_use_id":"call_bash_19","content":"/workspace"}]}]}`, false)
	contents, _ := translated["contents"].([]any)
	if len(contents) != 3 {
		t.Fatalf("contents length = %d, want 3: %v", len(contents), translated)
	}
	parts := contents[2].(map[string]any)["parts"].([]any)
	if len(parts) != 3 {
		t.Fatalf("merged parts length = %d, want 3: %v", len(parts), translated)
	}
	modelParts := contents[1].(map[string]any)["parts"].([]any)
	if len(modelParts) != 2 {
		t.Fatalf("model parts length = %d, want 2: %v", len(modelParts), translated)
	}
	for index, want := range []struct{ id, name string }{
		{"call_bash_19", "Bash"},
		{"call_read_20", "Read"},
	} {
		call, ok := modelParts[index].(map[string]any)["functionCall"].(map[string]any)
		if !ok || call["id"] != want.id || call["name"] != want.name {
			t.Fatalf("functionCall[%d] = %v, want id %s name %s", index, modelParts[index], want.id, want.name)
		}
	}
	if got := parts[0].(map[string]any)["text"]; got != "note" {
		t.Fatalf("parts[0].text = %v, want note", got)
	}
	for _, want := range []struct {
		index  int
		id     string
		name   string
		result string
	}{
		{1, "call_bash_19", "Bash", "/workspace"},
		{2, "call_read_20", "Read", "package main"},
	} {
		response, ok := parts[want.index].(map[string]any)["functionResponse"].(map[string]any)
		if !ok {
			t.Fatalf("parts[%d].functionResponse missing: %v", want.index, parts[want.index])
		}
		if response["id"] != want.id || response["name"] != want.name {
			t.Fatalf("parts[%d].functionResponse = %v, want id %s name %s", want.index, response, want.id, want.name)
		}
		result, ok := response["response"].(map[string]any)["result"].(string)
		if !ok || result != want.result {
			t.Fatalf("parts[%d] result = %v, want %s", want.index, result, want.result)
		}
	}
}

func TestOpenAIClientStreamsClaudeToolArgumentsIncrementally(t *testing.T) {
	s, _ := start(t, "openai", "claude", `{"max_tokens":100,"messages":[{"role":"user","content":"read file"}],"tools":[{"type":"function","function":{"name":"read_file","parameters":{"type":"object"}}}]}`, true)
	var events []map[string]any
	var chunks [][]byte
	feed := func(frame string) []map[string]any {
		out := s.handle(input{Type: "chunk", Chunk: "data: " + frame})
		if out.Error != "" {
			t.Fatal(out.Error)
		}
		newEvents := sseJSONEvents(t, out.Chunks)
		events = append(events, newEvents...)
		chunks = append(chunks, out.Chunks...)
		return newEvents
	}

	feed(`{"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"m","content":[],"usage":{"input_tokens":2,"output_tokens":0}}}`)
	startEvents := feed(`{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_a","name":"read_file","input":{}}}`)
	if len(startEvents) != 1 {
		t.Fatalf("tool start emitted %d events, want 1: %v", len(startEvents), startEvents)
	}
	startDelta := startEvents[0]["choices"].([]any)[0].(map[string]any)["delta"].(map[string]any)
	startCall := startDelta["tool_calls"].([]any)[0].(map[string]any)
	startFunction := startCall["function"].(map[string]any)
	if startCall["index"] != float64(0) || startCall["id"] != "toolu_a" || startFunction["name"] != "read_file" || startFunction["arguments"] != "" {
		t.Fatalf("tool start was not streamed: %v", startEvents[0])
	}
	firstDelta := feed(`{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"path\":"}}`)
	if len(firstDelta) != 1 {
		t.Fatalf("first argument fragment emitted %d events, want 1: %v", len(firstDelta), firstDelta)
	}
	secondDelta := feed(`{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"\"a.txt\"}"}}`)
	if len(secondDelta) != 1 {
		t.Fatalf("second argument fragment emitted %d events, want 1: %v", len(secondDelta), secondDelta)
	}
	feed(`{"type":"content_block_stop","index":0}`)
	feed(`{"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}`)
	feed(`{"type":"message_stop"}`)
	finish := s.handle(input{Type: "finish"})
	if finish.Error != "" {
		t.Fatal(finish.Error)
	}
	if finish.State == nil || !finish.State.Terminal || !finish.State.Finalized || finish.State.Failed {
		t.Fatalf("stream did not finalize: %+v", finish.State)
	}
	events = append(events, sseJSONEvents(t, finish.Chunks)...)
	chunks = append(chunks, finish.Chunks...)

	var toolID, toolName string
	var arguments strings.Builder
	toolChunks, finishReasons := 0, 0
	for _, event := range events {
		choices, _ := event["choices"].([]any)
		for _, rawChoice := range choices {
			choice := rawChoice.(map[string]any)
			if choice["index"] != float64(0) {
				t.Fatalf("choice index = %v, want 0", choice["index"])
			}
			if reason, ok := choice["finish_reason"].(string); ok && reason != "" {
				if reason != "tool_calls" {
					t.Fatalf("finish_reason = %q, want tool_calls", reason)
				}
				finishReasons++
			}
			delta, _ := choice["delta"].(map[string]any)
			calls, _ := delta["tool_calls"].([]any)
			for _, rawCall := range calls {
				call := rawCall.(map[string]any)
				if call["index"] != float64(0) {
					t.Fatalf("tool call index = %v, want 0", call["index"])
				}
				toolChunks++
				if id, ok := call["id"].(string); ok && id != "" {
					if id != "toolu_a" {
						t.Fatalf("tool call id = %q, want toolu_a", id)
					}
					toolID = id
				}
				function, _ := call["function"].(map[string]any)
				if name, ok := function["name"].(string); ok && name != "" {
					if name != "read_file" {
						t.Fatalf("tool call name = %q, want read_file", name)
					}
					toolName = name
				}
				if value, ok := function["arguments"].(string); ok {
					arguments.WriteString(value)
				}
			}
		}
	}
	if toolID != "toolu_a" || toolName != "read_file" {
		t.Fatalf("tool identity = id %q name %q", toolID, toolName)
	}
	if got := arguments.String(); got != `{"path":"a.txt"}` {
		t.Fatalf("complete tool arguments = %q, want exact single value", got)
	}
	if toolChunks != 3 {
		t.Fatalf("tool call chunks = %d, want opening plus two fragments", toolChunks)
	}
	if finishReasons != 1 {
		t.Fatalf("finish_reason emissions = %d, want 1", finishReasons)
	}
	doneMarkers := 0
	for _, chunk := range chunks {
		for _, line := range strings.Split(string(chunk), "\n") {
			if strings.TrimSpace(line) == "data: [DONE]" {
				doneMarkers++
			}
		}
	}
	if doneMarkers != 1 {
		t.Fatalf("[DONE] markers = %d, want 1", doneMarkers)
	}
}

func TestMidStreamUsageDoesNotCloseClaudeStream(t *testing.T) {
	s, _ := start(t, "claude", "openai", `{"max_tokens":100,"messages":[{"role":"user","content":"hello"}]}`, true)
	var events []map[string]any
	feed := func(frame string) output {
		out := s.handle(input{Type: "chunk", Chunk: "data: " + frame})
		if out.Error != "" {
			t.Fatal(out.Error)
		}
		events = append(events, sseJSONEvents(t, out.Chunks)...)
		return out
	}
	feed(`{"id":"c1","model":"m","choices":[{"index":0,"delta":{"role":"assistant","content":"hello"},"finish_reason":null}]}`)
	mid := feed(`{"id":"c1","model":"m","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}`)
	if len(mid.Chunks) != 0 {
		t.Fatalf("mid-stream usage chunk emitted %d chunks", len(mid.Chunks))
	}
	feed(`{"id":"c1","model":"m","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":"stop"}]}`)
	feed("[DONE]")
	finish := s.handle(input{Type: "finish"})
	if finish.Error != "" {
		t.Fatal(finish.Error)
	}
	events = append(events, sseJSONEvents(t, finish.Chunks)...)
	var text strings.Builder
	messageStops, messageDeltas := 0, 0
	var usage map[string]any
	for _, event := range events {
		switch event["type"] {
		case "content_block_delta":
			if delta := event["delta"].(map[string]any); delta["type"] == "text_delta" {
				text.WriteString(delta["text"].(string))
			}
		case "message_delta":
			messageDeltas++
			usage, _ = event["usage"].(map[string]any)
		case "message_stop":
			messageStops++
		}
	}
	if text.String() != "hello world" || messageDeltas != 1 || messageStops != 1 {
		t.Fatalf("text=%q message_delta=%d message_stop=%d events=%v", text.String(), messageDeltas, messageStops, events)
	}
	if usage["input_tokens"] != float64(10) || usage["output_tokens"] != float64(5) {
		t.Fatalf("usage = %v", usage)
	}
}

func TestResponsesToolResultImageRelaysToUserMessageForChat(t *testing.T) {
	_, translated := start(t, "openai-response", "openai", `{"input":[{"role":"user","content":"read image"},{"type":"function_call","call_id":"call_img","name":"read_file","arguments":"{}"},{"type":"function_call_output","call_id":"call_img","output":[{"type":"input_image","image_url":"data:image/png;base64,AAAA"}]}],"tools":[{"type":"function","name":"read_file","parameters":{"type":"object"}}]}`, false)
	messages, _ := translated["messages"].([]any)
	if len(messages) != 4 {
		t.Fatalf("messages length = %d, want 4: %v", len(messages), translated)
	}
	toolMessage := messages[2].(map[string]any)
	if toolMessage["role"] != "tool" || toolMessage["tool_call_id"] != "call_img" {
		t.Fatalf("tool message = %v", toolMessage)
	}
	if content, ok := toolMessage["content"].(string); !ok || !strings.Contains(content, "Tool returned image content") {
		t.Fatalf("tool message content = %v", toolMessage["content"])
	}
	userMessage := messages[3].(map[string]any)
	parts, _ := userMessage["content"].([]any)
	if userMessage["role"] != "user" || len(parts) != 2 {
		t.Fatalf("relay message = %v", userMessage)
	}
	imagePart := parts[1].(map[string]any)
	if imagePart["type"] != "image_url" || imagePart["image_url"].(map[string]any)["url"] != "data:image/png;base64,AAAA" {
		t.Fatalf("relay image = %v", imagePart)
	}
}

func TestGeminiClientFromResponsesKeepsCachedAndReasoningUsage(t *testing.T) {
	t.Run("non-stream", func(t *testing.T) {
		s, _ := start(t, "gemini", "openai-response", `{"contents":[{"role":"user","parts":[{"text":"hi"}]}]}`, false)
		out := s.handle(input{Type: "response", Body: json.RawMessage(`{"id":"resp_1","object":"response","model":"Model-Exact","status":"completed","output":[{"id":"msg_1","type":"message","role":"assistant","content":[{"type":"output_text","text":"answer"}]}],"usage":{"input_tokens":100,"input_tokens_details":{"cached_tokens":60},"output_tokens":20,"output_tokens_details":{"reasoning_tokens":5},"total_tokens":120}}`)})
		if out.Error != "" {
			t.Fatal(out.Error)
		}
		var body map[string]any
		if err := json.Unmarshal(out.Body, &body); err != nil {
			t.Fatal(err)
		}
		usage := body["usageMetadata"].(map[string]any)
		if usage["promptTokenCount"] != float64(100) || usage["candidatesTokenCount"] != float64(15) || usage["totalTokenCount"] != float64(120) || usage["cachedContentTokenCount"] != float64(60) || usage["thoughtsTokenCount"] != float64(5) {
			t.Fatalf("usageMetadata = %v", usage)
		}
	})
	t.Run("stream", func(t *testing.T) {
		s, _ := start(t, "gemini", "openai-response", `{"contents":[{"role":"user","parts":[{"text":"hi"}]}]}`, true)
		frames := []string{
			`{"type":"response.created","response":{"id":"resp_1","model":"Model-Exact","created_at":1}}`,
			`{"type":"response.output_item.added","output_index":0,"item":{"type":"message","id":"msg_1","role":"assistant","content":[]}}`,
			`{"type":"response.content_part.added","item_id":"msg_1","output_index":0,"content_index":0,"part":{"type":"output_text","text":""}}`,
			`{"type":"response.output_text.delta","item_id":"msg_1","output_index":0,"content_index":0,"delta":"answer"}`,
			`{"type":"response.output_text.done","item_id":"msg_1","output_index":0,"content_index":0,"text":"answer"}`,
			`{"type":"response.output_item.done","output_index":0,"item":{"type":"message","id":"msg_1","role":"assistant","content":[{"type":"output_text","text":"answer"}]}}`,
			`{"type":"response.completed","response":{"id":"resp_1","object":"response","model":"Model-Exact","status":"completed","output":[{"type":"message","id":"msg_1","role":"assistant","content":[{"type":"output_text","text":"answer"}]}],"usage":{"input_tokens":100,"input_tokens_details":{"cached_tokens":60},"output_tokens":20,"output_tokens_details":{"reasoning_tokens":5},"total_tokens":120}}}`,
		}
		var events []map[string]any
		for _, frame := range frames {
			out := s.handle(input{Type: "chunk", Chunk: "data: " + frame})
			if out.Error != "" {
				t.Fatal(out.Error)
			}
			events = append(events, sseJSONEvents(t, out.Chunks)...)
		}
		finish := s.handle(input{Type: "finish"})
		if finish.Error != "" {
			t.Fatal(finish.Error)
		}
		events = append(events, sseJSONEvents(t, finish.Chunks)...)
		var usage map[string]any
		for _, event := range events {
			if value, ok := event["usageMetadata"].(map[string]any); ok && value["promptTokenCount"] != nil {
				usage = value
			}
		}
		if usage["promptTokenCount"] != float64(100) || usage["candidatesTokenCount"] != float64(15) || usage["totalTokenCount"] != float64(120) || usage["cachedContentTokenCount"] != float64(60) || usage["thoughtsTokenCount"] != float64(5) {
			t.Fatalf("usageMetadata = %v", usage)
		}
	})
}

func TestGeminiClientToolResultMediaForClaude(t *testing.T) {
	_, translated := start(t, "gemini", "claude", `{"contents":[{"role":"user","parts":[{"text":"Read red.png and doc.pdf"}]},{"role":"model","parts":[{"functionCall":{"name":"read_files","id":"call_1","args":{}}}]},{"role":"user","parts":[{"functionResponse":{"name":"read_files","id":"call_1","response":{"result":"Loaded files"},"parts":[{"inlineData":{"mimeType":"image/png","data":"iVBORw0KGgo="}},{"inlineData":{"mimeType":"application/pdf","data":"JVBERi0xLjQK"}}]}}]}]}`, false)
	messages, _ := translated["messages"].([]any)
	if len(messages) != 3 {
		t.Fatalf("messages length = %d, want 3: %v", len(messages), translated)
	}
	blocks, ok := messages[2].(map[string]any)["content"].([]any)[0].(map[string]any)["content"].([]any)
	if !ok {
		t.Fatalf("tool_result content was not an array: %v", messages[2])
	}
	if len(blocks) != 3 {
		t.Fatalf("tool_result content blocks = %d, want 3: %v", len(blocks), blocks)
	}
	if blocks[0].(map[string]any)["type"] != "text" || blocks[0].(map[string]any)["text"] != "Loaded files" {
		t.Fatalf("text block = %v", blocks[0])
	}
	image := blocks[1].(map[string]any)
	if image["type"] != "image" || image["source"].(map[string]any)["media_type"] != "image/png" || image["source"].(map[string]any)["data"] != "iVBORw0KGgo=" {
		t.Fatalf("image block = %v", image)
	}
	document := blocks[2].(map[string]any)
	if document["type"] != "document" || document["source"].(map[string]any)["media_type"] != "application/pdf" || document["source"].(map[string]any)["data"] != "JVBERi0xLjQK" {
		t.Fatalf("document block = %v", document)
	}
}

func TestThinkingSnakeCaseAndNullGenerationFields(t *testing.T) {
	t.Run("snake case thinking level", func(t *testing.T) {
		_, translated := start(t, "gemini", "openai", `{"contents":[{"role":"user","parts":[{"text":"hi"}]}],"generation_config":{"thinking_config":{"thinking_level":"HIGH","thinking_budget":null}}}`, false)
		if translated["reasoning_effort"] != "high" {
			t.Fatalf("reasoning_effort = %v", translated["reasoning_effort"])
		}
	})
	t.Run("snake case thinking budget", func(t *testing.T) {
		_, translated := start(t, "gemini", "claude", `{"contents":[{"role":"user","parts":[{"text":"hi"}]}],"generation_config":{"thinking_config":{"thinking_budget":2048}}}`, false)
		thinking, ok := translated["thinking"].(map[string]any)
		if !ok || thinking["type"] != "enabled" || thinking["budget_tokens"] != float64(2048) {
			t.Fatalf("thinking = %v", translated["thinking"])
		}
	})
	t.Run("null generation fields", func(t *testing.T) {
		_, translated := start(t, "gemini", "claude", `{"contents":[{"role":"user","parts":[{"text":"hi"}]}],"generationConfig":{"maxOutputTokens":null,"topP":null,"topK":null,"temperature":0.4,"thinkingConfig":{"thinkingBudget":null}}}`, false)
		if translated["max_tokens"] != float64(32000) {
			t.Fatalf("max_tokens = %v", translated["max_tokens"])
		}
		for _, key := range []string{"top_p", "top_k", "temperature", "thinking"} {
			if _, ok := translated[key]; ok {
				t.Fatalf("%s should be omitted: %v", key, translated)
			}
		}
	})
}

func TestResponsesToClaudeUsesEmbeddedCatalogLimits(t *testing.T) {
	for _, test := range []struct {
		name      string
		model     string
		maxTokens float64
		adaptive  bool
	}{
		{"claude-fable-5-2 caps output and uses adaptive thinking", "claude-fable-5-2", 128000, true},
		{"Model-Exact keeps requested limit and legacy thinking", "Model-Exact", 150000, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			s := &session{registry: builtin.Registry()}
			body := `{"model":"` + test.model + `","max_output_tokens":150000,"reasoning":{"effort":"high"},"input":"hello"}`
			out := s.handle(input{Type: "request", From: "openai-response", To: "claude", Model: test.model, Stream: false, Body: json.RawMessage(body)})
			if out.Error != "" {
				t.Fatal(out.Error)
			}
			var translated map[string]any
			if err := json.Unmarshal(out.Body, &translated); err != nil {
				t.Fatal(err)
			}
			if translated["model"] != test.model {
				t.Fatalf("model = %v, want %s", translated["model"], test.model)
			}
			if translated["max_tokens"] != test.maxTokens {
				t.Fatalf("max_tokens = %v, want %v", translated["max_tokens"], test.maxTokens)
			}
			thinking, ok := translated["thinking"].(map[string]any)
			if !ok {
				t.Fatalf("thinking missing: %v", translated)
			}
			if test.adaptive {
				if thinking["type"] != "adaptive" {
					t.Fatalf("thinking = %v, want adaptive", thinking)
				}
				if effort := translated["output_config"].(map[string]any)["effort"]; effort != "high" {
					t.Fatalf("output_config.effort = %v, want high", effort)
				}
			} else {
				if thinking["type"] != "enabled" || thinking["budget_tokens"] == nil {
					t.Fatalf("thinking = %v, want legacy enabled budget", thinking)
				}
			}
		})
	}
}

func TestOpenAIClientSeparatesGeminiTerminalFinishReason(t *testing.T) {
	s, _ := start(t, "openai", "gemini", `{"messages":[{"role":"user","content":"hi"}]}`, true)
	out := s.handle(input{Type: "chunk", Chunk: `data: {"candidates":[{"index":0,"content":{"role":"model","parts":[{"text":"answer"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":9,"candidatesTokenCount":2,"totalTokenCount":11},"modelVersion":"Model-Exact","responseId":"gem-1"}`})
	if out.Error != "" {
		t.Fatal(out.Error)
	}
	events := sseJSONEvents(t, out.Chunks)
	if len(events) != 2 {
		t.Fatalf("events = %v, want payload and terminal chunks", events)
	}
	payloadChoice := events[0]["choices"].([]any)[0].(map[string]any)
	if payloadChoice["finish_reason"] != nil {
		t.Fatalf("payload chunk carried finish_reason: %v", events[0])
	}
	if payloadChoice["delta"].(map[string]any)["content"] != "answer" {
		t.Fatalf("first payload did not carry answer: %v", events[0])
	}
	terminalChoice := events[1]["choices"].([]any)[0].(map[string]any)
	if terminalChoice["finish_reason"] != "stop" || len(terminalChoice["delta"].(map[string]any)) != 0 {
		t.Fatalf("terminal chunk = %v", events[1])
	}
	usage := events[1]["usage"].(map[string]any)
	if usage["prompt_tokens"] != float64(9) || usage["completion_tokens"] != float64(2) || usage["total_tokens"] != float64(11) {
		t.Fatalf("usage = %v", usage)
	}
	if finish := s.handle(input{Type: "finish"}); finish.Error != "" {
		t.Fatal(finish.Error)
	}
}
