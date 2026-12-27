//go:build gopherjs

package main

import (
	"fmt"

	"github.com/gopherjs/gopherjs/js"
)

func main() {
	// The common builder binds the stable host automatically when run is called.
	// Existing business code uses sql.Open and never receives the SDK client.
	js.Module.Get("exports").Set("run", func(input string) *js.Object {
		return js.Global.Get("Promise").New(func(resolve, reject *js.Object) {
			go func() {
				defer func() {
					if cause := recover(); cause != nil {
						reject.Invoke(js.Global.Get("Error").New(fmt.Sprint(cause)))
					}
				}()
				result, err := runJSON(input)
				if err != nil {
					reject.Invoke(js.Global.Get("Error").New(err.Error()))
					return
				}
				resolve.Invoke(result)
			}()
		})
	})
}
