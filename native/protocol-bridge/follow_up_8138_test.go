package main

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/MoeForge/moego/ojson"
	"github.com/router-for-me/CLIProxyAPI/v8/sdk/translator/builtin"
)

const bridgeGeminiToolCallSignature = "EjQKMgEMOdbHO0Gd+c9Mxk4ELwPGbpCEcp2mFfYYLix2UVtBH3fL8GECc4+JITVnHF4qZDsA"

func TestOpenAIToGeminiParallelToolCallSignatures(t *testing.T) {
	t.Run("first_valid_gemini_signature_preserved_and_unsigned_sibling_omitted", func(t *testing.T) {
		body := `{"messages":[{"role":"assistant","tool_calls":[` +
			`{"id":"call_1","type":"function","function":{"name":"tool_a","arguments":"{}"},"extra_content":{"google":{"thought_signature":"gemini#` + bridgeGeminiToolCallSignature + `"}}},` +
			`{"id":"call_2","type":"function","function":{"name":"tool_b","arguments":"{}"}}` +
			`]}]}`
		s := &session{registry: builtin.Registry()}
		out := s.handle(input{Type: "request", From: "openai", To: "gemini", Model: "gemini-3.5-flash", Body: json.RawMessage(body)})
		if out.Error != "" {
			t.Fatal(out.Error)
		}
		parts := ojson.GetBytesNoCopy(out.Body, "contents.0.parts").Array()
		if len(parts) != 2 {
			t.Fatalf("parts = %d, want 2: %s", len(parts), out.Body)
		}
		if got := parts[0].Get("thoughtSignature").String(); got != bridgeGeminiToolCallSignature {
			t.Fatalf("first part thoughtSignature = %q, want %q: %s", got, bridgeGeminiToolCallSignature, out.Body)
		}
		if parts[1].Get("thoughtSignature").Exists() {
			t.Fatalf("unsigned sibling must not have thoughtSignature: %s", out.Body)
		}
	})

	t.Run("unsigned_siblings_omit_signature_after_first_bypass", func(t *testing.T) {
		s := &session{registry: builtin.Registry()}
		out := s.handle(input{Type: "request", From: "openai", To: "gemini", Model: "gemini-3.5-flash", Body: json.RawMessage(`{"messages":[{"role":"assistant","tool_calls":[{"id":"call_1","type":"function","function":{"name":"tool_a","arguments":"{}"}},{"id":"call_2","type":"function","function":{"name":"tool_b","arguments":"{}"}}]}]}`)})
		if out.Error != "" {
			t.Fatal(out.Error)
		}
		parts := ojson.GetBytesNoCopy(out.Body, "contents.0.parts").Array()
		if len(parts) != 2 {
			t.Fatalf("parts = %d, want 2: %s", len(parts), out.Body)
		}
		if got := parts[0].Get("thoughtSignature").String(); got != "skip_thought_signature_validator" {
			t.Fatalf("first part thoughtSignature = %q, want bypass: %s", got, out.Body)
		}
		if parts[1].Get("thoughtSignature").Exists() {
			t.Fatalf("second parallel part must be unsigned: %s", out.Body)
		}
	})

	t.Run("siblings_drop_incompatible_and_bypass_but_keep_valid_gemini_signature", func(t *testing.T) {
		body := `{"messages":[{"role":"assistant","tool_calls":[` +
			`{"id":"call_1","type":"function","function":{"name":"tool_a","arguments":"{}"}},` +
			`{"id":"call_2","type":"function","function":{"name":"tool_b","arguments":"{}"},"extra_content":{"google":{"thought_signature":"not-a-provider-signature"}}},` +
			`{"id":"call_3","type":"function","function":{"name":"tool_c","arguments":"{}"},"extra_content":{"google":{"thought_signature":"skip_thought_signature_validator"}}},` +
			`{"id":"call_4","type":"function","function":{"name":"tool_d","arguments":"{}"},"extra_content":{"google":{"thought_signature":"gemini#` + bridgeGeminiToolCallSignature + `"}}}` +
			`]}]}`
		s := &session{registry: builtin.Registry()}
		out := s.handle(input{Type: "request", From: "openai", To: "gemini", Model: "gemini-3.5-flash", Body: json.RawMessage(body)})
		if out.Error != "" {
			t.Fatal(out.Error)
		}
		parts := ojson.GetBytesNoCopy(out.Body, "contents.0.parts").Array()
		if len(parts) != 4 {
			t.Fatalf("parts = %d, want 4: %s", len(parts), out.Body)
		}
		if got := parts[0].Get("thoughtSignature").String(); got != "skip_thought_signature_validator" {
			t.Fatalf("first part thoughtSignature = %q, want bypass: %s", got, out.Body)
		}
		if parts[1].Get("thoughtSignature").Exists() {
			t.Fatalf("incompatible sibling signature should be omitted: %s", out.Body)
		}
		if parts[2].Get("thoughtSignature").Exists() {
			t.Fatalf("bypass sibling signature should be omitted: %s", out.Body)
		}
		if got := parts[3].Get("thoughtSignature").String(); got != bridgeGeminiToolCallSignature {
			t.Fatalf("fourth part thoughtSignature = %q, want %q: %s", got, bridgeGeminiToolCallSignature, out.Body)
		}
	})
}

