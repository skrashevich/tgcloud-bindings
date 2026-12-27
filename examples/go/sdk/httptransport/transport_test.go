package httptransport_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"strings"
	"testing"

	"tgcloud-go-bot/sdk"
	"tgcloud-go-bot/sdk/httptransport"
)

func TestClientRedirectCookiesHeadersAndBinary(t *testing.T) {
	var paths []string
	client := sdk.New(func(method, url string, options map[string]any) (json.RawMessage, error) {
		paths = append(paths, url)
		if method != "fetch" || options["redirect"] != "manual" || options["responseType"] != "base64" {
			t.Fatalf("request options=%#v", options)
		}
		headers := options["headers"].(map[string]string)
		if headers["X-Trace"] != "one, two" {
			t.Fatalf("headers=%#v", headers)
		}
		if strings.HasSuffix(url, "/start") {
			if options["bodyBase64"] != "AP8=" {
				t.Fatalf("request body=%#v", options["bodyBase64"])
			}
			return json.RawMessage(`{"ok":true,"value":{"status":307,"ok":false,"statusText":"Temporary Redirect","url":"https://example.test/start","headerValues":{"Location":["/finish"],"Set-Cookie":["session=tea; Path=/","choice=green; Path=/"]},"body":""}}`), nil
		}
		if !strings.Contains(headers["Cookie"], "session=tea") || !strings.Contains(headers["Cookie"], "choice=green") {
			t.Fatalf("cookies=%#v", headers)
		}
		if options["bodyBase64"] != "AP8=" {
			t.Fatalf("redirect body=%#v", options["bodyBase64"])
		}
		return json.RawMessage(`{"ok":true,"value":{"status":200,"ok":true,"statusText":"OK","url":"https://example.test/finish","headers":{"content-type":"application/octet-stream"},"body":"AP9/"}}`), nil
	})
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	httpClient := &http.Client{Transport: httptransport.New(client), Jar: jar}
	req, err := http.NewRequest("POST", "https://example.test/start", strings.NewReader(string([]byte{0, 255})))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Add("X-Trace", "one")
	req.Header.Add("X-Trace", "two")
	response, err := httpClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil || string(body) != string([]byte{0, 255, 127}) || response.StatusCode != 200 || response.Header.Get("Content-Type") != "application/octet-stream" {
		t.Fatalf("response=%#v,body=%v,error=%v", response, body, err)
	}
	if len(paths) != 2 {
		t.Fatalf("requests=%v", paths)
	}
}

func TestRedirectPolicyAndHTTPFailure(t *testing.T) {
	client := sdk.New(func(string, string, map[string]any) (json.RawMessage, error) {
		return json.RawMessage(`{"ok":true,"value":{"status":302,"headerValues":{"Location":["/elsewhere"]},"body":""}}`), nil
	})
	httpClient := &http.Client{Transport: httptransport.New(client), CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := httpClient.Get("https://example.test/start")
	if err != nil || response.StatusCode != 302 {
		t.Fatalf("response=%#v,error=%v", response, err)
	}
	response.Body.Close()
	failed := sdk.New(func(string, string, map[string]any) (json.RawMessage, error) {
		return json.RawMessage(`{"ok":true,"value":{"status":503,"headers":{},"body":"` + base64.StdEncoding.EncodeToString([]byte("retry")) + `"}}`), nil
	})
	response, err = (&http.Client{Transport: httptransport.New(failed)}).Get("https://example.test/")
	if err != nil || response.StatusCode != 503 {
		t.Fatalf("HTTP failure=%#v,%v", response, err)
	}
	response.Body.Close()
}

func TestCancellationBeforeHost(t *testing.T) {
	client := sdk.New(func(string, string, map[string]any) (json.RawMessage, error) {
		t.Fatal("cancelled request reached host")
		return nil, nil
	})
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", "https://example.test/", nil)
	if _, err := httptransport.New(client).RoundTrip(req); err == nil {
		t.Fatal("cancelled request must fail")
	}
}

func TestBasicAuthUsesHeaderAndKeepsRequestURL(t *testing.T) {
	client := sdk.New(func(method, url string, options map[string]any) (json.RawMessage, error) {
		if url != "https://example.test/private" {
			t.Fatalf("credentials reached SDK URL: %s", url)
		}
		if options["headers"].(map[string]string)["Authorization"] != "Basic YWxpY2U6ZXhhbXBsZQ==" {
			t.Fatalf("auth header=%#v", options)
		}
		return json.RawMessage(`{"ok":true,"value":{"status":200,"body":""}}`), nil
	})
	request, _ := http.NewRequest("GET", "https://alice:example@example.test/private", nil)
	response, err := httptransport.New(client).RoundTrip(request)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if request.URL.User == nil || request.Header.Get("Authorization") != "" {
		t.Fatal("transport mutated request URL or headers")
	}
}
