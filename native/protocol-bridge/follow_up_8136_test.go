package main

import (
	"encoding/json"
	"testing"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/translator/builtin"
)

func TestClaude56ModelsApplyTranslatorDefaultsAndEffort(t *testing.T) {
	for _, model := range []string{"claude-opus-5-6", "claude-sonnet-5-6"} {
		t.Run(model+"/chat", func(t *testing.T) {
			s := &session{registry: builtin.Registry()}
			out := s.handle(input{
				Type:  "request",
				From:  "openai",
				To:    "claude",
				Model: model,
				Body:  json.RawMessage(`{"messages":[{"role":"user","content":"hi"}],"reasoning_effort":"xhigh"}`),
			})
			if out.Error != "" {
				t.Fatal(out.Error)
			}
			var body map[string]any
			if err := json.Unmarshal(out.Body, &body); err != nil {
				t.Fatal(err)
			}
			thinking, _ := body["thinking"].(map[string]any)
			outputConfig, _ := body["output_config"].(map[string]any)
			if body["max_tokens"] != float64(128000) || thinking["type"] != "adaptive" || outputConfig["effort"] != "xhigh" {
				t.Fatalf("unexpected Claude 5.6 chat translation: %s", out.Body)
			}
		})

		t.Run(model+"/responses", func(t *testing.T) {
			s := &session{registry: builtin.Registry()}
			out := s.handle(input{
				Type:  "request",
				From:  "openai-response",
				To:    "claude",
				Model: model,
				Body:  json.RawMessage(`{"input":"hi","max_output_tokens":200000,"reasoning":{"effort":"high"}}`),
			})
			if out.Error != "" {
				t.Fatal(out.Error)
			}
			var body map[string]any
			if err := json.Unmarshal(out.Body, &body); err != nil {
				t.Fatal(err)
			}
			thinking, _ := body["thinking"].(map[string]any)
			outputConfig, _ := body["output_config"].(map[string]any)
			if body["max_tokens"] != float64(128000) || thinking["type"] != "adaptive" || outputConfig["effort"] != "high" {
				t.Fatalf("unexpected Claude 5.6 responses translation: %s", out.Body)
			}
		})
	}
}
