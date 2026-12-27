// This example uses database/sql with positional placeholders.
// Importing the Telegram driver supplies the sqlite and sqlite3 driver names.
package main

import (
	"database/sql"
	"encoding/json"
	"errors"

	_ "tgcloud-go-bot/sdk/sqlite"
)

type event struct {
	Payload struct {
		Chat struct {
			ID   int64  `json:"id"`
			Type string `json:"type"`
		} `json:"chat"`
		Text string `json:"text"`
	} `json:"payload"`
}

func runJSON(input string) (string, error) {
	var incoming event
	if err := json.Unmarshal([]byte(input), &incoming); err != nil {
		return "", err
	}
	if incoming.Payload.Chat.Type != "private" {
		return "", errors.New("this SQLite example requires a private chat")
	}
	db, err := sql.Open("sqlite3", "bot.sqlite")
	if err != nil {
		return "", err
	}
	defer db.Close()
	return saveNote(db, incoming.Payload.Chat.ID, incoming.Payload.Text)
}

func saveNote(db *sql.DB, chatID int64, text string) (string, error) {
	_, err := db.Exec(
		"INSERT INTO binding_notes (chat_id, note) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE SET note = excluded.note",
		chatID, text,
	)
	if err != nil {
		return "", err
	}
	var note string
	if err := db.QueryRow("SELECT note FROM binding_notes WHERE chat_id = ?", chatID).Scan(&note); err != nil {
		return "", err
	}
	output, err := json.Marshal([]map[string]any{{
		"method": "sendMessage",
		"params": map[string]any{"chat_id": chatID, "text": "Note · " + note},
	}})
	return string(output), err
}
