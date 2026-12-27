package sdk

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
)

// BotAPIError preserves Telegram's structured failure response. Parameters may
// include retry_after or migrate_to_chat_id. Inspect it with errors.As.
type BotAPIError struct {
	Method      string         `json:"method"`
	Code        int            `json:"code"`
	Description string         `json:"description"`
	Parameters  map[string]any `json:"parameters"`
}

func (err *BotAPIError) Error() string {
	return fmt.Sprintf("%s: Telegram error %d: %s", err.Method, err.Code, err.Description)
}

// BotAPI calls any current Bot API method through Telegram's built-in SDK.
type BotAPI struct{ client *Client }

// Call decodes Telegram's unwrapped result into destination. Pass nil when the
// result is unnecessary. FileBytes and FilePath can appear inside params.
func (api *BotAPI) Call(method string, params map[string]any, destination any) error {
	value, err := api.client.Call("api", method, params)
	if err != nil {
		return err
	}
	if destination == nil {
		return nil
	}
	if err := json.Unmarshal(value, destination); err != nil {
		return fmt.Errorf("api.%s: decode result: %w", method, err)
	}
	return nil
}

type User struct {
	ID        int64  `json:"id"`
	IsBot     bool   `json:"is_bot"`
	FirstName string `json:"first_name"`
	LastName  string `json:"last_name"`
	Username  string `json:"username"`
}

func (api *BotAPI) GetMe() (*User, error) {
	var user User
	if err := api.Call("getMe", nil, &user); err != nil {
		return nil, err
	}
	return &user, nil
}

// InputFile is encoded as a host marker, including when nested in media arrays.
// Construct it with FileBytes or FilePath.
type InputFile struct {
	name, mediaType string
	data            []byte
	path            string
}

func FileBytes(name string, data []byte, mediaType string) InputFile {
	return InputFile{name: name, mediaType: mediaType, data: data}
}

func FilePath(name, path, mediaType string) InputFile {
	return InputFile{name: name, mediaType: mediaType, path: path}
}

func (file InputFile) MarshalJSON() ([]byte, error) {
	value := map[string]any{"name": file.name, "type": file.mediaType}
	if file.path != "" {
		value["path"] = file.path
	} else {
		value["data"] = base64.StdEncoding.EncodeToString(file.data)
	}
	return json.Marshal(map[string]any{"$tgFile": value})
}

// Download returns the file bytes for a Telegram file_id without exposing a bot
// token or a download URL.
func (client *Client) Download(fileID string) ([]byte, error) {
	value, err := client.Call("file.download", fileID, nil)
	if err != nil {
		return nil, err
	}
	var encoded string
	if err := json.Unmarshal(value, &encoded); err != nil {
		return nil, fmt.Errorf("download: decode result: %w", err)
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, fmt.Errorf("download: decode bytes: %w", err)
	}
	return data, nil
}
