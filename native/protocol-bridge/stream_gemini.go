package main

import (
	"bytes"
	"encoding/json"
	"sort"

	tr "github.com/router-for-me/CLIProxyAPI/v8/sdk/translator"
)

func geminiFrame(chunk []byte) (map[string]json.RawMessage, []map[string]json.RawMessage, bool, error) {
	var data []byte
	for _, line := range bytes.Split(bytes.ReplaceAll(chunk, []byte("\r\n"), []byte("\n")), []byte("\n")) {
		if bytes.HasPrefix(line, []byte("data:")) {
			if len(data) > 0 {
				data = append(data, '\n')
			}
			data = append(data, bytes.TrimPrefix(line[5:], []byte(" "))...)
		}
	}
	var event map[string]json.RawMessage
	if json.Unmarshal(data, &event) != nil || event == nil {
		return nil, nil, false, nil
	}
	var candidates []map[string]json.RawMessage
	if raw := event["candidates"]; raw != nil && json.Unmarshal(raw, &candidates) != nil {
		return nil, nil, false, errStreamLifecycle
	}
	return event, candidates, true, nil
}

func encodeGeminiFrame(event map[string]json.RawMessage, candidates []map[string]json.RawMessage) ([]byte, error) {
	if candidates != nil {
		event["candidates"], _ = json.Marshal(candidates)
	}
	encoded, err := json.Marshal(event)
	if err != nil {
		return nil, errStreamLifecycle
	}
	return append(append([]byte("data: "), encoded...), '\n', '\n'), nil
}

func geminiCandidateIndex(candidate map[string]json.RawMessage) (int, error) {
	index := 0
	if raw := candidate["index"]; raw != nil && json.Unmarshal(raw, &index) != nil {
		return 0, errStreamLifecycle
	}
	return index, nil
}

func (s *session) holdGeminiFinish(chunks [][]byte) ([][]byte, error) {
	if s.from != tr.FormatGemini {
		return chunks, nil
	}
	last := -1
	for index, chunk := range chunks {
		event, candidates, ok, err := geminiFrame(chunk)
		if err != nil {
			return nil, err
		}
		if !ok {
			continue
		}
		for _, candidate := range candidates {
			raw := candidate["finishReason"]
			if raw == nil {
				continue
			}
			delete(candidate, "finishReason")
			var reason string
			position, err := geminiCandidateIndex(candidate)
			if err != nil || json.Unmarshal(raw, &reason) != nil {
				return nil, errStreamLifecycle
			}
			if reason == "" {
				continue
			}
			if s.completion.geminiFinish == nil {
				s.completion.geminiFinish = make(map[int]string)
			}
			s.completion.geminiFinish[position] = reason
		}
		for _, key := range []string{"usageMetadata", "modelVersion", "responseId"} {
			if value := event[key]; value != nil {
				if s.completion.geminiTail == nil {
					s.completion.geminiTail = make(map[string]json.RawMessage)
				}
				s.completion.geminiTail[key] = value
			}
		}
		if chunks[index], err = encodeGeminiFrame(event, candidates); err != nil {
			return nil, err
		}
		last = index
	}
	ended := s.completion.sourceTerminal || (s.to == tr.FormatClaude && s.completion.sourceIntegrity.reason != "")
	if !ended || len(s.completion.geminiFinish) == 0 {
		return chunks, nil
	}
	event, candidates := make(map[string]json.RawMessage), []map[string]json.RawMessage{}
	if last >= 0 {
		event, candidates, _, _ = geminiFrame(chunks[last])
	} else {
		for key, value := range s.completion.geminiTail {
			event[key] = value
		}
		last = len(chunks)
		chunks = append(chunks, nil)
	}
	positions := make([]int, 0, len(s.completion.geminiFinish))
	for position := range s.completion.geminiFinish {
		positions = append(positions, position)
	}
	sort.Ints(positions)
	for _, position := range positions {
		reason, _ := json.Marshal(s.completion.geminiFinish[position])
		found := false
		for _, candidate := range candidates {
			if index, _ := geminiCandidateIndex(candidate); index == position {
				candidate["finishReason"], found = reason, true
			}
		}
		if !found {
			index, _ := json.Marshal(position)
			candidates = append(candidates, map[string]json.RawMessage{
				"index":        index,
				"content":      json.RawMessage(`{"role":"model","parts":[]}`),
				"finishReason": reason,
			})
		}
	}
	s.completion.geminiFinish = nil
	var err error
	chunks[last], err = encodeGeminiFrame(event, candidates)
	return chunks, err
}

func (s *streamProtocolState) observeGemini(event streamProtocolEvent) (bool, error) {
	if event.PromptFeedback.BlockReason != "" {
		s.safety = true
	}
	if s.candidates == nil {
		s.candidates = make(map[int]streamCandidate)
	}
	seen := make(map[int]bool)
	for _, raw := range event.Candidates {
		var candidate struct {
			Index        int    `json:"index"`
			FinishReason string `json:"finishReason"`
			Content      struct {
				Parts []struct {
					FunctionCall *struct {
						Name string          `json:"name"`
						Args json.RawMessage `json:"args"`
					} `json:"functionCall"`
				} `json:"parts"`
			} `json:"content"`
		}
		if json.Unmarshal(raw, &candidate) != nil || candidate.Index < 0 || candidate.Index >= 128 || seen[candidate.Index] || len(candidate.FinishReason) > 128 {
			return false, errStreamLifecycle
		}
		seen[candidate.Index] = true
		previous, exists := s.candidates[candidate.Index]
		if previous.reason != "" {
			if len(candidate.Content.Parts) > 0 || (candidate.FinishReason != "" && candidate.FinishReason != previous.reason) {
				return false, errStreamLifecycle
			}
			continue
		}
		valid := !exists || previous.validTools
		for _, part := range candidate.Content.Parts {
			if call := part.FunctionCall; call != nil {
				valid = valid && call.Name != "" && (len(call.Args) == 0 || streamObject(call.Args))
			}
		}
		if candidate.FinishReason == "STOP" && !valid {
			return false, errStreamLifecycle
		}
		s.candidates[candidate.Index] = streamCandidate{reason: candidate.FinishReason, validTools: valid}
	}
	terminal := s.safety || len(s.candidates) > 0
	for _, candidate := range s.candidates {
		terminal = terminal && candidate.reason != ""
	}
	s.terminal = terminal
	return terminal, nil
}
