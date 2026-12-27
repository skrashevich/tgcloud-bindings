package sdk

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"path"
	"strings"
	"time"
)

// FileSystem accesses packaged /assets, invocation-local /tmp, and persistent
// /kv files. Mount names work with io/fs paths. Other relative names select /tmp.
type FileSystem struct{ client *Client }

type fileMetadata struct {
	Name      string `json:"name"`
	Bytes     int64  `json:"size"`
	Directory bool   `json:"isDir"`
	ReadOnly  bool   `json:"readOnly"`
}

func (info fileMetadata) Size() int64 { return info.Bytes }
func (info fileMetadata) Mode() fs.FileMode {
	if info.Directory {
		if info.ReadOnly {
			return fs.ModeDir | 0555
		}
		return fs.ModeDir | 0700
	}
	if info.ReadOnly {
		return 0444
	}
	return 0600
}
func (info fileMetadata) ModTime() time.Time { return time.Time{} }
func (info fileMetadata) IsDir() bool        { return info.Directory }
func (info fileMetadata) Sys() any           { return nil }

// fileInfo supplies fs.FileInfo.Name without colliding with the JSON field.
type fileInfo struct{ fileMetadata }

func (info fileInfo) Name() string { return info.fileMetadata.Name }

type directoryEntry struct{ info fileInfo }

func (entry directoryEntry) Name() string               { return entry.info.Name() }
func (entry directoryEntry) IsDir() bool                { return entry.info.IsDir() }
func (entry directoryEntry) Type() fs.FileMode          { return entry.info.Mode().Type() }
func (entry directoryEntry) Info() (fs.FileInfo, error) { return entry.info, nil }

func virtualPath(name string) string {
	if path.IsAbs(name) {
		return path.Clean(name)
	}
	first, _, _ := strings.Cut(name, "/")
	switch first {
	case "assets", "kv", "tmp":
		return path.Join("/", name)
	}
	return path.Join("/tmp", name)
}

func (files *FileSystem) ReadFile(name string) ([]byte, error) {
	value, err := files.client.Call("fs.read", name, nil)
	if err != nil {
		// A missing stat result provides a portable errors.Is(ErrNotExist) even
		// when a host read error has no filesystem-specific error code.
		if _, statErr := files.Stat(name); errors.Is(statErr, fs.ErrNotExist) {
			err = fs.ErrNotExist
		}
		return nil, &fs.PathError{Op: "read", Path: name, Err: err}
	}
	var encoded string
	if err := json.Unmarshal(value, &encoded); err != nil {
		return nil, &fs.PathError{Op: "read", Path: name, Err: err}
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, &fs.PathError{Op: "read", Path: name, Err: err}
	}
	return data, nil
}

func (files *FileSystem) WriteFile(name string, data []byte) error {
	return files.write(name, data, false)
}
func (files *FileSystem) AppendFile(name string, data []byte) error {
	return files.write(name, data, true)
}
func (files *FileSystem) write(name string, data []byte, appendData bool) error {
	resolved := virtualPath(name)
	if resolved == "/assets" || strings.HasPrefix(resolved, "/assets/") {
		return &fs.PathError{Op: "write", Path: name, Err: fs.ErrPermission}
	}
	if appendData && (resolved == "/kv" || strings.HasPrefix(resolved, "/kv/")) {
		return &fs.PathError{Op: "append", Path: name, Err: errors.ErrUnsupported}
	}
	value, err := files.client.Call("fs.write", name, map[string]any{"data": base64.StdEncoding.EncodeToString(data), "append": appendData})
	if err != nil {
		return &fs.PathError{Op: "write", Path: name, Err: err}
	}
	var written int
	if err := json.Unmarshal(value, &written); err != nil {
		return &fs.PathError{Op: "write", Path: name, Err: err}
	}
	if written != len(data) {
		return &fs.PathError{Op: "write", Path: name, Err: io.ErrShortWrite}
	}
	return nil
}

