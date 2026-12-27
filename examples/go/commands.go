package main

import (
	"strconv"
	"strings"

	"tgcloud-go-bot/sdk"
)

const helpText = "Привет! Я бот в Telegram Serverless.\n\n" +
	"/echo текст — повторить текст\n" +
	"/sum 10 -3 2 — сложить от 2 до 20 целых чисел\n" +
	"/id — показать ID чата и пользователя\n" +
	"/dice — бросить кубик\n" +
	"/db текст — проверить SQLite\n" +
	"/sql текст — проверить драйвер SQLite\n" +
	"/note [текст] — сохранить или прочитать заметку в личном чате\n" +
	"/http — проверить HTTP\n" +
	"/help — открыть эту справку\n\n" +
	"Можно просто отправить текст."

const sumUsage = "Использование: /sum 10 -3 2\n" +
	"Укажите от 2 до 20 целых чисел от -1000000000 до 1000000000."

// The Go and PHP examples use the same ASCII command separators. /echo removes
// leading argument whitespace and preserves line breaks and trailing spaces.
const commandWhitespace = " \t\r\n\v\f"

func messageActions(incoming message, botUsername string, client *sdk.Client) []action {
	if incoming.Chat == nil || incoming.Chat.ID == 0 || incoming.Text == "" {
		return []action{}
	}
	if !strings.HasPrefix(incoming.Text, "/") {
		return []action{sendText(incoming.Chat.ID, incoming.Text)}
	}

	command, args := incoming.Text[1:], ""
	if end := strings.IndexAny(command, commandWhitespace); end >= 0 {
		args = strings.TrimLeft(command[end:], commandWhitespace)
		command = command[:end]
	}
	name, mention, addressed := strings.Cut(command, "@")
	if addressed && botUsername != "" && !strings.EqualFold(mention, botUsername) {
		return []action{}
	}
	name = strings.ToLower(name)
	if result, handled := serviceAction(client, incoming.Chat, name, args); handled {
		return []action{result}
	}
	return []action{commandAction(incoming.Chat.ID, incoming.From, name, args)}
}

func callbackActions(query callbackQuery) []action {
	if query.ID == "" {
		return []action{}
	}
	ack := action{
		Method: "answerCallbackQuery",
		Params: map[string]any{"callback_query_id": query.ID},
	}
	switch query.Data {
	case "help", "id", "dice":
		// Acknowledge first so Telegram clears the button's loading indicator.
		// An inline message may have no chat, so acknowledgement alone is enough.
		calls := []action{ack}
		if query.Message != nil && query.Message.Chat != nil && query.Message.Chat.ID != 0 {
			// query.From is the user who clicked. query.Message.From is usually the bot.
			calls = append(calls, commandAction(query.Message.Chat.ID, query.From, query.Data, ""))
		}
		return calls
	default:
		ack.Params = map[string]any{
			"callback_query_id": query.ID,
			"text":              "Кнопка устарела. Откройте /help.",
		}
		return []action{ack}
	}
}

// Commands and buttons share this logic. Add a case here for a new command and,
// if it needs a button, add one in helpAction.
func commandAction(chatID int64, from *user, name, args string) action {
	switch name {
	case "start", "help":
		return helpAction(chatID)
	case "echo":
		if args == "" {
			return sendText(chatID, "Использование: /echo текст")
		}
		return sendText(chatID, args)
	case "sum":
		return sendText(chatID, sumReply(args))
	case "id":
		userID := "недоступен"
		if from != nil && from.ID != 0 {
			userID = strconv.FormatInt(from.ID, 10)
		}
		return sendText(chatID, "ID чата: "+strconv.FormatInt(chatID, 10)+"\nID пользователя: "+userID)
	case "dice":
		// Telegram chooses the dice value when it executes sendDice.
		return action{Method: "sendDice", Params: map[string]any{"chat_id": chatID, "emoji": "🎲"}}
	default:
		return sendText(chatID, "Неизвестная команда. Используйте /help.")
	}
}

func helpAction(chatID int64) action {
	return action{
		Method: "sendMessage",
		Params: map[string]any{
			"chat_id": chatID,
			"text":    helpText,
			"reply_markup": map[string]any{
				"inline_keyboard": [][]map[string]string{{
					{"text": "Помощь", "callback_data": "help"},
					{"text": "Мой ID", "callback_data": "id"},
					{"text": "Кубик 🎲", "callback_data": "dice"},
				}},
			},
		},
	}
}

func sendText(chatID int64, text string) action {
	return action{Method: "sendMessage", Params: map[string]any{"chat_id": chatID, "text": text}}
}

func sumReply(args string) string {
	parts := strings.FieldsFunc(args, func(r rune) bool {
		return strings.ContainsRune(commandWhitespace, r)
	})
	if len(parts) < 2 || len(parts) > 20 {
		return sumUsage
	}

	// The accumulator needs int64 because 20 * 10^9 exceeds a 32-bit int.
	var total int64
	for _, part := range parts {
		number, err := strconv.ParseInt(part, 10, 64)
		if err != nil || number < -1_000_000_000 || number > 1_000_000_000 {
			return sumUsage
		}
		total += number
	}
	return "Сумма: " + strconv.FormatInt(total, 10)
}