func TestGeminiRequestNormalizesFunctionDeclarationCaseAndSchemaTypes(t *testing.T) {
	t.Run("camel_case_declarations_and_uppercase_schema_types", func(t *testing.T) {
		body := `{"contents":[{"role":"user","parts":[{"text":"search"}]}],"tools":[{"functionDeclarations":[{"name":"search","parameters":{"type":"OBJECT","minProperties":"1","properties":{"query":{"type":"STRING","minLength":"1"},"tags":{"type":"ARRAY","minItems":"2","items":{"type":"STRING"}},"limit":{"type":"INTEGER"},"verbose":{"type":"BOOLEAN"}},"required":["query"]}}]}],"generationConfig":{"responseSchema":{"type":"OBJECT","properties":{"summary":{"type":"STRING"}}}}}`
		s := &session{registry: builtin.Registry()}
		out := s.handle(input{Type: "request", From: "gemini", To: "gemini", Model: "gemini-3-flash", Body: json.RawMessage(body)})
		if out.Error != "" {
			t.Fatal(out.Error)
		}
		if ojson.GetBytesNoCopy(out.Body, "tools.0.function_declarations").Exists() {
			t.Fatalf("camelCase declarations were rewritten to snake_case: %s", out.Body)
		}
		params := ojson.GetBytesNoCopy(out.Body, "tools.0.functionDeclarations.0.parametersJsonSchema")
		for _, check := range []struct {
			path string
			want string
		}{
			{"type", "object"},
			{"properties.query.type", "string"},
			{"properties.tags.type", "array"},
			{"properties.tags.items.type", "string"},
			{"properties.limit.type", "integer"},
			{"properties.verbose.type", "boolean"},
		} {
			got := params.Get(check.path)
			if got.Type != ojson.String || got.String() != check.want {
				t.Fatalf("parametersJsonSchema.%s = %s, want %q: %s", check.path, got.Raw, check.want, out.Body)
			}
		}
		if got := params.Get("minProperties"); got.Type != ojson.Number || got.Int() != 1 {
			t.Fatalf("parametersJsonSchema.minProperties = %s, want number 1: %s", got.Raw, out.Body)
		}
		if got := params.Get("properties.query.minLength"); got.Type != ojson.Number || got.Int() != 1 {
			t.Fatalf("parametersJsonSchema.properties.query.minLength = %s, want number 1: %s", got.Raw, out.Body)
		}
		responseSchema := ojson.GetBytesNoCopy(out.Body, "generationConfig.responseJsonSchema")
		if got := responseSchema.Get("type"); got.Type != ojson.String || got.String() != "object" {
			t.Fatalf("responseJsonSchema.type = %s, want object: %s", got.Raw, out.Body)
		}
		if got := responseSchema.Get("properties.summary.type"); got.Type != ojson.String || got.String() != "string" {
			t.Fatalf("responseJsonSchema.properties.summary.type = %s, want string: %s", got.Raw, out.Body)
		}
	})

	t.Run("snake_case_declarations_and_numeric_proto_schema_types", func(t *testing.T) {
		body := `{"contents":[{"role":"user","parts":[{"text":"search"}]}],"tools":[{"function_declarations":[{"name":"search","parameters_json_schema":{"type":6,"properties":{"query":{"type":1},"tags":{"type":5,"items":{"type":1}},"limit":{"type":3},"verbose":{"type":4}}}}]}],"generation_config":{"response_json_schema":{"type":6,"properties":{"score":{"type":2}}}}}`
		s := &session{registry: builtin.Registry()}
		out := s.handle(input{Type: "request", From: "gemini", To: "gemini", Model: "gemini-3-flash", Body: json.RawMessage(body)})
		if out.Error != "" {
			t.Fatal(out.Error)
		}
		params := ojson.GetBytesNoCopy(out.Body, "tools.0.function_declarations.0.parameters_json_schema")
		for _, check := range []struct {
			path string
			want string
		}{
			{"type", "object"},
			{"properties.query.type", "string"},
			{"properties.tags.type", "array"},
			{"properties.tags.items.type", "string"},
			{"properties.limit.type", "integer"},
			{"properties.verbose.type", "boolean"},
		} {
			got := params.Get(check.path)
			if got.Type != ojson.String || got.String() != check.want {
				t.Fatalf("parameters_json_schema.%s = %s, want %q: %s", check.path, got.Raw, check.want, out.Body)
			}
		}
		responseSchema := ojson.GetBytesNoCopy(out.Body, "generation_config.response_json_schema")
		if got := responseSchema.Get("type"); got.Type != ojson.String || got.String() != "object" {
			t.Fatalf("response_json_schema.type = %s, want object: %s", got.Raw, out.Body)
		}
		if got := responseSchema.Get("properties.score.type"); got.Type != ojson.String || got.String() != "number" {
			t.Fatalf("response_json_schema.properties.score.type = %s, want number: %s", got.Raw, out.Body)
		}
	})
}