func (files *FileSystem) Stat(name string) (fs.FileInfo, error) {
	value, err := files.client.Call("fs.stat", name, nil)
	if err != nil {
		return nil, &fs.PathError{Op: "stat", Path: name, Err: err}
	}
	if bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
		return nil, &fs.PathError{Op: "stat", Path: name, Err: fs.ErrNotExist}
	}
	var info fileMetadata
	if err := json.Unmarshal(value, &info); err != nil {
		return nil, &fs.PathError{Op: "stat", Path: name, Err: err}
	}
	return fileInfo{info}, nil
}

func (files *FileSystem) Remove(name string) error {
	resolved := virtualPath(name)
	if resolved == "/assets" || strings.HasPrefix(resolved, "/assets/") {
		return &fs.PathError{Op: "remove", Path: name, Err: fs.ErrPermission}
	}
	value, err := files.client.Call("fs.remove", name, nil)
	if err != nil {
		return &fs.PathError{Op: "remove", Path: name, Err: err}
	}
	var removed bool
	if err := json.Unmarshal(value, &removed); err != nil {
		return &fs.PathError{Op: "remove", Path: name, Err: err}
	}
	if !removed {
		return &fs.PathError{Op: "remove", Path: name, Err: fs.ErrNotExist}
	}
	return nil
}

func (files *FileSystem) ReadDir(name string) ([]fs.DirEntry, error) {
	resolved := virtualPath(name)
	if resolved == "/kv" || strings.HasPrefix(resolved, "/kv/") {
		return nil, &fs.PathError{Op: "readdir", Path: name, Err: errors.ErrUnsupported}
	}
	value, err := files.client.Call("fs.list", name, nil)
	if err != nil {
		return nil, &fs.PathError{Op: "readdir", Path: name, Err: err}
	}
	var metadata []fileMetadata
	if err := json.Unmarshal(value, &metadata); err != nil {
		return nil, &fs.PathError{Op: "readdir", Path: name, Err: err}
	}
	entries := make([]fs.DirEntry, len(metadata))
	for index, info := range metadata {
		entries[index] = directoryEntry{fileInfo{info}}
	}
	return entries, nil
}

func (files *FileSystem) Open(name string) (fs.File, error) {
	info, err := files.Stat(name)
	if err != nil {
		return nil, err
	}
	opened := &virtualFile{files: files, name: name, info: info}
	if !info.IsDir() {
		data, err := files.ReadFile(name)
		if err != nil {
			return nil, err
		}
		opened.reader = bytes.NewReader(data)
	}
	return opened, nil
}

type virtualFile struct {
	files   *FileSystem
	name    string
	info    fs.FileInfo
	reader  *bytes.Reader
	closed  bool
	entries []fs.DirEntry
	next    int
}

func (file *virtualFile) Stat() (fs.FileInfo, error) {
	if file.closed {
		return nil, fs.ErrClosed
	}
	return file.info, nil
}
func (file *virtualFile) Close() error { file.closed = true; return nil }
func (file *virtualFile) Read(buffer []byte) (int, error) {
	if file.closed {
		return 0, fs.ErrClosed
	}
	if file.reader == nil {
		return 0, &fs.PathError{Op: "read", Path: file.name, Err: fmt.Errorf("directory: %w", fs.ErrInvalid)}
	}
	return file.reader.Read(buffer)
}
func (file *virtualFile) ReadDir(count int) ([]fs.DirEntry, error) {
	if file.closed {
		return nil, fs.ErrClosed
	}
	if !file.info.IsDir() {
		return nil, fs.ErrInvalid
	}
	if file.entries == nil {
		entries, err := file.files.ReadDir(file.name)
		if err != nil {
			return nil, err
		}
		file.entries = entries
	}
	if count > 0 && file.next == len(file.entries) {
		return nil, io.EOF
	}
	end := len(file.entries)
	if count > 0 {
		end = min(end, file.next+count)
	}
	entries := file.entries[file.next:end]
	file.next = end
	return entries, nil
}

var _ fs.FS = (*FileSystem)(nil)
var _ fs.ReadFileFS = (*FileSystem)(nil)
var _ fs.StatFS = (*FileSystem)(nil)
var _ fs.ReadDirFS = (*FileSystem)(nil)
var _ fs.ReadDirFile = (*virtualFile)(nil)
