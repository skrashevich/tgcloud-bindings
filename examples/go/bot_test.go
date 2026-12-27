package main

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func TestMessageCommands(t *testing.T) {
	cases := []struct {
		name string
		text string
		want string
	}{
		{"plain unicode", "Привет 👋", `[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"Привет 👋"}}]`},
		{"plain spacing", "  Привет 👋\n ", `[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"  Привет 👋\n "}}]`},
		{"echo", "/echo Привет 👋", `[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"Привет 👋"}}]`},
		{"echo spacing", "/echo \t Привет\nвторая строка  ", `[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"Привет\nвторая строка  "}}]`},
		{"echo usage", "/echo\t ", `[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"Использование: /echo текст"}}]`},
		{"sum signed", "/sum 10 -3 +2", `[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"Сумма: 9"}}]`},
		{"sum whitespace", "/SUM\t10\n-3\r+2", `[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"Сумма: 9"}}]`},
		{"sum boundaries", "/sum -1000000000 +1000000000", `[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"Сумма: 0"}}]`},
		{"id", "/id", `[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"ID чата: -1002345678901\nID пользователя: 9876543210123"}}]`},
		{"dice", "/dice", `[{"method":"sendDice","params":{"chat_id":-1002345678901,"emoji":"🎲"}}]`},
		{"unknown command", "/unknown", `[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"Неизвестная команда. Используйте /help."}}]`},
		{"missing text", "", `[]`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			assertActions(t, messageInput(t, tc.text, ""), tc.want)
		})
	}
}

func TestCommandMentions(t *testing.T) {
	cases := []struct {
		text     string
		username string
		want     string
	}{
		{"/echo@MyBot hello", "mybot", `[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"hello"}}]`},
		{"/ECHO@mYbOt hello", "MyBot", `[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"hello"}}]`},
		{"/echo@otherbot hello", "mybot", `[]`},
		{"/unknown@otherbot", "mybot", `[]`},
		{"/echo@MyBot hello", "", `[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"hello"}}]`},
	}
	for _, tc := range cases {
		t.Run(tc.text+" username="+tc.username, func(t *testing.T) {
			assertActions(t, messageInput(t, tc.text, tc.username), tc.want)
		})
	}
}

func TestHelpIncludesUsableButtons(t *testing.T) {
	for _, command := range []string{"/start", "/start deep-link-payload", "/help", "/HELP@MyBot"} {
		t.Run(command, func(t *testing.T) {
			assertActions(t, messageInput(t, command, "mybot"), `[{
				"method": "sendMessage",
				"params": {
					"chat_id": -1002345678901,
					"text": "Привет! Я бот в Telegram Serverless.\n\n/echo текст — повторить текст\n/sum 10 -3 2 — сложить от 2 до 20 целых чисел\n/id — показать ID чата и пользователя\n/dice — бросить кубик\n/db текст — проверить SQLite\n/sql текст — проверить драйвер SQLite\n/note [текст] — сохранить или прочитать заметку в личном чате\n/http — проверить HTTP\n/help — открыть эту справку\n\nМожно просто отправить текст.",
					"reply_markup": {"inline_keyboard": [[
						{"text": "Помощь", "callback_data": "help"},
						{"text": "Мой ID", "callback_data": "id"},
						{"text": "Кубик 🎲", "callback_data": "dice"}
					]]}
				}
			}]`)
		})
	}
}

func TestSumRejectsInvalidArguments(t *testing.T) {
	cases := []string{
		"", "1", "1.5 2", "1e2 2", "0x10 2", "1_000 2", "１ 2", "+ 2", "--1 2",
		"1000000001 0", "-1000000001 0", "9223372036854775808 0", "1\u00a02",
		strings.Repeat("1 ", 21),
	}
	for _, args := range cases {
		t.Run(args, func(t *testing.T) {
			assertActions(t, messageInput(t, "/sum "+args, ""), `[{
				"method":"sendMessage",
				"params":{"chat_id":-1002345678901,"text":"Использование: /sum 10 -3 2\nУкажите от 2 до 20 целых чисел от -1000000000 до 1000000000."}
			}]`)
		})
	}
}

