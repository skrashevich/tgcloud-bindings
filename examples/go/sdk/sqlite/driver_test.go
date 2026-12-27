package sqlite_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"testing"

	"tgcloud-go-bot/sdk"
	"tgcloud-go-bot/sdk/sqlite"
)

func TestDatabaseSQLQueryAndScan(t *testing.T) {
	client := sdk.New(func(method, query string, options map[string]any) (json.RawMessage, error) {
		if method != "sqlite.query" || query != "SELECT ? AS id, ?2 AS label, :active AS active, $empty AS empty, @blob AS blob" {
			t.Fatalf("unexpected request: %s %s", method, query)
		}
		encoded, err := json.Marshal(options)
		if err != nil {
			t.Fatal(err)
		}
		want := `{"args":[{"name":"","value":42},{"name":"","value":"Привет 👋"},{"name":"active","value":true},{"name":"empty","value":null},{"name":"blob","value":{"$bytes":[0,127,255]}}]}`
		if string(encoded) != want {
			t.Fatalf("options = %s, want %s", encoded, want)
		}
		return json.RawMessage(`{"ok":true,"value":{"columns":["id","label","active","empty","blob"],"rows":[[42,"Привет 👋",1,null,{"$bytes":[0,127,255]}]]}}`), nil
	})
	db := sqlite.Open(client)
	defer db.Close()
	var id int64
	var label string
	var active bool
	var empty sql.NullString
	var blob []byte
	err := db.QueryRow("SELECT ? AS id, ?2 AS label, :active AS active, $empty AS empty, @blob AS blob",
		42, "Привет 👋", sql.Named("active", true), sql.Named("empty", nil), sql.Named("blob", []byte{0, 127, 255})).Scan(&id, &label, &active, &empty, &blob)
	if err != nil {
		t.Fatal(err)
	}
	if id != 42 || label != "Привет 👋" || !active || empty.Valid || !reflect.DeepEqual(blob, []byte{0, 127, 255}) {
		t.Fatalf("scanned values = %d %q %t %#v %v", id, label, active, empty, blob)
	}
}

func TestPreparedStatementReuseAndResult(t *testing.T) {
	var values []any
	client := sdk.New(func(method, query string, options map[string]any) (json.RawMessage, error) {
		encoded, _ := json.Marshal(options)
		var decoded struct{ Args []struct{ Value any } }
		if err := json.Unmarshal(encoded, &decoded); err != nil {
			t.Fatal(err)
		}
		values = append(values, decoded.Args[0].Value)
		return json.RawMessage(`{"ok":true,"value":{"rowsAffected":1,"lastInsertRowid":73,"rows":[]}}`), nil
	})
	db := sql.OpenDB(sqlite.Connector{Client: client})
	defer db.Close()
	statement, err := db.Prepare("INSERT INTO notes(note) VALUES (?)")
	if err != nil {
		t.Fatal(err)
	}
	for _, note := range []string{"tea", "coffee"} {
		result, err := statement.Exec(note)
		if err != nil {
			t.Fatal(err)
		}
		id, err := result.LastInsertId()
		if err != nil || id != 73 {
			t.Fatalf("LastInsertId = %d, %v", id, err)
		}
		affected, err := result.RowsAffected()
		if err != nil || affected != 1 {
			t.Fatalf("RowsAffected = %d, %v", affected, err)
		}
	}
	if err := statement.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := statement.Exec("closed"); err == nil {
		t.Fatal("closed prepared statement must fail")
	}
	if !reflect.DeepEqual(values, []any{"tea", "coffee"}) {
		t.Fatalf("statement values = %v", values)
	}
}

func TestRowsColumnsAndNoRows(t *testing.T) {
	client := sdk.New(func(string, string, map[string]any) (json.RawMessage, error) {
		return json.RawMessage(`{"ok":true,"value":{"columns":["ratio","id"],"rows":[[1.5,9007199254740991],[2.5,2]]}}`), nil
	})
	db := sqlite.Open(client)
	defer db.Close()
	rows, err := db.Query("SELECT ratio, id FROM notes")
	if err != nil {
		t.Fatal(err)
	}
	columns, err := rows.Columns()
	if err != nil || !reflect.DeepEqual(columns, []string{"ratio", "id"}) {
		t.Fatalf("columns = %v, %v", columns, err)
	}
	var ratios []float64
	var ids []int64
	for rows.Next() {
		var ratio float64
		var id int64
		if err := rows.Scan(&ratio, &id); err != nil {
			t.Fatal(err)
		}
		ratios, ids = append(ratios, ratio), append(ids, id)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(ratios, []float64{1.5, 2.5}) || !reflect.DeepEqual(ids, []int64{9007199254740991, 2}) {
		t.Fatalf("scans = %v %v", ratios, ids)
	}
	empty := sqlite.Open(sdk.New(func(string, string, map[string]any) (json.RawMessage, error) {
		return json.RawMessage(`{"ok":true,"value":{"columns":["note"],"rows":[]}}`), nil
	}))
	defer empty.Close()
	var note string
	if err := empty.QueryRow("SELECT note FROM notes").Scan(&note); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("empty result error = %v", err)
	}
}

