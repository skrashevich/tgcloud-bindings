package sdk

import (
	"encoding/json"
	"errors"
)

// Invocation describes the JSON passed to run for tasks and Mini App endpoints.
// The platform supplies Context independently of the caller's payload.
type Invocation struct {
	Type    string          `json:"type"`
	Name    string          `json:"name"`
	Payload json.RawMessage `json:"payload"`
	Context struct {
		Task     json.RawMessage `json:"task"`
		InitData json.RawMessage `json:"initData"`
	} `json:"context"`
}

type TaskOptions struct {
	Delay int64 `json:"delay,omitempty"`
	At    int64 `json:"at,omitempty"`
}

// Enqueue schedules a single task. Delay is seconds, At is a Unix timestamp.
func (client *Client) Enqueue(name string, input map[string]any, when TaskOptions) (json.RawMessage, error) {
	if name == "" || when.Delay < 0 || when.Delay > 86400 || when.At < 0 || when.At != 0 && when.Delay != 0 {
		return nil, errors.New("invalid task name or time")
	}
	if input == nil {
		input = map[string]any{}
	}
	return client.Call("tasks.enqueue", name, map[string]any{"input": input, "options": when})
}

func (client *Client) Secret(name string) (string, error) {
	raw, err := client.Call("secret.get", name, nil)
	if err != nil {
		return "", err
	}
	var value string
	if json.Unmarshal(raw, &value) != nil || value == "" {
		return "", errors.New("secret unavailable")
	}
	return value, nil
}

// EndpointError returns a public error as the JSON result of an endpoint.
func EndpointError(description string, parameters map[string]any) map[string]any {
	if parameters == nil {
		parameters = map[string]any{}
	}
	return map[string]any{"$endpointError": map[string]any{"description": description, "parameters": parameters}}
}
