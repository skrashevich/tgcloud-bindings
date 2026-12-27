// Package sqlite implements database/sql over Telegram Serverless's SQLite SDK.
// GopherJS builds register the driver names "sqlite" and "sqlite3". Open and
// Connector accept an explicit per-invocation client in both Go and GopherJS.
package sqlite

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"tgcloud-go-bot/sdk"
)

// ErrTransactions reports operations the platform cannot execute atomically.
var ErrTransactions = errors.New("sqlite: Telegram Serverless does not support transactions or savepoints")

// ErrMultipleStatements requires callers to submit statements individually.
var ErrMultipleStatements = errors.New("sqlite: execute one SQL statement per call")
var errClosed = errors.New("sqlite: connection or statement is closed")

// Connector binds every connection to one explicit client. DSN values select
// the current Telegram project's database, whose storage is managed by Telegram.
type Connector struct{ Client *sdk.Client }

func (connector Connector) Connect(ctx context.Context) (driver.Conn, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return (&Driver{Client: connector.Client}).Open("")
}

func (connector Connector) Driver() driver.Driver { return &Driver{Client: connector.Client} }

// Open creates a database/sql handle bound to this invocation's SDK client.
func Open(client *sdk.Client) *sql.DB { return sql.OpenDB(Connector{Client: client}) }

// Driver can be explicitly registered under an application-specific name in
// native Go. GopherJS's built-in aliases use a stable module host instead.
type Driver struct {
	Client *sdk.Client
	guard  func() error
}

func (configured *Driver) Open(_ string) (driver.Conn, error) {
	if configured.Client == nil {
		return nil, sdk.ErrUnavailable
	}
	return &connection{client: configured.Client, guard: configured.guard}, nil
}

type connection struct {
	client *sdk.Client
	guard  func() error
	closed atomic.Bool
}

func (conn *connection) check(ctx context.Context, query string) error {
	if conn.closed.Load() {
		return errClosed
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if conn.guard != nil {
		if err := conn.guard(); err != nil {
			return err
		}
	}
	return validateStatement(query)
}

func (conn *connection) Prepare(query string) (driver.Stmt, error) {
	return conn.PrepareContext(context.Background(), query)
}

func (conn *connection) PrepareContext(ctx context.Context, query string) (driver.Stmt, error) {
	if err := conn.check(ctx, query); err != nil {
		return nil, err
	}
	return &statement{conn: conn, query: query}, nil
}

func (conn *connection) Close() error              { conn.closed.Store(true); return nil }
func (conn *connection) Begin() (driver.Tx, error) { return nil, ErrTransactions }
func (conn *connection) BeginTx(context.Context, driver.TxOptions) (driver.Tx, error) {
	return nil, ErrTransactions
}

func (conn *connection) ExecContext(ctx context.Context, query string, arguments []driver.NamedValue) (driver.Result, error) {
	if err := conn.check(ctx, query); err != nil {
		return nil, err
	}
	options, err := requestOptions(arguments)
	if err != nil {
		return nil, err
	}
	value, err := conn.client.Call("sqlite.exec", query, options)
	if err != nil {
		return nil, err
	}
	var result sdk.RunResult
	if err := json.Unmarshal(value, &result); err != nil {
		return nil, fmt.Errorf("sqlite: decode execution result: %w", err)
	}
	return executionResult{result.RowsAffected, result.LastInsertRowid}, nil
}

func (conn *connection) QueryContext(ctx context.Context, query string, arguments []driver.NamedValue) (driver.Rows, error) {
	if err := conn.check(ctx, query); err != nil {
		return nil, err
	}
	options, err := requestOptions(arguments)
	if err != nil {
		return nil, err
	}
	value, err := conn.client.Call("sqlite.query", query, options)
	if err != nil {
		return nil, err
	}
	var response struct {
		Columns []string            `json:"columns"`
		Rows    [][]json.RawMessage `json:"rows"`
	}
	if err := json.Unmarshal(value, &response); err != nil {
		return nil, fmt.Errorf("sqlite: decode rows: %w", err)
	}
	decoded := make([][]driver.Value, len(response.Rows))
	for index, row := range response.Rows {
		if len(row) != len(response.Columns) {
			return nil, errors.New("sqlite: row length differs from column count")
		}
		decoded[index] = make([]driver.Value, len(row))
		for column, cell := range row {
			decoded[index][column], err = decodeValue(cell)
			if err != nil {
				return nil, fmt.Errorf("sqlite: column %q: %w", response.Columns[column], err)
			}
		}
	}
	return &resultRows{columns: response.Columns, rows: decoded}, nil
}

const maxSafeInteger = int64(1<<53 - 1)

func requestOptions(arguments []driver.NamedValue) (map[string]any, error) {
	args := make([]map[string]any, len(arguments))
	for index, argument := range arguments {
		value := argument.Value
		switch typed := value.(type) {
		case int64:
			if typed < -maxSafeInteger || typed > maxSafeInteger {
				return nil, errors.New("sqlite: integer parameter exceeds JavaScript's safe-integer range")
			}
		case []byte:
			if typed == nil {
				value = nil
				break
			}
			bytes := make([]int, len(typed))
			for index, item := range typed {
				bytes[index] = int(item)
			}
			value = map[string]any{"$bytes": bytes}
		case time.Time:
			value = typed.Format(time.RFC3339Nano)
		}
		args[index] = map[string]any{"name": argument.Name, "value": value}
	}
	return map[string]any{"args": args}, nil
}

func decodeValue(raw json.RawMessage) (driver.Value, error) {
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		return nil, err
	}
	switch typed := value.(type) {
	case nil, string, bool:
		return value, nil
	case json.Number:
		if integer, err := typed.Int64(); err == nil {
			if integer < -maxSafeInteger || integer > maxSafeInteger {
				return nil, errors.New("SQLite integer exceeds JavaScript's safe-integer range")
			}
			return integer, nil
		}
		return typed.Float64()
	case map[string]any:
		items, ok := typed["$bytes"].([]any)
		if !ok || len(typed) != 1 {
			return nil, errors.New("invalid binary value")
		}
		bytes := make([]byte, len(items))
		for index, item := range items {
			number, ok := item.(json.Number)
			if !ok {
				return nil, errors.New("invalid binary byte")
			}
			integer, err := strconv.ParseUint(number.String(), 10, 8)
			if err != nil {
				return nil, fmt.Errorf("invalid binary byte: %w", err)
			}
			bytes[index] = byte(integer)
		}
		return bytes, nil
	default:
		return nil, errors.New("unsupported SQLite value")
	}
}

