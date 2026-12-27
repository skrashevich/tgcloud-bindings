package main

import (
	"encoding/base64"
	"encoding/json"
	"path"
	"strings"
	"testing"

	"tgcloud-go-bot/sdk"
)

func TestPortableProbe(t *testing.T) {
	files := map[string][]byte{"/assets/greeting.txt": []byte("hello\n")}
	var calls []string
	client := sdk.New(func(method, arg string, options map[string]any) (json.RawMessage, error) {
		calls = append(calls, method)
		var value any
		switch method {
		case "fs.read":
			value = base64.StdEncoding.EncodeToString(files[arg])
		case "fs.write":
			data, err := base64.StdEncoding.DecodeString(options["data"].(string))
			if err != nil {
				t.Fatal(err)
			}
			if options["append"] == true {
				files[arg] = append(files[arg], data...)
			} else {
				files[arg] = data
			}
			value = len(data)
		case "fs.stat":
			value = map[string]any{"name": path.Base(arg), "size": len(files[arg]), "isDir": false, "readOnly": false}
		case "fs.remove":
			delete(files, arg)
			value = true
		case "api":
			if arg != "getMe" {
				t.Fatalf("unexpected API side effect %s", arg)
			}
			value = map[string]any{"id": 42, "is_bot": true, "username": "portable_testbot"}
		case "fetch":
			if arg != "https://core.telegram.org/bots/serverless" || options["redirect"] != "manual" || options["responseType"] != "base64" {
				t.Fatalf("HTTP request=%s %#v", arg, options)
			}
			value = map[string]any{"status": 200, "ok": true, "headers": map[string]string{}, "body": base64.StdEncoding.EncodeToString([]byte("Telegram Serverless"))}
		default:
			t.Fatalf("unexpected method %s", method)
		}
		encoded, err := json.Marshal(map[string]any{"ok": true, "value": value})
		return encoded, err
	})
	got, err := runJSON(`{"type":"message","payload":{"chat":{"id":42},"text":"/probe"}}`, client)
	if err != nil {
		t.Fatal(err)
	}
	want := `[{"method":"sendMessage","params":{"chat_id":42,"text":"hello! · @portable_testbot · HTTP 200"}}]`
	if got != want {
		t.Fatalf("probe=%s,want %s", got, want)
	}
	if _, exists := files["/tmp/binary.dat"]; exists {
		t.Fatal("binary temporary file was not deleted")
	}
	if strings.Join(calls, ",") != "fs.read,fs.write,fs.write,fs.read,fs.write,fs.read,fs.stat,fs.remove,api,fetch" {
		t.Fatalf("calls=%v", calls)
	}
	ignored, err := runJSON(`{"type":"message","payload":{"chat":{"id":42},"text":"hello"}}`, client)
	if err != nil || ignored != "[]" || len(calls) != 10 {
		t.Fatalf("ignored=%s,error=%v,calls=%v", ignored, err, calls)
	}
}

func TestProbeFailureIsExplicit(t *testing.T) {
	client := sdk.New(func(string, string, map[string]any) (json.RawMessage, error) {
		return json.RawMessage(`{"ok":false,"error":"asset missing"}`), nil
	})
	if _, err := runJSON(`{"type":"message","payload":{"chat":{"id":42},"text":"/probe"}}`, client); err == nil {
		t.Fatal("failed asset read must fail the probe")
	}
}
