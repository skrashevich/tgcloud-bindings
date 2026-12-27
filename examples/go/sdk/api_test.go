package sdk

import (
	"encoding/json"
	"errors"
	"testing"
)

func TestDirectAPIAndInputFiles(t *testing.T) {
	client := New(func(method, arg string, options map[string]any) (json.RawMessage, error) {
		if method != "api" || arg != "sendDocument" {
			t.Fatalf("unexpected API request: %s %s", method, arg)
		}
		encoded, err := json.Marshal(options)
		if err != nil {
			t.Fatal(err)
		}
		want := `{"chat_id":42,"document":{"$tgFile":{"data":"AH//","name":"sample.bin","type":"application/octet-stream"}}}`
		if string(encoded) != want {
			t.Fatalf("params = %s, want %s", encoded, want)
		}
		return json.RawMessage(`{"ok":true,"value":{"message_id":73}}`), nil
	})
	var message struct {
		ID int64 `json:"message_id"`
	}
	if err := client.API.Call("sendDocument", map[string]any{"chat_id": 42, "document": FileBytes("sample.bin", []byte{0, 127, 255}, "application/octet-stream")}, &message); err != nil || message.ID != 73 {
		t.Fatalf("API result = %#v, %v", message, err)
	}
	encoded, err := json.Marshal(FilePath("note.txt", "/tmp/note.txt", "text/plain"))
	if err != nil || string(encoded) != `{"$tgFile":{"name":"note.txt","path":"/tmp/note.txt","type":"text/plain"}}` {
		t.Fatalf("path marker = %s, %v", encoded, err)
	}
}

func TestStructuredBotAPIError(t *testing.T) {
	client := New(func(string, string, map[string]any) (json.RawMessage, error) {
		return json.RawMessage(`{"ok":false,"error":"Too Many Requests","details":{"method":"sendMessage","code":429,"description":"Try later","parameters":{"retry_after":3,"migrate_to_chat_id":-10042}}}`), nil
	})
	err := client.API.Call("sendMessage", map[string]any{"chat_id": 42, "text": "hello"}, nil)
	var botError *BotAPIError
	if !errors.As(err, &botError) || botError.Code != 429 || botError.Method != "sendMessage" || botError.Description != "Try later" || botError.Parameters["retry_after"] != float64(3) {
		t.Fatalf("structured error = %#v, %v", botError, err)
	}
}

func TestGetMeAndDownload(t *testing.T) {
	client := New(func(method, arg string, options map[string]any) (json.RawMessage, error) {
		if method == "file.download" {
			if arg != "file-42" {
				t.Fatalf("file id = %s", arg)
			}
			return json.RawMessage(`{"ok":true,"value":"AH//"}`), nil
		}
		if method != "api" || arg != "getMe" {
			t.Fatalf("unexpected request %s %s", method, arg)
		}
		return json.RawMessage(`{"ok":true,"value":{"id":42,"is_bot":true,"username":"testbot"}}`), nil
	})
	me, err := client.API.GetMe()
	if err != nil || me.Username != "testbot" || !me.IsBot {
		t.Fatalf("getMe = %#v, %v", me, err)
	}
	data, err := client.Download("file-42")
	if err != nil || string(data) != string([]byte{0, 127, 255}) {
		t.Fatalf("download = %v, %v", data, err)
	}
}