func TestSumUses64BitAccumulator(t *testing.T) {
	assertActions(t, messageInput(t, "/sum "+strings.Repeat("1000000000 ", 20), ""),
		`[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"Сумма: 20000000000"}}]`)
	assertActions(t, messageInput(t, "/sum "+strings.Repeat("-1000000000 ", 20), ""),
		`[{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"Сумма: -20000000000"}}]`)
}

func TestIDWithoutSender(t *testing.T) {
	assertActions(t, `{"type":"message","payload":{"chat":{"id":42},"text":"/id"},"update":{"update_id":7}}`,
		`[{"method":"sendMessage","params":{"chat_id":42,"text":"ID чата: 42\nID пользователя: недоступен"}}]`)
}

func TestCallbackActions(t *testing.T) {
	cases := []struct {
		name  string
		input string
		want  string
	}{
		{"id uses clicking user", `{"type":"callback_query","payload":{"id":"cb-42","data":"id","from":{"id":222},"message":{"chat":{"id":-1002345678901},"from":{"id":999}}}}`,
			`[{"method":"answerCallbackQuery","params":{"callback_query_id":"cb-42"}},{"method":"sendMessage","params":{"chat_id":-1002345678901,"text":"ID чата: -1002345678901\nID пользователя: 222"}}]`},
		{"dice", `{"type":"callback_query","payload":{"id":"cb-42","data":"dice","message":{"chat":{"id":42}}}}`,
			`[{"method":"answerCallbackQuery","params":{"callback_query_id":"cb-42"}},{"method":"sendDice","params":{"chat_id":42,"emoji":"🎲"}}]`},
		{"inline-only callback", `{"type":"callback_query","payload":{"id":"cb-42","data":"id","inline_message_id":"abc"}}`,
			`[{"method":"answerCallbackQuery","params":{"callback_query_id":"cb-42"}}]`},
		{"unknown data", `{"type":"callback_query","payload":{"id":"cb-42","data":"old","message":{"chat":{"id":42}}}}`,
			`[{"method":"answerCallbackQuery","params":{"callback_query_id":"cb-42","text":"Кнопка устарела. Откройте /help."}}]`},
		{"missing id", `{"type":"callback_query","payload":{"data":"dice","message":{"chat":{"id":42}}}}`, `[]`},
		{"other update", `{"type":"poll","payload":{},"update":{"update_id":8}}`, `[]`},
		{"message without chat", `{"type":"message","payload":{"text":"/help"}}`, `[]`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) { assertActions(t, tc.input, tc.want) })
	}
}

func TestMalformedJSONReturnsErrors(t *testing.T) {
	for _, input := range []string{
		`{`, `{"type":"message","payload":{"chat":{"id":"not an integer"},"text":"/id"}}`,
		`{"type":"callback_query","payload":[]}`,
	} {
		if _, err := runJSON(input); err == nil {
			t.Errorf("runJSON(%q) must return an error", input)
		}
	}
}

func messageInput(t *testing.T, text, botUsername string) string {
	t.Helper()
	input, err := json.Marshal(map[string]any{
		"type": "message", "botUsername": botUsername,
		"payload": map[string]any{
			"chat": map[string]int64{"id": -1002345678901},
			"from": map[string]int64{"id": 9876543210123}, "text": text,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return string(input)
}

func assertActions(t *testing.T, input, want string) {
	t.Helper()
	got, err := runJSON(input)
	if err != nil {
		t.Fatal(err)
	}
	var gotValue, wantValue any
	if err := json.Unmarshal([]byte(got), &gotValue); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(want), &wantValue); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(gotValue, wantValue) {
		t.Fatalf("runJSON() = %s, want %s", got, want)
	}
}
