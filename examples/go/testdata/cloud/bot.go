package main

import (
	"encoding/json"
	"errors"
	"tgcloud-go-bot/sdk"
)

func runJSONWithClient(input string, client *sdk.Client) (string, error) {
	var event sdk.Invocation
	if err := json.Unmarshal([]byte(input), &event); err != nil {
		return "", err
	}
	switch event.Type + "/" + event.Name {
	case "endpoint/remind":
		var init struct {
			User struct {
				ID int64 `json:"id"`
			} `json:"user"`
		}
		if err := json.Unmarshal(event.Context.InitData, &init); err != nil || init.User.ID <= 0 {
			return "", errors.New("missing verified user")
		}
		if _, err := client.Enqueue("notify", map[string]any{"user": init.User.ID}, sdk.TaskOptions{Delay: 60}); err != nil {
			return "", err
		}
		return `{"queued":true}`, nil
	case "task/notify":
		var params struct {
			User int64 `json:"user"`
		}
		if err := json.Unmarshal(event.Payload, &params); err != nil || params.User <= 0 {
			return "", errors.New("invalid recipient")
		}
		_, err := client.Call("api", "sendMessage", map[string]any{"chat_id": params.User, "text": "Reminder"})
		return "null", err
	}
	return "[]", nil
}