func TestClaudeToResponsesStreamKeepsRefusalDetails(t *testing.T) {
	s, _ := start(t, "openai-response", "claude", `{"input":"hello","max_output_tokens":100}`, true)
	var events []map[string]any
	for _, frame := range []string{
		`{"type":"message_start","message":{"id":"msg_refusal","type":"message","model":"Model-Exact","role":"assistant","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":5,"output_tokens":0}}}`,
		`{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`,
		`{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"I cannot help with that."}}`,
		`{"type":"content_block_stop","index":0}`,
		`{"type":"message_delta","delta":{"stop_reason":"refusal","stop_details":{"category":"cyber","explanation":"Blocked by policy"}},"usage":{"output_tokens":7}}`,
		`{"type":"message_stop"}`,
	} {
		out := s.handle(input{Type: "chunk", Chunk: "data: " + frame})
		if out.Error != "" {
			t.Fatal(out.Error)
		}
		events = append(events, convertedEvents(t, out.Chunks)...)
	}
	finish := s.handle(input{Type: "finish"})
	if finish.Error != "" {
		t.Fatal(finish.Error)
	}
	events = append(events, convertedEvents(t, finish.Chunks)...)
	var terminal map[string]any
	for _, event := range events {
		if event["type"] == "response.incomplete" {
			terminal, _ = event["response"].(map[string]any)
		}
	}
	if terminal == nil {
		t.Fatalf("missing response.incomplete terminal event: %v", events)
	}
	incomplete, _ := terminal["incomplete_details"].(map[string]any)
	if incomplete["reason"] != "content_filter" {
		t.Fatalf("incomplete_details.reason = %v, want content_filter: %v", incomplete["reason"], terminal)
	}
	errorInfo, _ := terminal["error"].(map[string]any)
	if errorInfo["code"] != "cyber" || errorInfo["message"] != "Blocked by policy" {
		t.Fatalf("refusal error details = %v, want cyber/Blocked by policy: %v", errorInfo, terminal)
	}
}

func TestBridgeKeepsClaudeGeminiCompatModeOffByDefault(t *testing.T) {
	s := &session{registry: builtin.Registry()}
	request := `{"contents":[{"role":"user","parts":[{"text":"hi"}]},{"role":"model","parts":[{"thought":true,"text":"hidden thought","thoughtSignature":"` + bridgeGeminiToolCallSignature + `"},{"functionCall":{"id":"call_1","name":"ping","args":{}},"thoughtSignature":"` + bridgeGeminiToolCallSignature + `"}]},{"role":"user","parts":[{"functionResponse":{"id":"call_1","name":"ping","response":{"ok":true}}}]}]}`
	out := s.handle(input{Type: "request", From: "gemini", To: "claude", Model: "gemini-4-neon-cc-format", Body: json.RawMessage(request)})
	if out.Error != "" {
		t.Fatal(out.Error)
	}
	if strings.Contains(string(out.Body), bridgeGeminiToolCallSignature) || strings.Contains(string(out.Body), `"type":"thinking"`) || strings.Contains(string(out.Body), "hidden thought") {
		t.Fatalf("default gemini-to-claude translation dropped the wrong request fields: %s", out.Body)
	}

	t.Run("opaque_non_gemini_signature_dropped_on_direct_stream", func(t *testing.T) {
		wire, events := claudeGeminiDirectStream(t, "opaque-claude-signature-not-gemini")
		assertClaudeGeminiStreamContent(t, events)
		if strings.Contains(wire, "thoughtSignature") || strings.Contains(wire, "opaque-claude-signature-not-gemini") {
			t.Fatalf("direct Claude-to-Gemini stream forwarded a compat signature: %s", wire)
		}
	})

	t.Run("compatible_gemini_signature_preserved_without_compat_carrier", func(t *testing.T) {
		wire, events := claudeGeminiDirectStream(t, bridgeGeminiToolCallSignature)
		assertClaudeGeminiStreamContent(t, events)
		sawSignature := false
		for _, event := range events {
			candidates, _ := event["candidates"].([]any)
			for _, raw := range candidates {
				candidate := raw.(map[string]any)
				content, _ := candidate["content"].(map[string]any)
				parts, _ := content["parts"].([]any)
				for _, rawPart := range parts {
					part := rawPart.(map[string]any)
					if part["thought"] == true && part["thoughtSignature"] == bridgeGeminiToolCallSignature {
						sawSignature = true
					}
					if _, ok := part["functionCall"]; ok && part["thoughtSignature"] != nil {
						t.Fatalf("compatible signature leaked onto functionCall without compat mode: %v", part)
					}
				}
			}
		}
		if !sawSignature || !strings.Contains(wire, bridgeGeminiToolCallSignature) {
			t.Fatalf("compatible Gemini signature was not preserved as its own thought part: %s", wire)
		}
	})
}

