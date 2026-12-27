package sdk

import (
	"encoding/json"
	"errors"
	"reflect"
	"testing"
)

func TestDatabaseMethods(t *testing.T) {
	var methods []string
	client := New(func(method, query string, params map[string]any) (json.RawMessage, error) {
		methods = append(methods, method)
		if query != "SELECT :phrase AS phrase" || params[":phrase"] != "Привет 👋" {
			t.Fatalf("unexpected query or parameters: %s, %#v", query, params)
		}
		responses := map[string]string{
			"db.get":    `{"ok":true,"value":{"phrase":"Привет 👋"}}`,
			"db.all":    `{"ok":true,"value":[{"phrase":"Привет 👋"}]}`,
			"db.values": `{"ok":true,"value":[["Привет 👋"]]}`,
			"db.run":    `{"ok":true,"value":{"rowsAffected":1,"lastInsertRowid":42,"rows":[{"phrase":"Привет 👋"}]}}`,
		}
		return json.RawMessage(responses[method]), nil
	})
	params := map[string]any{":phrase": "Привет 👋"}
	const query = "SELECT :phrase AS phrase"
	var row struct{ Phrase string }
	if err := client.DB.Get(query, params, &row); err != nil || row.Phrase != "Привет 👋" {
		t.Fatalf("Get returned %#v, %v", row, err)
	}
	var rows []struct{ Phrase string }
	if err := client.DB.All(query, params, &rows); err != nil || len(rows) != 1 || rows[0].Phrase != "Привет 👋" {
		t.Fatalf("All returned %#v, %v", rows, err)
	}
	var values [][]string
	if err := client.DB.Values(query, params, &values); err != nil || !reflect.DeepEqual(values, [][]string{{"Привет 👋"}}) {
		t.Fatalf("Values returned %#v, %v", values, err)
	}
	result, err := client.DB.Run(query, params)
	if err != nil || result.RowsAffected != 1 || result.LastInsertRowid != 42 || len(result.Rows) != 1 {
		t.Fatalf("Run returned %#v, %v", result, err)
	}
	if !reflect.DeepEqual(methods, []string{"db.get", "db.all", "db.values", "db.run"}) {
		t.Fatalf("methods = %v", methods)
	}
}

func TestGetReturnsErrNoRows(t *testing.T) {
	client := New(func(string, string, map[string]any) (json.RawMessage, error) {
		return json.RawMessage(`{"ok":true,"value":null}`), nil
	})
	var row map[string]any
	if err := client.DB.Get("SELECT 1 WHERE 0", nil, &row); !errors.Is(err, ErrNoRows) {
		t.Fatalf("Get error = %v, want ErrNoRows", err)
	}
}

func TestFetchOptionsAndJSONResponse(t *testing.T) {
	client := New(func(method, url string, options map[string]any) (json.RawMessage, error) {
		if method != "fetch" || url != "https://example.test/items" {
			t.Fatalf("unexpected request: %s %s", method, url)
		}
		want := map[string]any{
			"method": "POST", "headers": map[string]string{"X-Example": "yes"},
			"json": map[string]any{"name": "tea"}, "responseType": "json",
		}
		if !reflect.DeepEqual(options, want) {
			t.Fatalf("options = %#v, want %#v", options, want)
		}
		return json.RawMessage(`{"ok":true,"value":{"status":201,"ok":true,"statusText":"Created","url":"https://example.test/items","headers":{"content-type":"application/json"},"body":{"price":3}}}`), nil
	})
	response, err := client.Fetch("https://example.test/items", FetchOptions{
		Method: "POST", Headers: map[string]string{"X-Example": "yes"},
		JSON: map[string]any{"name": "tea"}, ResponseType: "json",
	})
	if err != nil {
		t.Fatal(err)
	}
	var body struct{ Price int }
	if err := response.DecodeJSON(&body); err != nil || body.Price != 3 {
		t.Fatalf("JSON body = %#v, %v", body, err)
	}
	if response.Status != 201 || !response.OK || response.StatusText != "Created" || response.Headers["content-type"] != "application/json" {
		t.Fatalf("response = %#v", response)
	}
}

func TestFetchTextAndHTTPFailure(t *testing.T) {
	client := New(func(string, string, map[string]any) (json.RawMessage, error) {
		return json.RawMessage(`{"ok":true,"value":{"status":503,"ok":false,"body":"Please retry"}}`), nil
	})
	response, err := client.Fetch("https://example.test/", FetchOptions{})
	if err != nil {
		t.Fatal(err)
	}
	text, err := response.Text()
	if err != nil || text != "Please retry" || response.OK || response.Status != 503 {
		t.Fatalf("response = %#v, text %q, error %v", response, text, err)
	}
}

func TestCallErrors(t *testing.T) {
	transportError := errors.New("network disconnected")
	cases := []struct {
		name     string
		response string
		err      error
	}{
		{"host error", `{"ok":false,"error":"query rejected"}`, nil},
		{"malformed envelope", `{`, nil},
		{"missing value", `{"ok":true}`, nil},
		{"malformed value", `{"ok":true,"value":"not a row"}`, nil},
		{"transport error", "", transportError},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			client := New(func(string, string, map[string]any) (json.RawMessage, error) {
				return json.RawMessage(tc.response), tc.err
			})
			var row map[string]any
			err := client.DB.Get("SELECT 1", nil, &row)
			if err == nil {
				t.Fatal("expected an error")
			}
			if tc.err != nil && !errors.Is(err, tc.err) {
				t.Fatalf("transport cause was lost: %v", err)
			}
		})
	}
	var row map[string]any
	if err := New(nil).DB.Get("SELECT 1", nil, &row); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("Get without bridge error = %v", err)
	}
}

func TestFetchMultipartFormAndFiles(t *testing.T) {
	client := New(func(method, url string, options map[string]any) (json.RawMessage, error) {
		if method != "fetch" || url != "https://example.test/upload" {
			t.Fatalf("unexpected request: %s %s", method, url)
		}
		encoded, err := json.Marshal(options)
		if err != nil {
			t.Fatal(err)
		}
		want := `{"form":{"attachment":{"$tgFile":{"data":"AP8=","name":"sample.bin","type":"application/octet-stream"}},"tag":["go","sdk"],"title":"note"},"method":"POST"}`
		if string(encoded) != want {
			t.Fatalf("multipart options = %s, want %s", encoded, want)
		}
		return json.RawMessage(`{"ok":true,"value":{"status":201,"ok":true,"body":"uploaded"}}`), nil
	})
	response, err := client.Fetch("https://example.test/upload", FetchOptions{
		Method: "POST",
		Form: map[string]any{
			"title":      "note",
			"tag":        []string{"go", "sdk"},
			"attachment": FileBytes("sample.bin", []byte{0, 255}, "application/octet-stream"),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	body, err := response.Text()
	if err != nil || body != "uploaded" || response.Status != 201 {
		t.Fatalf("multipart result = %#v, %q, %v", response, body, err)
	}
}
