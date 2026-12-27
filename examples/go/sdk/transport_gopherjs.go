//go:build gopherjs

package sdk

import (
	"encoding/json"
	"errors"

	"github.com/gopherjs/gopherjs/js"
)

// NewJS binds this client to the call function supplied for one invocation.
// Each request owns its Promise callbacks and channel, so overlapping handler
// invocations never share their bridge or response state.
func NewJS(call *js.Object) *Client {
	if call == nil || call == js.Undefined {
		return New(nil)
	}
	return New(func(method, arg string, options map[string]any) (json.RawMessage, error) {
		encoded, err := json.Marshal(options)
		if err != nil {
			return nil, err
		}
		type result struct {
			value json.RawMessage
			err   error
		}
		completed := make(chan result, 1)
		// Starting with a resolved Promise also catches a synchronous host throw.
		promise := js.Global.Get("Promise").Call("resolve").Call("then", func() *js.Object {
			return call.Invoke(method, arg, js.Global.Get("JSON").Call("parse", string(encoded)))
		})
		promise.Call("then", func(value *js.Object) {
			encoded := js.Global.Get("JSON").Call("stringify", value)
			if encoded == js.Undefined {
				completed <- result{err: errors.New("SDK response is undefined")}
				return
			}
			completed <- result{value: json.RawMessage(encoded.String())}
		}).Call("catch", func(reason *js.Object) {
			message := js.Global.Get("String").Invoke(reason).String()
			completed <- result{err: errors.New(message)}
		})
		response := <-completed
		return response.value, response.err
	})
}
