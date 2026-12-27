// Package sdk provides a per-invocation Go client for Telegram Serverless's
// Bot API, files, database and HTTP interfaces. New accepts a test transport.
package sdk

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
)

// ErrNoRows is returned by Database.Get when the result is null.
var ErrNoRows = errors.New("query returned no rows")

// ErrUnavailable means this client was created without a host transport.
var ErrUnavailable = errors.New("Telegram SDK bridge is unavailable")

// CallFunc sends one request and returns the host's JSON envelope. A successful
// envelope is {"ok":true,"value":...}. A failed one is {"ok":false,"error":"..."}.
// The JavaScript transport awaits a Promise before returning to Go.
type CallFunc func(method, arg string, options map[string]any) (json.RawMessage, error)

type Client struct {
	DB   *Database
	API  *BotAPI
	FS   *FileSystem
	call CallFunc
}

// New creates an invocation-specific client. Use a fake CallFunc in native Go
// tests, or NewJS from a GopherJS entry point.
func New(call CallFunc) *Client {
	client := &Client{call: call}
	client.DB = &Database{client: client}
	client.API = &BotAPI{client: client}
	client.FS = &FileSystem{client: client}
	return client
}

// Error reports a failed SDK request. Transport and decoding errors also include
// the SDK method and preserve their underlying Go error through wrapping.
type Error struct {
	Method  string
	Message string
}

func (err *Error) Error() string { return err.Method + ": " + err.Message }

// Call returns the JSON-encoded value from one SDK request. Higher-level
// clients and the database/sql driver use this to decode their result types.
func (client *Client) Call(method, arg string, options map[string]any) (json.RawMessage, error) {
	if client == nil || client.call == nil {
		return nil, ErrUnavailable
	}
	if options == nil {
		options = map[string]any{}
	}
	encoded, err := client.call(method, arg, options)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", method, err)
	}
	var envelope struct {
		OK      bool            `json:"ok"`
		Value   json.RawMessage `json:"value"`
		Error   string          `json:"error"`
		Details *BotAPIError    `json:"details"`
	}
	if err := json.Unmarshal(encoded, &envelope); err != nil {
		return nil, fmt.Errorf("%s: decode SDK response: %w", method, err)
	}
	if !envelope.OK {
		if envelope.Details != nil {
			if envelope.Details.Method == "" {
				envelope.Details.Method = arg
			}
			if envelope.Details.Description == "" {
				envelope.Details.Description = envelope.Error
			}
			return nil, envelope.Details
		}
		return nil, &Error{Method: method, Message: envelope.Error}
	}
	if len(envelope.Value) == 0 {
		return nil, fmt.Errorf("%s: SDK response has no value", method)
	}
	return envelope.Value, nil
}

// Database runs SQL with bound named parameters, for example {":id": 42}.
// Keep user input in parameters rather than concatenating it into SQL.
type Database struct{ client *Client }

func (db *Database) query(method, sql string, named map[string]any, destination any) error {
	value, err := db.client.Call(method, sql, named)
	if err != nil {
		return err
	}
	if method == "db.get" && bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
		return ErrNoRows
	}
	if err := json.Unmarshal(value, destination); err != nil {
		return fmt.Errorf("%s: decode result: %w", method, err)
	}
	return nil
}

// Get decodes the first row into destination, or returns ErrNoRows.
func (db *Database) Get(sql string, named map[string]any, destination any) error {
	return db.query("db.get", sql, named, destination)
}

// All decodes all rows into a slice of structs or maps.
func (db *Database) All(sql string, named map[string]any, destination any) error {
	return db.query("db.all", sql, named, destination)
}

// Values decodes rows as arrays of column values, without column names.
func (db *Database) Values(sql string, named map[string]any, destination any) error {
	return db.query("db.values", sql, named, destination)
}

// RunResult contains SQLite statement metadata and raw RETURNING rows.
type RunResult struct {
	RowsAffected    int64             `json:"rowsAffected"`
	LastInsertRowid int64             `json:"lastInsertRowid"`
	Rows            []json.RawMessage `json:"rows"`
}

// Run executes a statement and returns its metadata and any RETURNING rows.
func (db *Database) Run(sql string, named map[string]any) (RunResult, error) {
	var result RunResult
	err := db.query("db.run", sql, named, &result)
	return result, err
}

// FetchOptions configures an outbound request. Body, BodyBytes, JSON, and Form
// are alternative request bodies. Form accepts file descriptors and repeated
// values as slices. ResponseType supports "text", "json", and "base64".
type FetchOptions struct {
	Method       string
	Headers      map[string]string
	Body         string
	BodyBytes    []byte
	JSON         any
	Form         map[string]any
	ResponseType string
	Redirect     string
}

// Response is the buffered, JSON-safe result supplied by the host's HTTP client.
type Response struct {
	Status       int                 `json:"status"`
	OK           bool                `json:"ok"`
	StatusText   string              `json:"statusText"`
	URL          string              `json:"url"`
	Headers      map[string]string   `json:"headers"`
	HeaderValues map[string][]string `json:"headerValues"`
	Body         json.RawMessage     `json:"body"`
}

// Fetch returns HTTP metadata and a buffered body. HTTP error statuses remain
// valid responses, so check Response.OK as well as the returned Go error.
func (client *Client) Fetch(url string, options FetchOptions) (*Response, error) {
	request := map[string]any{}
	if options.Method != "" {
		request["method"] = options.Method
	}
	if options.Headers != nil {
		request["headers"] = options.Headers
	}
	if options.Body != "" {
		request["body"] = options.Body
	}
	if options.BodyBytes != nil {
		request["bodyBase64"] = base64.StdEncoding.EncodeToString(options.BodyBytes)
	}
	if options.JSON != nil {
		request["json"] = options.JSON
	}
	if options.Form != nil {
		request["form"] = options.Form
	}
	if options.ResponseType != "" {
		request["responseType"] = options.ResponseType
	}
	if options.Redirect != "" {
		request["redirect"] = options.Redirect
	}
	value, err := client.Call("fetch", url, request)
	if err != nil {
		return nil, err
	}
	var response Response
	if err := json.Unmarshal(value, &response); err != nil {
		return nil, fmt.Errorf("fetch: decode response: %w", err)
	}
	return &response, nil
}

// Text decodes a body requested with the default response type, "text".
func (response *Response) Text() (string, error) {
	var text string
	err := json.Unmarshal(response.Body, &text)
	return text, err
}

// DecodeJSON decodes a body requested with ResponseType set to "json".
func (response *Response) DecodeJSON(destination any) error {
	return json.Unmarshal(response.Body, destination)
}

// Bytes decodes a body requested with ResponseType set to "base64".
func (response *Response) Bytes() ([]byte, error) {
	text, err := response.Text()
	if err != nil {
		return nil, err
	}
	return base64.StdEncoding.DecodeString(text)
}
