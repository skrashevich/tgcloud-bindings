//go:build gopherjs

package main

import (
	"fmt"

	"github.com/gopherjs/gopherjs/js"
	"tgcloud-go-bot/sdk"
)

// Each invocation returns a Promise. Its goroutine may wait for an SDK response
// through a channel while JavaScript continues processing other invocations.
func main() {
	js.Module.Get("exports").Set("run", func(input string, call *js.Object) *js.Object {
		client := sdk.NewJS(call)
		return js.Global.Get("Promise").New(func(resolve, reject *js.Object) {
			go func() {
				defer func() {
					if cause := recover(); cause != nil {
						reject.Invoke(js.Global.Get("Error").New(fmt.Sprint(cause)))
					}
				}()
				result, err := runJSONWithClient(input, client)
				if err != nil {
					reject.Invoke(js.Global.Get("Error").New(err.Error()))
					return
				}
				resolve.Invoke(result)
			}()
		})
	})
}
