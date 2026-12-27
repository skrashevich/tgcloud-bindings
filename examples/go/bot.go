// This example handles one Telegram update per invocation. Telegram calls the
// generated JavaScript handler when an event arrives.
package main

import (
	"encoding/json"
	"fmt"

	"tgcloud-go-bot/sdk"
)

// invocation is the JSON envelope created by runtime/dispatch.js. Payload holds
// the message or callback_query object inside the Telegram Update. Update keeps
// the original ctx.update, including update_id, available to your own logic.
// BotUsername lets group commands addressed to another bot be ignored.
type invocation struct {
	Type        string          `json:"type"`
	Payload     json.RawMessage `json:"payload"`
	Update      json.RawMessage `json:"update"`
	BotUsername string          `json:"botUsername"`
	client      *sdk.Client
}

// action describes one sdk.api call. Method names follow the Bot API, and Params
// uses the API's original snake_case field names. The JavaScript adapter executes
// the actions in order after Go returns.
type action struct {
	Method string `json:"method"`
	Params any    `json:"params"`
}

// These types declare the Telegram fields this example uses. encoding/json skips
// the other fields in an incoming update. IDs use int64 because group IDs can be
// negative and exceed the range of int32.
type chat struct {
	ID   int64  `json:"id"`
	Type string `json:"type"`
}

type user struct {
	ID int64 `json:"id"`
}

type message struct {
	Chat *chat  `json:"chat"`
	From *user  `json:"from"`
	Text string `json:"text"`
}

type callbackQuery struct {
	ID      string   `json:"id"`
	Data    string   `json:"data"`
	From    *user    `json:"from"`
	Message *message `json:"message"`
}

// runJSON runs the handler without an SDK transport for native command tests.
func runJSON(input string) (string, error) {
	return runJSONWithClient(input, sdk.New(nil))
}

// runJSONWithClient keeps the invocation's SDK bridge alongside its parsed
// event. Native tests supply a fake transport, and GopherJS supplies NewJS.
func runJSONWithClient(input string, client *sdk.Client) (string, error) {
	if client == nil {
		client = sdk.New(nil)
	}
	var event invocation
	if err := json.Unmarshal([]byte(input), &event); err != nil {
		return "", fmt.Errorf("decode invocation: %w", err)
	}
	event.client = client
	calls, err := handle(event)
	if err != nil {
		return "", err
	}
	result, err := json.Marshal(calls)
	if err != nil {
		return "", fmt.Errorf("encode Bot API calls: %w", err)
	}
	return string(result), nil
}

func handle(event invocation) ([]action, error) {
	switch event.Type {
	case "message":
		var incoming message
		if err := json.Unmarshal(event.Payload, &incoming); err != nil {
			return nil, fmt.Errorf("decode message: %w", err)
		}
		return messageActions(incoming, event.BotUsername, event.client), nil
	case "callback_query":
		var query callbackQuery
		if err := json.Unmarshal(event.Payload, &query); err != nil {
			return nil, fmt.Errorf("decode callback query: %w", err)
		}
		return callbackActions(query), nil
	default:
		return []action{}, nil
	}
}
