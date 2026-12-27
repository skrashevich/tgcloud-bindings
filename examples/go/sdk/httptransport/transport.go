// Package httptransport connects a standard net/http.Client to the Telegram
// Serverless HTTP SDK. Import it only in bots that need net/http compatibility.
package httptransport

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"tgcloud-go-bot/sdk"
)

// Transport makes one buffered HTTP exchange. http.Client supplies its normal
// redirect policy and cookie jar around this transport.
type Transport struct{ Client *sdk.Client }

func New(client *sdk.Client) *Transport { return &Transport{Client: client} }

func (transport *Transport) RoundTrip(request *http.Request) (*http.Response, error) {
	if request == nil || request.URL == nil {
		return nil, errors.New("Telegram HTTP transport requires a request URL")
	}
	if request.Body != nil {
		defer request.Body.Close()
	}
	if err := request.Context().Err(); err != nil {
		return nil, err
	}
	if request.URL.Scheme != "https" && request.URL.Scheme != "http" {
		return nil, fmt.Errorf("unsupported URL scheme %q", request.URL.Scheme)
	}
	var body []byte
	if request.Body != nil {
		var err error
		body, err = io.ReadAll(request.Body)
		if err != nil {
			return nil, err
		}
		if body == nil {
			body = []byte{}
		}
	}
	if err := request.Context().Err(); err != nil {
		return nil, err
	}
	headers := make(map[string]string, len(request.Header))
	for name, values := range request.Header {
		separator := ", "
		if strings.EqualFold(name, "Cookie") {
			separator = "; "
		}
		headers[http.CanonicalHeaderKey(name)] = strings.Join(values, separator)
	}
	if request.Host != "" && request.Host != request.URL.Host {
		headers["Host"] = request.Host
	}
	target := *request.URL
	if target.User != nil {
		if headers["Authorization"] == "" {
			password, _ := target.User.Password()
			headers["Authorization"] = "Basic " + base64.StdEncoding.EncodeToString([]byte(target.User.Username()+":"+password))
		}
		target.User = nil
	}
	response, err := transport.Client.Fetch(target.String(), sdk.FetchOptions{
		Method: request.Method, Headers: headers, BodyBytes: body, ResponseType: "base64", Redirect: "manual",
	})
	if err != nil {
		return nil, err
	}
	if response.Status < 100 || response.Status > 999 {
		return nil, fmt.Errorf("invalid HTTP status %d", response.Status)
	}
	data, err := response.Bytes()
	if err != nil {
		return nil, fmt.Errorf("decode HTTP body: %w", err)
	}
	responseHeaders := make(http.Header)
	for name, values := range response.HeaderValues {
		responseHeaders[http.CanonicalHeaderKey(name)] = append([]string(nil), values...)
	}
	for name, value := range response.Headers {
		key := http.CanonicalHeaderKey(name)
		if _, exists := responseHeaders[key]; !exists {
			responseHeaders.Set(key, value)
		}
	}
	statusText := response.StatusText
	if statusText == "" {
		statusText = http.StatusText(response.Status)
	}
	return &http.Response{
		StatusCode: response.Status, Status: fmt.Sprintf("%d %s", response.Status, statusText), Header: responseHeaders,
		Body: io.NopCloser(bytes.NewReader(data)), ContentLength: int64(len(data)), Request: request,
	}, nil
}

var _ http.RoundTripper = (*Transport)(nil)
