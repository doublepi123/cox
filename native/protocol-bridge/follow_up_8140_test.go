/*
Portions of this file are adapted from CLIProxyAPI v8.1.40
(tag commit d7cf8b619c3f817540e4b9ec5761bf1eec1cf7b2), from:
  - internal/translator/gemini/openai/responses/signature_carrier_test.go
  - internal/translator/antigravity/gemini/antigravity_gemini_response_test.go
  - internal/translator/antigravity/gemini/antigravity_request_format_test.go
  - internal/translator/antigravity/openai/chat-completions/antigravity_openai_response_test.go
  - sdk/translator/registry_test.go

MIT License

Copyright (c) 2025-2005.9 Luis Pater
Copyright (c) 2025.9-present Router-For.ME

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/MoeForge/moego/ojson"
	tr "github.com/router-for-me/CLIProxyAPI/v8/sdk/translator"
	"github.com/router-for-me/CLIProxyAPI/v8/sdk/translator/builtin"
)

func bridgeGeminiToolSignature(tag string) string {
	inner := append([]byte{0x0a, byte(len(tag))}, []byte(tag)...)
	outer := append([]byte{0x12, byte(len(inner))}, inner...)
	return base64.StdEncoding.EncodeToString(outer)
}

func responseOutputItems(t *testing.T, response map[string]any) []string {
	t.Helper()
	raw, _ := response["output"].([]any)
	items := make([]string, 0, len(raw)+1)
	for _, entry := range raw {
		encoded, err := json.Marshal(entry)
		if err != nil {
			t.Fatal(err)
		}
		items = append(items, string(encoded))
	}
	return items
}

func replayedFunctionCallSignature(t *testing.T, items []string) string {
	t.Helper()
	s := &session{registry: builtin.Registry()}
	body := `{"input":[` + strings.Join(items, ",") + `],"tools":[{"type":"function","name":"shell","parameters":{"type":"object"}}]}`
	out := s.handle(input{Type: "request", From: "openai-response", To: "gemini", Model: "gemini-4-neon", Body: json.RawMessage(body)})
	if out.Error != "" {
		t.Fatal(out.Error)
	}
	var functionCallPart ojson.Result
	ojson.GetBytesNoCopy(out.Body, "contents").ForEach(func(_, content ojson.Result) bool {
		content.Get("parts").ForEach(func(_, part ojson.Result) bool {
			if part.Get("functionCall").Exists() {
				functionCallPart = part
				return false
			}
			return true
		})
		return !functionCallPart.Exists()
	})
	if !functionCallPart.Exists() {
		t.Fatalf("expected functionCall in translated request: %s", out.Body)
	}
	return functionCallPart.Get("thoughtSignature").String()
}

func TestGeminiToResponsesServerToolSignatureIsolation(t *testing.T) {
	toolCallSignature := bridgeGeminiToolSignature("11111111-1111-4111-8111-111111111111")
	toolResponseSignature := bridgeGeminiToolSignature("22222222-2222-4222-8222-222222222222")
	detachedSignature := bridgeGeminiToolSignature("33333333-3333-4333-8333-333333333333")

	t.Run("nonstream", func(t *testing.T) {
		s := &session{registry: builtin.Registry()}
		request := s.handle(input{Type: "request", From: "openai-response", To: "gemini", Model: "gemini-4-neon", Body: json.RawMessage(`{"input":"search","tools":[{"type":"function","name":"shell","parameters":{"type":"object"}}]}`)})
		if request.Error != "" {
			t.Fatal(request.Error)
		}
		upstream := `{"candidates":[{"content":{"role":"model","parts":[` +
			`{"toolCall":{"id":"call_744","toolType":"GOOGLE_SEARCH_WEB","args":{"queries":["latest linux kernel"]}},"thoughtSignature":"` + toolCallSignature + `"},` +
			`{"functionCall":{"name":"shell","args":{"cmd":"uname -r"},"id":"call_687"}},` +
			`{"toolResponse":{"id":"call_744","toolType":"GOOGLE_SEARCH_WEB","response":{"results":[]}},"thoughtSignature":"` + toolResponseSignature + `"}` +
			`]},"finishReason":"STOP"}],"responseId":"resp_9372_nonstream"}`
		reply := s.handle(input{Type: "response", Body: json.RawMessage(upstream)})
		if reply.Error != "" {
			t.Fatal(reply.Error)
		}
		var result map[string]any
		if err := json.Unmarshal(reply.Body, &result); err != nil {
			t.Fatal(err)
		}
		items := responseOutputItems(t, result)
		for _, rawItem := range items {
			if ojson.Parse(rawItem).Get("type").String() == "reasoning" {
				t.Fatalf("server-side tool signatures must not emit detached reasoning carrier: %s", reply.Body)
			}
		}
		if len(items) != 1 || ojson.Parse(items[0]).Get("type").String() != "function_call" {
			t.Fatalf("unexpected output items: %s", reply.Body)
		}
		items = append(items, `{"type":"function_call_output","call_id":"call_687","output":"6.8.0"}`)
		if got := replayedFunctionCallSignature(t, items); got != "skip_thought_signature_validator" {
			t.Fatalf("replayed functionCall thoughtSignature = %q, want bypass", got)
		}
	})

	t.Run("stream", func(t *testing.T) {
		s := &session{registry: builtin.Registry()}
		request := s.handle(input{Type: "request", From: "openai-response", To: "gemini", Model: "gemini-4-neon", Stream: true, Body: json.RawMessage(`{"input":"search","stream":true,"tools":[{"type":"function","name":"shell","parameters":{"type":"object"}}]}`)})
		if request.Error != "" {
			t.Fatal(request.Error)
		}
		chunks := []string{
			`data: {"candidates":[{"content":{"role":"model","parts":[{"thought":true,"text":"planning"}]}}],"responseId":"resp_9372_stream"}`,
			`data: {"candidates":[{"content":{"role":"model","parts":[{"toolCall":{"id":"call_744","toolType":"GOOGLE_SEARCH_WEB","args":{"queries":["latest linux kernel"]}},"thoughtSignature":"` + toolCallSignature + `"}]}}],"responseId":"resp_9372_stream"}`,
			`data: {"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"name":"shell","args":{"cmd":"uname -r"},"id":"call_687"}}]}}],"responseId":"resp_9372_stream"}`,
			`data: {"candidates":[{"content":{"role":"model","parts":[{"toolResponse":{"id":"call_744","toolType":"GOOGLE_SEARCH_WEB","response":{"results":[]}},"thoughtSignature":"` + toolResponseSignature + `"},{"text":"","thoughtSignature":"` + detachedSignature + `"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":2,"totalTokenCount":7},"responseId":"resp_9372_stream"}`,
		}
		var chunksOut [][]byte
		for _, rawChunk := range chunks {
			out := s.handle(input{Type: "chunk", Chunk: rawChunk})
			if out.Error != "" {
				t.Fatal(out.Error)
			}
			chunksOut = append(chunksOut, out.Chunks...)
		}
		finish := s.handle(input{Type: "finish"})
		if finish.Error != "" {
			t.Fatal(finish.Error)
		}
		chunksOut = append(chunksOut, finish.Chunks...)
		var terminal map[string]any
		for _, event := range convertedEvents(t, chunksOut) {
			if event["type"] == "response.completed" {
				terminal, _ = event["response"].(map[string]any)
			}
		}
		if terminal == nil {
			t.Fatalf("missing response.completed event: %v", convertedEvents(t, chunksOut))
		}
		items := responseOutputItems(t, terminal)
		for _, rawItem := range items {
			item := ojson.Parse(rawItem)
			if item.Get("type").String() == "reasoning" && item.Get("encrypted_content").String() != "" {
				t.Fatalf("server-side tool signature leaked into reasoning item encrypted_content: %s", rawItem)
			}
		}
		items = append(items, `{"type":"function_call_output","call_id":"call_687","output":"6.8.0"}`)
		if got := replayedFunctionCallSignature(t, items); got != "skip_thought_signature_validator" {
			t.Fatalf("replayed functionCall thoughtSignature = %q, want bypass", got)
		}
	})
}

func TestGeminiToResponsesNullServerToolFieldPreservesText(t *testing.T) {
	t.Run("nonstream", func(t *testing.T) {
		s := &session{registry: builtin.Registry()}
		request := s.handle(input{Type: "request", From: "openai-response", To: "gemini", Model: "gemini-4-neon", Body: json.RawMessage(`{"input":"hi"}`)})
		if request.Error != "" {
			t.Fatal(request.Error)
		}
		reply := s.handle(input{Type: "response", Body: json.RawMessage(`{"candidates":[{"content":{"role":"model","parts":[{"text":"visible","toolCall":null}]},"finishReason":"STOP"}],"responseId":"resp_9372_null"}`)})
		if reply.Error != "" {
			t.Fatal(reply.Error)
		}
		if got := ojson.GetBytesNoCopy(reply.Body, "output.0.content.0.text").String(); got != "visible" {
			t.Fatalf("output text = %q, want visible: %s", got, reply.Body)
		}
	})

	t.Run("openai_chat", func(t *testing.T) {
		s := &session{registry: builtin.Registry()}
		request := s.handle(input{Type: "request", From: "openai", To: "gemini", Model: "gemini-4-neon", Body: json.RawMessage(`{"messages":[{"role":"user","content":"hi"}]}`)})
		if request.Error != "" {
			t.Fatal(request.Error)
		}
		reply := s.handle(input{Type: "response", Body: json.RawMessage(`{"candidates":[{"content":{"role":"model","parts":[{"text":"visible","toolCall":null}]},"finishReason":"STOP"}],"responseId":"resp_9372_null_chat"}`)})
		if reply.Error != "" {
			t.Fatal(reply.Error)
		}
		if !strings.Contains(string(reply.Body), "visible") {
			t.Fatalf("output text missing: %s", reply.Body)
		}
	})

	t.Run("claude", func(t *testing.T) {
		s := &session{registry: builtin.Registry()}
		request := s.handle(input{Type: "request", From: "claude", To: "gemini", Model: "gemini-4-neon", Body: json.RawMessage(`{"max_tokens":100,"messages":[{"role":"user","content":"hi"}]}`)})
		if request.Error != "" {
			t.Fatal(request.Error)
		}
		reply := s.handle(input{Type: "response", Body: json.RawMessage(`{"candidates":[{"content":{"role":"model","parts":[{"text":"visible","toolCall":null}]},"finishReason":"STOP"}],"responseId":"resp_9372_null_claude"}`)})
		if reply.Error != "" {
			t.Fatal(reply.Error)
		}
		if !strings.Contains(string(reply.Body), "visible") {
			t.Fatalf("output text missing: %s", reply.Body)
		}
	})

	t.Run("stream", func(t *testing.T) {
		s := &session{registry: builtin.Registry()}
		request := s.handle(input{Type: "request", From: "openai-response", To: "gemini", Model: "gemini-4-neon", Stream: true, Body: json.RawMessage(`{"input":"hi","stream":true}`)})
		if request.Error != "" {
			t.Fatal(request.Error)
		}
		var chunksOut [][]byte
		for _, rawChunk := range []string{
			`data: {"candidates":[{"content":{"role":"model","parts":[{"text":"visible","toolCall":null}]}}],"responseId":"resp_9372_null_stream"}`,
			`data: {"candidates":[{"content":{"role":"model","parts":[]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":2,"totalTokenCount":7},"responseId":"resp_9372_null_stream"}`,
		} {
			out := s.handle(input{Type: "chunk", Chunk: rawChunk})
			if out.Error != "" {
				t.Fatal(out.Error)
			}
			chunksOut = append(chunksOut, out.Chunks...)
		}
		finish := s.handle(input{Type: "finish"})
		if finish.Error != "" {
			t.Fatal(finish.Error)
		}
		chunksOut = append(chunksOut, finish.Chunks...)
		events := convertedEvents(t, chunksOut)
		var terminal map[string]any
		for _, event := range events {
			if event["type"] == "response.completed" {
				terminal, _ = event["response"].(map[string]any)
			}
		}
		if terminal == nil {
			t.Fatalf("missing response.completed event: %v", events)
		}
		if got := ojson.GetBytesNoCopy(mustJSON(t, terminal), "output.0.content.0.text").String(); got != "visible" {
			t.Fatalf("streamed output text = %q, want visible: %v", got, terminal)
		}
	})
}

func mustJSON(t *testing.T, value any) []byte {
	t.Helper()
	encoded, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return encoded
}

func TestAntigravitySystemInstructionPreservesHTML(t *testing.T) {
	s := &session{registry: builtin.Registry()}
	out := s.handle(input{
		Type:  "request",
		From:  "gemini",
		To:    "antigravity",
		Model: "gemini-3-flash",
		Body:  json.RawMessage(`{"systemInstruction":{"role":"user","parts":[{"text":"<identity>\nYou are Antigravity & friends.\n</identity>"},{"text":"<rules>\na < b && c > d\n</rules>"}]},"contents":[{"role":"user","parts":[{"text":"hi"}]}]}`),
	})
	if out.Error != "" {
		t.Fatal(out.Error)
	}
	want := "<identity>\nYou are Antigravity & friends.\n</identity>\n\n<rules>\na < b && c > d\n</rules>"
	if got := ojson.GetBytesNoCopy(out.Body, "request.systemInstruction.parts.0.text").String(); got != want {
		t.Fatalf("systemInstruction text = %q, want %q: %s", got, want, out.Body)
	}
	raw := string(out.Body)
	for _, escape := range []string{`\u003c`, `\u003e`, `\u0026`} {
		if strings.Contains(raw, escape) {
			t.Fatalf("output unexpectedly contains HTML escape %s: %s", escape, raw)
		}
	}
	for _, literal := range []string{"<identity>", "</identity>", "<rules>", "a < b && c > d"} {
		if !strings.Contains(raw, literal) {
			t.Fatalf("output missing literal %q: %s", literal, raw)
		}
	}
}

func TestAntigravityStreamToolNameMapPinnedPerStream(t *testing.T) {
	reqWithRenamedTool := []byte(`{"tools":[{"functionDeclarations":[{"name":"mcp/search"}]}]}`)
	reqWithoutRenamedTool := []byte(`{"tools":[{"functionDeclarations":[{"name":"plain_tool"}]}]}`)
	textChunk := []byte(`data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"text":"thinking"}]}}]}}`)
	toolChunk := []byte(`data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"name":"mcp_search","args":{"q":"test"}}}]}}]}}`)

	t.Run("gemini", func(t *testing.T) {
		ctx := context.WithValue(context.Background(), "alt", "")
		var param any
		_ = builtin.Registry().TranslateStream(ctx, tr.FormatAntigravity, tr.FormatGemini, "gemini-2.5-pro", reqWithoutRenamedTool, nil, textChunk, &param)
		chunks := builtin.Registry().TranslateStream(ctx, tr.FormatAntigravity, tr.FormatGemini, "gemini-2.5-pro", reqWithRenamedTool, nil, toolChunk, &param)
		if len(chunks) != 1 {
			t.Fatalf("expected 1 chunk output, got %d", len(chunks))
		}
		if got := ojson.GetBytesNoCopy(chunks[0], "candidates.0.content.parts.0.functionCall.name").String(); got != "mcp_search" {
			t.Fatalf("tool name = %q, want %q", got, "mcp_search")
		}
	})

	t.Run("openai", func(t *testing.T) {
		chatReqWithoutRenamedTool := []byte(`{"model":"gemini-2.5-pro","tools":[{"type":"function","function":{"name":"plain_tool"}}]}`)
		chatReqWithRenamedTool := []byte(`{"model":"gemini-2.5-pro","tools":[{"type":"function","function":{"name":"mcp/search"}}]}`)
		var param any
		_ = builtin.Registry().TranslateStream(context.Background(), tr.FormatAntigravity, tr.FormatOpenAI, "gemini-2.5-pro", chatReqWithoutRenamedTool, nil, textChunk, &param)
		chunks := builtin.Registry().TranslateStream(context.Background(), tr.FormatAntigravity, tr.FormatOpenAI, "gemini-2.5-pro", chatReqWithRenamedTool, nil, toolChunk, &param)
		if len(chunks) != 1 {
			t.Fatalf("expected 1 chunk output, got %d", len(chunks))
		}
		if got := ojson.GetBytesNoCopy(chunks[0], "choices.0.delta.tool_calls.0.function.name").String(); got != "mcp_search" {
			t.Fatalf("tool name = %q, want %q", got, "mcp_search")
		}
	})
}

func TestRegistryTokenCountCallbackCanMutateRegistry(t *testing.T) {
	const (
		client   tr.Format = "client"
		upstream tr.Format = "upstream"
	)

	t.Run("unregister self", func(t *testing.T) {
		registry := tr.NewRegistry()
		registry.Register(client, upstream, nil, tr.ResponseTransform{
			TokenCount: func(context.Context, int64) []byte {
				registry.Unregister(client, upstream)
				return []byte("converted")
			},
		})
		done := make(chan []byte, 1)
		go func() {
			done <- registry.TranslateTokenCount(context.Background(), upstream, client, 42, []byte("original"))
		}()
		timer := time.NewTimer(2 * time.Second)
		defer timer.Stop()
		select {
		case got := <-done:
			if string(got) != "converted" {
				t.Fatalf("in-flight TranslateTokenCount = %q, want converted", got)
			}
		case <-timer.C:
			t.Fatal("TranslateTokenCount blocked when callback called Unregister")
		}
		if got := registry.TranslateTokenCount(context.Background(), upstream, client, 42, []byte("original")); string(got) != "original" {
			t.Fatalf("subsequent TranslateTokenCount = %q, want original", got)
		}
	})

	t.Run("register replacement", func(t *testing.T) {
		registry := tr.NewRegistry()
		registry.Register(client, upstream, nil, tr.ResponseTransform{
			TokenCount: func(context.Context, int64) []byte {
				registry.Register(client, upstream, nil, tr.ResponseTransform{
					TokenCount: func(context.Context, int64) []byte {
						return []byte("replacement")
					},
				})
				return []byte("converted")
			},
		})
		done := make(chan []byte, 1)
		go func() {
			done <- registry.TranslateTokenCount(context.Background(), upstream, client, 42, []byte("original"))
		}()
		timer := time.NewTimer(2 * time.Second)
		defer timer.Stop()
		select {
		case got := <-done:
			if string(got) != "converted" {
				t.Fatalf("in-flight TranslateTokenCount = %q, want converted", got)
			}
		case <-timer.C:
			t.Fatal("TranslateTokenCount blocked when callback called Register")
		}
		if got := registry.TranslateTokenCount(context.Background(), upstream, client, 42, []byte("original")); string(got) != "replacement" {
			t.Fatalf("subsequent TranslateTokenCount = %q, want replacement", got)
		}
	})
}
