package sdk

import (
	"encoding/json"
	"testing"
)

func TestCloud(t *testing.T) {
	var calls int
	client := New(func(method, arg string, options map[string]any) (json.RawMessage, error) {
		calls++
		switch method {
		case "tasks.enqueue":
			raw, err := json.Marshal(options)
			if err != nil || arg != "notify" || string(raw) != `{"input":{"id":-1002345678901},"options":{"delay":5}}` {
				t.Fatal(arg, string(raw), err)
			}
			return json.RawMessage(`{"ok":true,"value":null}`), nil
		case "secret.get":
			return json.RawMessage(`{"ok":true,"value":"fixture"}`), nil
		}
		t.Fatal(method)
		return nil, nil
	})
	if _, err := client.Enqueue("notify", map[string]any{"id": int64(-1002345678901)}, TaskOptions{Delay: 5}); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Enqueue("notify", nil, TaskOptions{Delay: 5, At: 100}); err == nil {
		t.Fatal("conflicting deadlines")
	}
	if val, err := client.Secret("TOKEN"); val != "fixture" || err != nil || calls != 2 {
		t.Fatal("secret lookup")
	}
}
