package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"

	"tgcloud-go-bot/sdk"
	"tgcloud-go-bot/sdk/httptransport"
)

// probe combines direct API access, virtual assets/files, and a standard HTTP
// client. It returns a message action without sending that message itself.
func runJSON(input string, client *sdk.Client) (string, error) {
	var event struct {
		Type    string `json:"type"`
		Payload struct {
			Chat struct {
				ID   int64  `json:"id"`
				Type string `json:"type"`
			} `json:"chat"`
			Caption  string `json:"caption"`
			Document struct {
				FileID string `json:"file_id"`
				Size   int64  `json:"file_size"`
			} `json:"document"`
			Text string `json:"text"`
		} `json:"payload"`
	}
	if err := json.Unmarshal([]byte(input), &event); err != nil {
		return "", err
	}
	msg := event.Payload
	if event.Type == "message" && msg.Caption == "/copy" && msg.Chat.Type == "private" && msg.Chat.ID != 0 &&
		msg.Document.FileID != "" && msg.Document.Size > 0 && msg.Document.Size <= 128*1024 {
		data, err := client.Download(msg.Document.FileID)
		if err != nil {
			return "", err
		}
		if int64(len(data)) != msg.Document.Size {
			return "", fmt.Errorf("unexpected download length")
		}
		output, err := json.Marshal([]map[string]any{{"method": "sendDocument", "params": map[string]any{
			"chat_id": msg.Chat.ID, "document": sdk.FileBytes("copy.bin", data, "application/octet-stream"),
		}}})
		return string(output), err
	}
	if event.Type != "message" || msg.Text != "/probe" {
		return "[]", nil
	}
	if event.Payload.Chat.ID == 0 {
		return "", fmt.Errorf("probe requires payload.chat.id")
	}
	asset, err := client.FS.ReadFile("/assets/greeting.txt")
	if err != nil {
		return "", err
	}
	greeting := strings.TrimSpace(string(asset))
	if err := client.FS.WriteFile("/tmp/greeting.txt", []byte(greeting)); err != nil {
		return "", err
	}
	if err := client.FS.AppendFile("/tmp/greeting.txt", []byte("!")); err != nil {
		return "", err
	}
	text, err := client.FS.ReadFile("/tmp/greeting.txt")
	if err != nil {
		return "", err
	}
	binary := []byte{0, 127, 128, 255}
	if err := client.FS.WriteFile("/tmp/binary.dat", binary); err != nil {
		return "", err
	}
	roundTrip, err := client.FS.ReadFile("/tmp/binary.dat")
	if err != nil {
		return "", err
	}
	if !bytes.Equal(roundTrip, binary) {
		return "", fmt.Errorf("binary file round-trip mismatch")
	}
	info, err := client.FS.Stat("/tmp/binary.dat")
	if err != nil {
		return "", err
	}
	if info.Size() != int64(len(binary)) {
		return "", fmt.Errorf("binary file stat size mismatch")
	}
	if err := client.FS.Remove("/tmp/binary.dat"); err != nil {
		return "", err
	}
	me, err := client.API.GetMe()
	if err != nil {
		return "", err
	}
	httpClient := &http.Client{Transport: httptransport.New(client)}
	response, err := httpClient.Get("https://core.telegram.org/bots/serverless")
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		return "", err
	}
	if response.StatusCode != 200 || !bytes.Contains(body, []byte("Telegram Serverless")) {
		return "", fmt.Errorf("unexpected HTTP documentation response %d", response.StatusCode)
	}
	output, err := json.Marshal([]map[string]any{{"method": "sendMessage", "params": map[string]any{
		"chat_id": event.Payload.Chat.ID, "text": fmt.Sprintf("%s · @%s · HTTP %d", text, me.Username, response.StatusCode),
	}}})
	return string(output), err
}
