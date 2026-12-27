package sdk

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"path"
	"strings"
	"testing"
)

func TestVirtualFileRoundTripAndStandardFS(t *testing.T) {
	storage := map[string][]byte{"/assets/greeting.txt": []byte("hello\n")}
	calls := 0
	client := New(func(method, name string, options map[string]any) (json.RawMessage, error) {
		calls++
		name = virtualPath(name)
		var value any
		switch method {
		case "fs.write":
			data, err := base64.StdEncoding.DecodeString(options["data"].(string))
			if err != nil {
				t.Fatal(err)
			}
			if options["append"] == true {
				storage[name] = append(storage[name], data...)
			} else {
				storage[name] = append([]byte{}, data...)
			}
			value = len(data)
		case "fs.read":
			data, exists := storage[name]
			if !exists {
				return json.RawMessage(`{"ok":false,"error":"missing"}`), nil
			}
			value = base64.StdEncoding.EncodeToString(data)
		case "fs.stat":
			if data, exists := storage[name]; exists {
				value = map[string]any{"name": path.Base(name), "size": len(data), "readOnly": strings.HasPrefix(name, "/assets/")}
			}
		case "fs.remove":
			_, exists := storage[name]
			delete(storage, name)
			value = exists
		case "fs.list":
			value = []map[string]any{{"name": "binary.dat", "size": 4, "isDir": false, "readOnly": false}}
		default:
			t.Fatalf("unexpected method %s", method)
		}
		encoded, err := json.Marshal(map[string]any{"ok": true, "value": value})
		return encoded, err
	})
	asset, err := fs.ReadFile(client.FS, "/assets/greeting.txt")
	if err != nil || string(asset) != "hello\n" {
		t.Fatalf("asset=%q,%v", asset, err)
	}
	if err := client.FS.WriteFile("binary.dat", []byte{0, 127, 128}); err != nil {
		t.Fatal(err)
	}
	if err := client.FS.AppendFile("/tmp/binary.dat", []byte{255}); err != nil {
		t.Fatal(err)
	}
	file, err := client.FS.Open("binary.dat")
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(file)
	if err != nil || string(body) != string([]byte{0, 127, 128, 255}) {
		t.Fatalf("file=%v,%v", body, err)
	}
	info, err := file.Stat()
	if err != nil || info.Name() != "binary.dat" || info.Size() != 4 || info.IsDir() {
		t.Fatalf("stat=%#v,%v", info, err)
	}
	file.Close()
	if _, err := file.Read(make([]byte, 1)); !errors.Is(err, fs.ErrClosed) {
		t.Fatalf("closed read=%v", err)
	}
	entries, err := fs.ReadDir(client.FS, "/tmp")
	if err != nil || len(entries) != 1 || entries[0].Name() != "binary.dat" {
		t.Fatalf("list=%v,%v", entries, err)
	}
	if err := client.FS.WriteFile("/kv/saved", []byte("persistent")); err != nil {
		t.Fatal(err)
	}
	data, err := client.FS.ReadFile("/kv/saved")
	if err != nil || string(data) != "persistent" {
		t.Fatalf("kv=%q,%v", data, err)
	}
	before := calls
	if err := client.FS.WriteFile("/assets/greeting.txt", nil); !errors.Is(err, fs.ErrPermission) {
		t.Fatalf("asset write=%v", err)
	}
	if err := client.FS.AppendFile("/kv/saved", []byte("!")); !errors.Is(err, errors.ErrUnsupported) {
		t.Fatalf("kv append=%v", err)
	}
	if err := client.FS.AppendFile("kv/saved", []byte("!")); !errors.Is(err, errors.ErrUnsupported) {
		t.Fatalf("relative kv append=%v", err)
	}
	if err := client.FS.Remove("assets/greeting.txt"); !errors.Is(err, fs.ErrPermission) {
		t.Fatalf("relative asset removal=%v", err)
	}
	if calls != before {
		t.Fatal("unsupported operation reached host")
	}
	if err := client.FS.Remove("binary.dat"); err != nil {
		t.Fatal(err)
	}
	if _, err := client.FS.Stat("binary.dat"); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("missing stat=%v", err)
	}
	if _, err := client.FS.ReadFile("binary.dat"); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("missing read=%v", err)
	}
	if err := client.FS.Remove("binary.dat"); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("missing remove=%v", err)
	}
}

func TestShortWriteAndInvalidBase64(t *testing.T) {
	client := New(func(method, name string, options map[string]any) (json.RawMessage, error) {
		if method == "fs.write" {
			return json.RawMessage(`{"ok":true,"value":1}`), nil
		}
		return json.RawMessage(`{"ok":true,"value":"bad base64 !"}`), nil
	})
	if err := client.FS.WriteFile("short", []byte("long")); !errors.Is(err, io.ErrShortWrite) {
		t.Fatalf("short write=%v", err)
	}
	if _, err := client.FS.ReadFile("invalid"); err == nil {
		t.Fatal("invalid base64 must fail")
	}
}

func TestDirectoryFileAndClosedState(t *testing.T) {
	client := New(func(method, name string, options map[string]any) (json.RawMessage, error) {
		if method == "fs.stat" {
			return json.RawMessage(`{"ok":true,"value":{"name":"assets","size":0,"isDir":true,"readOnly":true}}`), nil
		}
		return json.RawMessage(`{"ok":true,"value":[{"name":"a.txt","size":1,"readOnly":true},{"name":"b.txt","size":2,"readOnly":true}]}`), nil
	})
	opened, err := client.FS.Open("/assets")
	if err != nil {
		t.Fatal(err)
	}
	info, err := opened.Stat()
	if err != nil || !info.IsDir() || info.Mode().Perm() != 0555 {
		t.Fatalf("directory=%#v,%v", info, err)
	}
	directory := opened.(fs.ReadDirFile)
	for _, name := range []string{"a.txt", "b.txt"} {
		entries, err := directory.ReadDir(1)
		if err != nil || len(entries) != 1 || entries[0].Name() != name {
			t.Fatalf("entry=%v,%v", entries, err)
		}
	}
	if _, err := directory.ReadDir(1); !errors.Is(err, io.EOF) {
		t.Fatalf("directory end=%v", err)
	}
	opened.Close()
	if _, err := directory.ReadDir(1); !errors.Is(err, fs.ErrClosed) {
		t.Fatalf("closed directory=%v", err)
	}
}
