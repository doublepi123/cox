package main

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"

	tr "github.com/router-for-me/CLIProxyAPI/v8/sdk/translator"
	"github.com/router-for-me/CLIProxyAPI/v8/sdk/translator/builtin"
)

func TestSourceRejectsUnfinishedLifecycle(t *testing.T) {
	for _, test := range []struct {
		name   string
		format tr.Format
		events []string
	}{
		{"responses unfinished status", tr.FormatCodex, []string{`{"type":"response.completed","response":{"status":"completed","output":[{"type":"message","status":"in_progress"}]}}`}},
		{"responses invalid tool", tr.FormatCodex, []string{`{"type":"response.completed","response":{"status":"completed","output":[{"type":"function_call","name":"read","call_id":"a","arguments":"{"}]}}`}},
		{"anthropic missing start", tr.FormatClaude, []string{`{"type":"message_stop"}`}},
		{"anthropic missing stop delta", tr.FormatClaude, []string{`{"type":"message_start","message":{"content":[]}}`, `{"type":"message_stop"}`}},
		{"anthropic open block", tr.FormatClaude, []string{`{"type":"message_start","message":{"content":[]}}`, `{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`, `{"type":"message_delta","delta":{"stop_reason":"end_turn"}}`, `{"type":"message_stop"}`}},
		{"anthropic duplicate block", tr.FormatClaude, []string{`{"type":"message_start","message":{"content":[]}}`, `{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`, `{"type":"content_block_stop","index":0}`, `{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`, `{"type":"message_delta","delta":{"stop_reason":"end_turn"}}`, `{"type":"message_stop"}`}},
		{"anthropic incomplete tool", tr.FormatClaude, []string{`{"type":"message_start","message":{"content":[]}}`, `{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"a","name":"read","input":{}}}`, `{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{"}}`, `{"type":"content_block_stop","index":0}`, `{"type":"message_delta","delta":{"stop_reason":"tool_use"}}`, `{"type":"message_stop"}`}},
		{"gemini unfinished sibling", tr.FormatGemini, []string{`{"candidates":[{"index":0,"content":{"parts":[{"text":"partial"}]}},{"index":1,"finishReason":"STOP"}]}`}},
		{"gemini invalid index", tr.FormatGemini, []string{`{"candidates":[{"index":-1,"finishReason":"STOP"}]}`}},
		{"gemini invalid arguments", tr.FormatGemini, []string{`{"candidates":[{"index":0,"content":{"parts":[{"functionCall":{"name":"read","args":[]}}]},"finishReason":"STOP"}]}`}},
		{"responses unfinished observed item", tr.FormatCodex, []string{`{"type":"response.output_item.added","output_index":0,"item":{"type":"message"}}`, `{"type":"response.completed","response":{"status":"completed","output":[]}}`}},
		{"responses unfinished argument delta", tr.FormatCodex, []string{`{"type":"response.function_call_arguments.delta","output_index":0,"delta":"{"}`, `{"type":"response.completed","response":{"status":"completed","output":[{"type":"function_call","name":"read","call_id":"a","arguments":"{}"}]}}`}},
	} {
		t.Run(test.name, func(t *testing.T) {
			s := &session{to: test.format, from: tr.FormatOpenAI}
			var err error
			for _, event := range test.events {
				err = s.observeSource("data: " + event)
				if err != nil {
					break
				}
			}
			if err == nil && s.completion.sourceTerminal {
				t.Fatal("accepted unfinished source as terminal")
			}
		})
	}
}

