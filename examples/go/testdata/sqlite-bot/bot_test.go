package main

import (
	"encoding/json"
	"testing"

	"tgcloud-go-bot/sdk"
	"tgcloud-go-bot/sdk/sqlite"
)

func TestSaveNoteUsingDatabaseSQL(t *testing.T) {
	calls := 0
	client := sdk.New(func(method, query string, options map[string]any) (json.RawMessage, error) {
		calls++
		if method == "sqlite.exec" {
			return json.RawMessage(`{"ok":true,"value":{"rowsAffected":1}}`), nil
		}
		return json.RawMessage(`{"ok":true,"value":{"columns":["note"],"rows":[["buy tea"]]}}`), nil
	})
	db := sqlite.Open(client)
	defer db.Close()
	got, err := saveNote(db, 42, "buy tea")
	if err != nil {
		t.Fatal(err)
	}
	want := `[{"method":"sendMessage","params":{"chat_id":42,"text":"Note · buy tea"}}]`
	if got != want || calls != 2 {
		t.Fatalf("saveNote = %s, %v with %d calls", got, err, calls)
	}
}
