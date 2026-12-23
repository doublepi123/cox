package main

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/translator/builtin"
)

func TestChatResponsesMultiChoiceStopDoesNotFinalizeOtherChoiceToolCall(t *testing.T) {
	_, events := chatResponses(t, []string{
		`{"id":"chat-multi","model":"Model-Exact","choices":[{"index":0,"delta":{"role":"assistant","content":"hello"},"finish_reason":null},{"index":1,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_b","type":"function","function":{"name":"read_file","arguments":"{"}}]},"finish_reason":null}]}`,
		`{"id":"chat-multi","model":"Model-Exact","choices":[{"index":0,"delta":{},"finish_reason":"stop"},{"index":1,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"path\":\"b.txt\"}"}}]},"finish_reason":"tool_calls"}]}`,
		"[DONE]",
	})
	response := terminalResponse(t, events, "completed")
	output, _ := response["output"].([]any)
	if len(output) != 2 {
		t.Fatalf("output length = %d, want 2: %v", len(output), response)
	}
	var message, call map[string]any
	for _, raw := range output {
		item, _ := raw.(map[string]any)
		switch item["type"] {
		case "message":
			message = item
		case "function_call":
			call = item
		}
	}
	if message == nil || call == nil {
		t.Fatalf("missing message or function call: %v", output)
	}
	content, _ := message["content"].([]any)
	if len(content) != 1 || content[0].(map[string]any)["text"] != "hello" || message["status"] != "completed" {
		t.Fatalf("message = %v", message)
	}
	if call["call_id"] != "call_b" || call["name"] != "read_file" || call["arguments"] != `{"path":"b.txt"}` || call["status"] != "completed" {
		t.Fatalf("function call = %v", call)
	}
}

func TestResponsesToGeminiImageGenerationIsGeminiScoped(t *testing.T) {
	for _, test := range []struct {
		name      string
		model     string
		wantImage bool
	}{
		{"gemini image model", "gemini-2.5-flash-image", true},
		{"text-only gemini model", "gemini-2.5-flash", false},
		{"non-gemini image model", "grok-imagine-image", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			s := &session{registry: builtin.Registry()}
			out := s.handle(input{
				Type:  "request",
				From:  "openai-response",
				To:    "gemini",
				Model: test.model,
				Body:  json.RawMessage(`{"input":"draw a cat","tools":[{"type":"image_generation","size":"1024x1024"}],"tool_choice":{"type":"image_generation"}}`),
			})
			if out.Error != "" {
				t.Fatal(out.Error)
			}
			var translated map[string]any
			if err := json.Unmarshal(out.Body, &translated); err != nil {
				t.Fatal(err)
			}
			config, _ := translated["generationConfig"].(map[string]any)
			_, hasImage := config["imageConfig"]
			if hasImage != test.wantImage {
				t.Fatalf("generationConfig.imageConfig present = %v, want %v: %s", hasImage, test.wantImage, out.Body)
			}
			modalities, _ := config["responseModalities"].([]any)
			hasImageModality := false
			for _, modality := range modalities {
				if strings.EqualFold(strings.TrimSpace(modality.(string)), "image") {
					hasImageModality = true
				}
			}
			if hasImageModality != test.wantImage {
				t.Fatalf("generationConfig.responseModalities = %v, want image %v: %s", modalities, test.wantImage, out.Body)
			}
		})
	}
}

func TestResponsesToCodexDocPipelinePreservesRequestNormalization(t *testing.T) {
	_, translated := start(t, "openai-response", "openai-response", `{"input":[{"role":"system","content":"rules"},{"type":"function_call","call_id":"call_a","name":"read","arguments":"   "}],"user":"caller","prompt_cache_key":"cache"}`, false)
	input, _ := translated["input"].([]any)
	if len(input) != 2 {
		t.Fatalf("input length = %d, want 2: %v", len(input), translated)
	}
	first := input[0].(map[string]any)
	if first["role"] != "developer" || first["content"] != "rules" {
		t.Fatalf("system role was not normalized: %v", first)
	}
	second := input[1].(map[string]any)
	if second["type"] != "function_call" || second["arguments"] != "{}" {
		t.Fatalf("empty function arguments were not normalized: %v", second)
	}
	if _, ok := translated["user"]; ok {
		t.Fatalf("user field was not removed: %v", translated)
	}
	if translated["prompt_cache_key"] != "cache" {
		t.Fatalf("prompt_cache_key was changed: %v", translated)
	}
}