func claudeGeminiDirectStream(t *testing.T, signature string) (string, []map[string]any) {
	t.Helper()
	request := `{"contents":[{"role":"user","parts":[{"text":"Weather in Tokyo?"}]}],"tools":[{"functionDeclarations":[{"name":"get_weather","parameters":{"type":"object","properties":{"city":{"type":"string"}}}}]}]}`
	s := &session{registry: builtin.Registry()}
	out := s.handle(input{Type: "request", From: "gemini", To: "claude", Model: "gemini-4-neon-cc-format", Stream: true, Body: json.RawMessage(request)})
	if out.Error != "" {
		t.Fatal(out.Error)
	}
	var chunks [][]byte
	for _, frame := range []string{
		`{"type":"message_start","message":{"id":"msg_1","type":"message","model":"Model-Exact","role":"assistant","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":9,"output_tokens":0}}}`,
		`{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}`,
		`{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Inspect weather"}}`,
		`{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"` + signature + `"}}`,
		`{"type":"content_block_stop","index":0}`,
		`{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"call_1","name":"get_weather","input":{}}}`,
		`{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"city\":\"Tokyo\"}"}}`,
		`{"type":"content_block_stop","index":1}`,
		`{"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"input_tokens":9,"output_tokens":7}}`,
		`{"type":"message_stop"}`,
	} {
		out := s.handle(input{Type: "chunk", Chunk: "data: " + frame})
		if out.Error != "" {
			t.Fatalf("%s: %s", frame, out.Error)
		}
		chunks = append(chunks, out.Chunks...)
	}
	finish := s.handle(input{Type: "finish"})
	if finish.Error != "" {
		t.Fatal(finish.Error)
	}
	chunks = append(chunks, finish.Chunks...)
	var wire strings.Builder
	for _, chunk := range chunks {
		wire.Write(chunk)
	}
	return wire.String(), convertedEvents(t, chunks)
}

func assertClaudeGeminiStreamContent(t *testing.T, events []map[string]any) {
	t.Helper()
	sawThought, sawCall, finishes := false, false, 0
	for index, event := range events {
		candidates, _ := event["candidates"].([]any)
		for _, raw := range candidates {
			candidate := raw.(map[string]any)
			if reason, ok := candidate["finishReason"]; ok {
				finishes++
				if reason != "STOP" || index != len(events)-1 {
					t.Fatalf("finishReason %v at frame %d of %d", reason, index, len(events))
				}
			}
			content, _ := candidate["content"].(map[string]any)
			parts, _ := content["parts"].([]any)
			for _, rawPart := range parts {
				part := rawPart.(map[string]any)
				if part["thought"] == true && part["text"] == "Inspect weather" {
					sawThought = true
				}
				if call, ok := part["functionCall"].(map[string]any); ok {
					if call["name"] != "get_weather" || call["id"] != "call_1" {
						t.Fatalf("functionCall = %v", call)
					}
					args, _ := call["args"].(map[string]any)
					if args["city"] != "Tokyo" {
						t.Fatalf("functionCall args = %v", call["args"])
					}
					sawCall = true
				}
			}
		}
	}
	if !sawThought || !sawCall || finishes != 1 {
		t.Fatalf("sawThought=%v sawCall=%v finishes=%d events=%v", sawThought, sawCall, finishes, events)
	}
	usage, _ := events[len(events)-1]["usageMetadata"].(map[string]any)
	if usage == nil || usage["promptTokenCount"] != float64(9) || usage["candidatesTokenCount"] != float64(7) {
		t.Fatalf("terminal usageMetadata = %v", events[len(events)-1]["usageMetadata"])
	}
}
