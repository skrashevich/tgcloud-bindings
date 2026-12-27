package main

import (
	"encoding/json"
	"errors"
	"testing"

	"tgcloud-go-bot/sdk"
)

func TestDatabaseCommand(t *testing.T) {
	calls := 0
	client := sdk.New(func(method, query string, named map[string]any) (json.RawMessage, error) {
		calls++
		if method != "db.get" || query != "SELECT :phrase AS phrase, length(:phrase) AS letters" || named[":phrase"] != "Привет 👋" {
			t.Fatalf("unexpected request: %s %s %#v", method, query, named)
		}
		return json.RawMessage(`{"ok":true,"value":{"phrase":"Привет 👋","letters":8}}`), nil
	})
	assertActionsWithClient(t, client, messageInput(t, "/db Привет 👋", ""),
		`[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"SQLite · 8 · Привет 👋"}}]`)
	assertActionsWithClient(t, client, messageInput(t, "/db", ""),
		`[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"Usage: /db hello"}}]`)
	assertActionsWithClient(t, client, messageInput(t, "/db@OtherBot hello", "mybot"), `[]`)
	if calls != 1 {
		t.Fatalf("SDK calls = %d, want one", calls)
	}
}

func TestHTTPCommand(t *testing.T) {
	client := sdk.New(func(method, url string, options map[string]any) (json.RawMessage, error) {
		if method != "fetch" || url != "https://core.telegram.org/bots/serverless" || len(options) != 0 {
			t.Fatalf("unexpected request: %s %s %#v", method, url, options)
		}
		return json.RawMessage(`{"ok":true,"value":{"status":200,"ok":true,"body":"<h1>Telegram Serverless</h1>"}}`), nil
	})
	assertActionsWithClient(t, client, messageInput(t, "/http", ""),
		`[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"HTTP 200 · Telegram Serverless"}}]`)
}

func TestServiceFailures(t *testing.T) {
	for _, response := range []string{
		`{"ok":false,"error":"service failed"}`,
		`{"ok":true,"value":{"status":503,"ok":false,"body":"Telegram Serverless"}}`,
		`{"ok":true,"value":{"status":200,"ok":true,"body":"Unexpected content"}}`,
	} {
		client := sdk.New(func(string, string, map[string]any) (json.RawMessage, error) {
			return json.RawMessage(response), nil
		})
		assertActionsWithClient(t, client, messageInput(t, "/http", ""),
			`[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"Service unavailable."}}]`)
	}
	client := sdk.New(func(string, string, map[string]any) (json.RawMessage, error) {
		return nil, errors.New("offline")
	})
	for _, command := range []string{"/http", "/db hello"} {
		assertActionsWithClient(t, client, messageInput(t, command, ""),
			`[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"Service unavailable."}}]`)
		assertActionsWithClient(t, nil, messageInput(t, command, ""),
			`[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"Service unavailable."}}]`)
	}
}

func TestNoteWriteFailureStopsBeforeRead(t *testing.T) {
	calls := 0
	client := sdk.New(func(method, query string, named map[string]any) (json.RawMessage, error) {
		calls++
		if method != "sqlite.exec" {
			t.Fatalf("read after failed write: %s", method)
		}
		return json.RawMessage(`{"ok":false,"error":"table missing"}`), nil
	})
	assertActionsWithClient(t, client, `{"type":"message","payload":{"chat":{"id":42,"type":"private"},"text":"/note buy tea"}}`,
		`[{"method":"sendMessage","params":{"chat_id":42,"text":"Service unavailable."}}]`)
	if calls != 1 {
		t.Fatalf("SDK calls = %d, want one failed write", calls)
	}
}

func TestPersistentNote(t *testing.T) {
	var methods []string
	client := sdk.New(func(method, query string, options map[string]any) (json.RawMessage, error) {
		methods = append(methods, method)
		encoded, err := json.Marshal(options)
		if err != nil {
			t.Fatal(err)
		}
		switch method {
		case "sqlite.exec":
			if query != "INSERT INTO binding_notes (chat_id, note) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE SET note = excluded.note" || string(encoded) != `{"args":[{"name":"","value":42},{"name":"","value":"buy tea"}]}` {
				t.Fatalf("unexpected write: %s %s", query, encoded)
			}
			return json.RawMessage(`{"ok":true,"value":{"rowsAffected":1}}`), nil
		case "sqlite.query":
			if query != "SELECT note FROM binding_notes WHERE chat_id = ?" || string(encoded) != `{"args":[{"name":"","value":42}]}` {
				t.Fatalf("unexpected read: %s", query)
			}
			return json.RawMessage(`{"ok":true,"value":{"columns":["note"],"rows":[["buy tea"]]}}`), nil
		default:
			t.Fatalf("unexpected method: %s", method)
			return nil, nil
		}
	})
	assertActionsWithClient(t, client, `{"type":"message","payload":{"chat":{"id":42,"type":"private"},"text":"/note buy tea"}}`,
		`[{"method":"sendMessage","params":{"chat_id":42,"text":"Note · buy tea"}}]`)
	if len(methods) != 2 || methods[0] != "sqlite.exec" || methods[1] != "sqlite.query" {
		t.Fatalf("request sequence = %v", methods)
	}
}

func TestNoteWithoutRowAndGroupPrivacy(t *testing.T) {
	calls := 0
	client := sdk.New(func(method, query string, named map[string]any) (json.RawMessage, error) {
		calls++
		if method != "sqlite.query" {
			t.Fatalf("unexpected write: %s", method)
		}
		return json.RawMessage(`{"ok":true,"value":{"columns":["note"],"rows":[]}}`), nil
	})
	assertActionsWithClient(t, client, `{"type":"message","payload":{"chat":{"id":42,"type":"private"},"text":"/note"}}`,
		`[{"method":"sendMessage","params":{"chat_id":42,"text":"No note yet."}}]`)
	for _, kind := range []string{"group", "supergroup", "channel", ""} {
		input := `{"type":"message","payload":{"chat":{"id":42,"type":"` + kind + `"},"text":"/note secret"}}`
		assertActionsWithClient(t, client, input,
			`[{"method":"sendMessage","params":{"chat_id":42,"text":"Use a private chat."}}]`)
	}
	if calls != 1 {
		t.Fatalf("group requests reached the SDK: %d calls", calls)
	}
}

func assertActionsWithClient(t *testing.T, client *sdk.Client, input, want string) {
	t.Helper()
	got, err := runJSONWithClient(input, client)
	if err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("runJSONWithClient() = %s, want %s", got, want)
	}
}

func TestSQLCommandUsesDatabaseSQL(t *testing.T) {
	calls := 0
	client := sdk.New(func(method, query string, options map[string]any) (json.RawMessage, error) {
		calls++
		encoded, _ := json.Marshal(options)
		if method != "sqlite.query" || query != "SELECT ? AS phrase, length(?) AS letters" || string(encoded) != `{"args":[{"name":"","value":"Привет 👋"},{"name":"","value":"Привет 👋"}]}` {
			t.Fatalf("unexpected SQL request: %s %s %s", method, query, encoded)
		}
		return json.RawMessage(`{"ok":true,"value":{"columns":["phrase","letters"],"rows":[["Привет 👋",8]]}}`), nil
	})
	assertActionsWithClient(t, client, messageInput(t, "/sql Привет 👋", ""),
		`[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"SQLite · 8 · Привет 👋"}}]`)
	assertActionsWithClient(t, client, messageInput(t, "/sql", ""),
		`[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"Usage: /sql hello"}}]`)
	if calls != 1 {
		t.Fatalf("SQL calls = %d, want one", calls)
	}
}