func TestUnsupportedSQLAndCancellation(t *testing.T) {
	calls := 0
	db := sqlite.Open(sdk.New(func(string, string, map[string]any) (json.RawMessage, error) {
		calls++
		return json.RawMessage(`{"ok":true,"value":{"rowsAffected":0}}`), nil
	}))
	defer db.Close()
	for _, query := range []string{"SELECT 1; SELECT 2", "INSERT INTO notes VALUES ('a'); DELETE FROM notes"} {
		if _, err := db.Exec(query); !errors.Is(err, sqlite.ErrMultipleStatements) {
			t.Errorf("Exec(%q) error = %v", query, err)
		}
	}
	for _, query := range []string{"BEGIN", "-- comment\nBEGIN IMMEDIATE", "COMMIT", "ROLLBACK", "SAVEPOINT test", "RELEASE test", "END"} {
		if _, err := db.Exec(query); !errors.Is(err, sqlite.ErrTransactions) {
			t.Errorf("Exec(%q) error = %v", query, err)
		}
	}
	if _, err := db.Begin(); !errors.Is(err, sqlite.ErrTransactions) {
		t.Errorf("Begin error = %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := db.ExecContext(ctx, "SELECT 1"); !errors.Is(err, context.Canceled) {
		t.Errorf("cancelled Exec error = %v", err)
	}
	if calls != 0 {
		t.Fatalf("unsupported SQL reached SDK %d times", calls)
	}
	if _, err := db.Exec("UPDATE notes SET note = 'semi;colon' /* ; comment */; -- tail"); err != nil {
		t.Fatal(err)
	}
}

func TestMalformedResultsAndClosedDB(t *testing.T) {
	for _, response := range []string{
		`{"ok":false,"error":"SQL denied"}`,
		`{"ok":true,"value":{"columns":["a","b"],"rows":[[1]]}}`,
		`{"ok":true,"value":{"columns":["a"],"rows":[[{"$bytes":[256]}]]}}`,
	} {
		db := sqlite.Open(sdk.New(func(string, string, map[string]any) (json.RawMessage, error) {
			return json.RawMessage(response), nil
		}))
		var value any
		if err := db.QueryRow("SELECT 1").Scan(&value); err == nil {
			t.Fatal("malformed or failed query must return an error")
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec("SELECT 1"); err == nil {
			t.Fatal("closed DB must return an error")
		}
	}
}

func TestBinaryNullAndSafeIntegerParameters(t *testing.T) {
	calls := 0
	db := sqlite.Open(sdk.New(func(method, query string, options map[string]any) (json.RawMessage, error) {
		calls++
		encoded, _ := json.Marshal(options)
		want := `{"args":[{"name":"","value":null},{"name":"","value":{"$bytes":[]}},{"name":"","value":9007199254740991}]}`
		if string(encoded) != want {
			t.Fatalf("options = %s, want %s", encoded, want)
		}
		return json.RawMessage(`{"ok":true,"value":{"rowsAffected":1}}`), nil
	}))
	defer db.Close()
	if _, err := db.Exec("SELECT ?, ?, ?", []byte(nil), []byte{}, int64(9007199254740991)); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("SELECT ?", int64(9007199254740992)); err == nil {
		t.Fatal("unsafe integer must fail before crossing JSON")
	}
	if calls != 1 {
		t.Fatalf("unsafe integer reached the host: %d calls", calls)
	}
}

func TestPreparedQueryAndQuotedStatement(t *testing.T) {
	db := sqlite.Open(sdk.New(func(method, query string, options map[string]any) (json.RawMessage, error) {
		if method != "sqlite.query" {
			t.Fatalf("unexpected method: %s", method)
		}
		return json.RawMessage(`{"ok":true,"value":{"columns":["note"],"rows":[["tea"]]}}`), nil
	}))
	defer db.Close()
	statement, err := db.Prepare("SELECT ';'';' AS \"semi;colon\" /* ; */;")
	if err != nil {
		t.Fatal(err)
	}
	defer statement.Close()
	var note string
	if err := statement.QueryRow().Scan(&note); err != nil || note != "tea" {
		t.Fatalf("prepared query = %q, %v", note, err)
	}
}
