//go:build gopherjs

package sqlite

import (
	"database/sql"
	"database/sql/driver"
	"errors"

	"github.com/gopherjs/gopherjs/js"
	"tgcloud-go-bot/sdk"
)

// Importing this package marks the module for build-go's stable host setup.
func init() {
	sql.Register("sqlite", aliasDriver{})
	sql.Register("sqlite3", aliasDriver{})
	js.Module.Get("exports").Set("sqliteDriverRegistered", true)
}

type aliasDriver struct{}

func (aliasDriver) Open(dsn string) (driver.Conn, error) {
	if err := aliasHostError(); err != nil {
		return nil, err
	}
	host := js.Module.Get("exports").Get("sqliteHost")
	return (&Driver{Client: sdk.NewJS(host), guard: aliasHostError}).Open(dsn)
}

func aliasHostError() error {
	exports := js.Module.Get("exports")
	if failure := exports.Get("sqliteHostError"); failure != js.Undefined {
		return errors.New(failure.String())
	}
	if exports.Get("sqliteHost") == js.Undefined {
		return errors.New("sqlite: sql.Open requires the stable Telegram SDK host supplied to run")
	}
	return nil
}