type executionResult struct{ affected, inserted int64 }

func (result executionResult) LastInsertId() (int64, error) { return result.inserted, nil }
func (result executionResult) RowsAffected() (int64, error) { return result.affected, nil }

type resultRows struct {
	columns []string
	rows    [][]driver.Value
	index   int
	closed  atomic.Bool
}

func (rows *resultRows) Columns() []string { return rows.columns }
func (rows *resultRows) Close() error      { rows.closed.Store(true); return nil }
func (rows *resultRows) Next(destination []driver.Value) error {
	if rows.closed.Load() || rows.index == len(rows.rows) {
		return io.EOF
	}
	copy(destination, rows.rows[rows.index])
	rows.index++
	return nil
}

type statement struct {
	conn   *connection
	query  string
	closed atomic.Bool
}

func (stmt *statement) Close() error  { stmt.closed.Store(true); return nil }
func (stmt *statement) NumInput() int { return -1 }
func (stmt *statement) Exec(args []driver.Value) (driver.Result, error) {
	return stmt.ExecContext(context.Background(), namedValues(args))
}
func (stmt *statement) Query(args []driver.Value) (driver.Rows, error) {
	return stmt.QueryContext(context.Background(), namedValues(args))
}
func (stmt *statement) ExecContext(ctx context.Context, args []driver.NamedValue) (driver.Result, error) {
	if stmt.closed.Load() {
		return nil, errClosed
	}
	return stmt.conn.ExecContext(ctx, stmt.query, args)
}
func (stmt *statement) QueryContext(ctx context.Context, args []driver.NamedValue) (driver.Rows, error) {
	if stmt.closed.Load() {
		return nil, errClosed
	}
	return stmt.conn.QueryContext(ctx, stmt.query, args)
}

func namedValues(args []driver.Value) []driver.NamedValue {
	values := make([]driver.NamedValue, len(args))
	for index, value := range args {
		values[index] = driver.NamedValue{Ordinal: index + 1, Value: value}
	}
	return values
}

var _ driver.Connector = Connector{}
var _ driver.ConnPrepareContext = (*connection)(nil)
var _ driver.ExecerContext = (*connection)(nil)
var _ driver.QueryerContext = (*connection)(nil)
var _ driver.ConnBeginTx = (*connection)(nil)
var _ driver.StmtExecContext = (*statement)(nil)
var _ driver.StmtQueryContext = (*statement)(nil)