func TestSourceAcceptsValidLifecycleAndTruncation(t *testing.T) {
	for _, test := range []struct {
		name   string
		format tr.Format
		events []string
	}{
		{"responses final object without deltas", tr.FormatCodex, []string{`{"type":"response.completed","response":{"status":"completed","output":[{"type":"function_call","name":"read","call_id":"a","arguments":"{}"}]}}`}},
		{"responses incomplete tool", tr.FormatCodex, []string{`{"type":"response.output_item.added","output_index":0,"item":{"type":"function_call"}}`, `{"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","status":"incomplete","arguments":"{"}}`, `{"type":"response.incomplete","response":{"status":"incomplete","output":[]}}`}},
		{"anthropic empty message", tr.FormatClaude, []string{`{"type":"message_start","message":{"content":[]}}`, `{"type":"message_delta","delta":{"stop_reason":"end_turn"}}`, `{"type":"message_stop"}`}},
		{"anthropic truncated tool", tr.FormatClaude, []string{`{"type":"message_start","message":{"content":[]}}`, `{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"a","name":"read","input":{}}}`, `{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{"}}`, `{"type":"content_block_stop","index":0}`, `{"type":"message_delta","delta":{"stop_reason":"max_tokens"}}`, `{"type":"message_stop"}`}},
		{"gemini safety prompt", tr.FormatGemini, []string{`{"promptFeedback":{"blockReason":"SAFETY"}}`, `{"usageMetadata":{"totalTokenCount":1}}`}},
		{"gemini optional arguments", tr.FormatGemini, []string{`{"candidates":[{"content":{"parts":[{"functionCall":{"name":"read"}}]},"finishReason":"STOP"}]}`}},
		{"gemini independent completion", tr.FormatGemini, []string{`{"candidates":[{"index":0,"finishReason":"STOP"},{"index":1}]}`, `{"candidates":[{"index":1,"finishReason":"MAX_TOKENS"}]}`, `{"usageMetadata":{"totalTokenCount":1}}`}},
	} {
		t.Run(test.name, func(t *testing.T) {
			s := &session{to: test.format, from: tr.FormatOpenAI}
			for _, event := range test.events {
				if err := s.observeSource("data: " + event); err != nil {
					t.Fatal(err)
				}
			}
			if !s.completion.sourceTerminal {
				t.Fatal("lost valid source completion")
			}
		})
	}
}

func TestGeminiSafetyBlockConvertsToIncomplete(t *testing.T) {
	for _, from := range []string{"openai", "openai-response", "claude"} {
		t.Run(from, func(t *testing.T) {
			request := json.RawMessage(`{"messages":[{"role":"user","content":"hello"}],"input":"hello","max_tokens":100}`)
			s := &session{registry: builtin.Registry()}
			if out := s.handle(input{Type: "request", From: from, To: "gemini", Model: "Model-Exact", Stream: true, Body: request}); out.Error != "" {
				t.Fatal(out.Error)
			}
			out := s.handle(input{Type: "chunk", Chunk: `data: {"promptFeedback":{"blockReason":"SAFETY"}}`})
			if out.Error != "" {
				t.Fatal(out.Error)
			}
			var wire strings.Builder
			for _, chunk := range out.Chunks {
				wire.Write(chunk)
			}
			finish := s.handle(input{Type: "finish"})
			if finish.Error != "" {
				t.Fatal(finish.Error)
			}
			for _, chunk := range finish.Chunks {
				wire.Write(chunk)
			}
			t.Logf("converted safety wire: %s", wire.String())
			expected := map[string]string{"openai": "content_filter", "openai-response": "content_filter", "claude": "refusal"}
			if !strings.Contains(wire.String(), expected[from]) || strings.Contains(wire.String(), `"status":"completed"`) {
				t.Fatal("lost safety block or fabricated success")
			}
		})
	}
}

