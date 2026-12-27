# net/http transport for Telegram Serverless

This optional package implements `http.RoundTripper` through the built-in
Telegram HTTP SDK. Libraries that accept `*http.Client` can use their
usual `Get`, `Post`, `Do`, headers, body readers, cookie jar, and redirect policy.
Importing the package also compiles Go's `net/http` dependency, so keep it in bots
that need the standard client interface.

## Configure your client

Create the transport with the SDK client supplied for the current invocation.
The following helper is a complete example of a buffered request.

```go
package main

import (
    "fmt"
    "io"
    "net/http"

    "tgcloud-go-bot/sdk"
    "tgcloud-go-bot/sdk/httptransport"
)

func readDocumentation(client *sdk.Client) ([]byte, error) {
    httpClient := &http.Client{Transport: httptransport.New(client)}
    request, err := http.NewRequest("GET", "https://core.telegram.org/bots/serverless", nil)
    if err != nil {
        return nil, err
    }
    request.Header.Set("Accept", "text/html")
    response, err := httpClient.Do(request)
    if err != nil {
        return nil, err
    }
    defer response.Body.Close()
    if response.StatusCode != http.StatusOK {
        return nil, fmt.Errorf("unexpected HTTP status %d", response.StatusCode)
    }
    return io.ReadAll(response.Body)
}
```

`&httptransport.Transport{Client: client}` is equivalent to
`httptransport.New(client)`. Pass that value directly when a library accepts an
`http.RoundTripper`. Keep an invocation's client with its own transport when
several handlers may be awaiting HTTP results concurrently.

## Cookies, redirects, and headers

`http.Client` manages redirects around this transport. Each host request sets
`redirect: "manual"`, so a 3xx response reaches the Go client with its `Location`
header. The client applies `CheckRedirect`. Returning
`http.ErrUseLastResponse` leaves the redirect response available to the caller.
The usual 307/308 body replay uses the request's `GetBody`, as provided by
`http.NewRequest` for common buffered readers.

A configured `http.Client.Jar` receives the response cookies and adds cookies to
later requests according to its normal Go policy. The bridge preserves separate
`Set-Cookie` values through `headerValues`. Outgoing repeated ordinary headers
are joined with commas, while repeated `Cookie` values use semicolons. Incoming
headers use `http.Header` with canonical field names. URL user information is
sent as Basic authorization and removed from the URL passed to the host.

HTTP 4xx and 5xx responses are returned as `*http.Response`, following the
standard client convention. Host and network failures return Go errors. Request
and response bodies cross the SDK boundary as base64, preserving binary data.

## Timeouts and buffering

Use a zero `http.Client.Timeout`. Telegram's Go runtime rejects delayed Go timers,
including those created by `time.Sleep`, `time.After`, and client timeouts.
Context cancellation is checked before the SDK request is sent. An in-flight
host request completes under the platform's execution limits.

Bodies are buffered in both directions. Streaming, connection pooling controls,
custom socket dialers, proxy callbacks, and TLS configuration belong to the
platform's HTTP implementation. The shared [SDK guide](../../../../docs/sdk.md)
documents the HTTP response limits. Close response bodies in normal Go code.

The standard `net/http` package compiles with pinned GopherJS 1.21.0. The
[portable bot](../../testdata/portable-bot/README.md) exercises it in a complete
handler alongside API calls and virtual files.

## Native tests

Run from the repository root in Bash or zsh.

```sh
(cd examples/go && CGO_ENABLED=0 GOTOOLCHAIN=go1.21.13 go test ./sdk/httptransport)
```

These native tests run with CGO disabled. The project builder selects the
GopherJS compiler linker separately on macOS.

Tests cover request/response bytes, 307 redirects, multiple cookies, redirect
policy, header handling, Basic authentication, HTTP errors, and cancellation
before the host is called.
