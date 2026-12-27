package main

import (
	"database/sql"
	"errors"
	"strconv"
	"strings"

	"tgcloud-go-bot/sdk"
	"tgcloud-go-bot/sdk/sqlite"
)

// serviceAction handles commands that need an SDK result before composing a
// reply. Each client belongs to the current invocation, including across waits.
func serviceAction(client *sdk.Client, destination *chat, name, args string) (action, bool) {
	switch name {
	case "sql":
		if args == "" {
			return sendText(destination.ID, "Usage: /sql hello"), true
		}
		db := sqlite.Open(client)
		defer db.Close()
		var phrase string
		var letters int64
		err := db.QueryRow("SELECT ? AS phrase, length(?) AS letters", args, args).Scan(&phrase, &letters)
		if err != nil {
			return sendText(destination.ID, "Service unavailable."), true
		}
		return sendText(destination.ID, "SQLite · "+strconv.FormatInt(letters, 10)+" · "+phrase), true
	case "db":
		if args == "" {
			return sendText(destination.ID, "Usage: /db hello"), true
		}
		var row struct {
			Phrase  string `json:"phrase"`
			Letters int64  `json:"letters"`
		}
		err := client.DB.Get("SELECT :phrase AS phrase, length(:phrase) AS letters",
			map[string]any{":phrase": args}, &row)
		if err != nil {
			return sendText(destination.ID, "Service unavailable."), true
		}
		return sendText(destination.ID, "SQLite · "+strconv.FormatInt(row.Letters, 10)+" · "+row.Phrase), true
	case "http":
		response, err := client.Fetch("https://core.telegram.org/bots/serverless", sdk.FetchOptions{})
		if err != nil {
			return sendText(destination.ID, "Service unavailable."), true
		}
		body, err := response.Text()
		if err != nil || !response.OK || !strings.Contains(body, "Telegram Serverless") {
			return sendText(destination.ID, "Service unavailable."), true
		}
		return sendText(destination.ID, "HTTP "+strconv.Itoa(response.Status)+" · Telegram Serverless"), true
	case "note":
		return noteAction(client, destination, args), true
	default:
		return action{}, false
	}
}

// noteAction requires the binding_notes table from examples/notes.schema.json.
// The chat check runs before every read or write.
func noteAction(client *sdk.Client, destination *chat, text string) action {
	if destination.Type != "private" {
		return sendText(destination.ID, "Use a private chat.")
	}
	db := sqlite.Open(client)
	defer db.Close()
	if text != "" {
		_, err := db.Exec(
			"INSERT INTO binding_notes (chat_id, note) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE SET note = excluded.note",
			destination.ID, text)
		if err != nil {
			return sendText(destination.ID, "Service unavailable.")
		}
	}
	var note string
	err := db.QueryRow("SELECT note FROM binding_notes WHERE chat_id = ?", destination.ID).Scan(&note)
	if errors.Is(err, sql.ErrNoRows) {
		return sendText(destination.ID, "No note yet.")
	}
	if err != nil {
		return sendText(destination.ID, "Service unavailable.")
	}
	return sendText(destination.ID, "Note · "+note)
}