func TestGeminiClientFinishesOnlyAtUpstreamTerminal(t *testing.T) {
	geminiRequest := `{"contents":[{"role":"user","parts":[{"text":"run tools"}]}],"tools":[{"functionDeclarations":[{"name":"run_command","parameters":{"type":"object"}}]}]}`
	functionCall := func(index int, id string) []string {
		item := `{"type":"function_call","id":"fc_` + id + `","call_id":"call_` + id + `","name":"run_command","arguments":"{\"CommandLine\":\"echo ` + id + `\"}","status":"completed"}`
		position := strconv.Itoa(index)
		return []string{
			`{"type":"response.output_item.added","output_index":` + position + `,"item":{"type":"function_call","id":"fc_` + id + `","call_id":"call_` + id + `","name":"run_command","arguments":"","status":"in_progress"}}`,
			`{"type":"response.function_call_arguments.delta","output_index":` + position + `,"item_id":"fc_` + id + `","delta":"{\"CommandLine\":\"echo ` + id + `\"}"}`,
			`{"type":"response.function_call_arguments.done","output_index":` + position + `,"item_id":"fc_` + id + `","arguments":"{\"CommandLine\":\"echo ` + id + `\"}"}`,
			`{"type":"response.output_item.done","output_index":` + position + `,"item":` + item + `}`,
		}
	}
	functionItem := func(id string) string {
		return `{"type":"function_call","id":"fc_` + id + `","call_id":"call_` + id + `","name":"run_command","arguments":"{\"CommandLine\":\"echo ` + id + `\"}","status":"completed"}`
	}
	reasoning := `{"type":"reasoning","id":"rs_1","summary":[],"encrypted_content":"gAAAA-signature"}`
	created := `{"type":"response.created","response":{"id":"resp_1","model":"Model-Exact","created_at":1,"status":"in_progress","output":[]}}`
	completed := func(output ...string) string {
		return `{"type":"response.completed","response":{"id":"resp_1","model":"Model-Exact","created_at":1,"status":"completed","output":[` + strings.Join(output, ",") + `],"usage":{"input_tokens":9,"output_tokens":2,"total_tokens":11}}}`
	}
	var toolThenReasoning []string
	toolThenReasoning = append(toolThenReasoning, created)
	toolThenReasoning = append(toolThenReasoning, functionCall(0, "a")...)
	toolThenReasoning = append(toolThenReasoning,
		`{"type":"response.output_item.added","output_index":1,"item":{"type":"reasoning","id":"rs_1","summary":[]}}`,
		`{"type":"response.output_item.done","output_index":1,"item":`+reasoning+`}`,
		completed(functionItem("a"), reasoning),
	)
	var parallelResponses []string
	parallelResponses = append(parallelResponses, created)
	parallelResponses = append(parallelResponses, functionCall(0, "a")...)
	parallelResponses = append(parallelResponses, functionCall(1, "b")...)
	parallelResponses = append(parallelResponses, completed(functionItem("a"), functionItem("b")))
	parallelClaude := []string{
		`{"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"Model-Exact","content":[],"usage":{"input_tokens":9,"output_tokens":0}}}`,
		`{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_a","name":"run_command","input":{}}}`,
		`{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"CommandLine\":\"echo a\"}"}}`,
		`{"type":"content_block_stop","index":0}`,
		`{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_b","name":"run_command","input":{}}}`,
		`{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"CommandLine\":\"echo b\"}"}}`,
		`{"type":"content_block_stop","index":1}`,
		`{"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":2}}`,
		`{"type":"message_stop"}`,
	}
	for _, test := range []struct {
		name      string
		upstream  string
		events    []string
		calls     []string
		signature bool
	}{
		{"responses tool call before reasoning signature", "openai-response", toolThenReasoning, []string{"call_a"}, true},
		{"responses parallel tool calls", "openai-response", parallelResponses, []string{"call_a", "call_b"}, false},
		{"anthropic parallel tool calls", "claude", parallelClaude, []string{"toolu_a", "toolu_b"}, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			s := &session{registry: builtin.Registry()}
			if out := s.handle(input{Type: "request", From: "gemini", To: test.upstream, Model: "Model-Exact", Stream: true, Body: json.RawMessage(geminiRequest)}); out.Error != "" {
				t.Fatal(out.Error)
			}
			var chunks [][]byte
			for _, event := range test.events {
				out := s.handle(input{Type: "chunk", Chunk: "data: " + event})
				if out.Error != "" {
					t.Fatalf("%s: %s", event, out.Error)
				}
				chunks = append(chunks, out.Chunks...)
			}
			finish := s.handle(input{Type: "finish"})
			if finish.Error != "" {
				t.Fatal(finish.Error)
			}
			chunks = append(chunks, finish.Chunks...)
			events := convertedEvents(t, chunks)
			var calls []string
			signatures, finishes := 0, 0
			for index, event := range events {
				candidates, _ := event["candidates"].([]any)
				for _, raw := range candidates {
					candidate := raw.(map[string]any)
					if reason, ok := candidate["finishReason"]; ok {
						finishes++
						if reason != "STOP" || index != len(events)-1 {
							t.Fatalf("finish reason %v at frame %d of %d", reason, index, len(events))
						}
					}
					content, _ := candidate["content"].(map[string]any)
					parts, _ := content["parts"].([]any)
					for _, part := range parts {
						fields := part.(map[string]any)
						if call, ok := fields["functionCall"].(map[string]any); ok {
							calls = append(calls, call["id"].(string))
						}
						if fields["thoughtSignature"] != nil {
							signatures++
						}
					}
				}
			}
			if finishes != 1 || strings.Join(calls, ",") != strings.Join(test.calls, ",") || (signatures == 1) != test.signature {
				t.Fatalf("finishes=%d calls=%v signatures=%d events=%v", finishes, calls, signatures, events)
			}
			if events[len(events)-1]["usageMetadata"] == nil {
				t.Fatalf("final frame lost usage: %v", events[len(events)-1])
			}
		})
	}
}
