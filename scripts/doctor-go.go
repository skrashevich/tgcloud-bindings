// The doctor only parses source files. It never imports or runs the bot.
package main

import (
	"encoding/json"
	"go/ast"
	"go/build"
	"go/parser"
	"go/token"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

type event struct {
	Path string `json:"path"`
	Line int    `json:"line"`
	Kind string `json:"kind"`
	Name string `json:"name"`
}

func main() {
	root := os.Args[1]
	var mod []byte
	modFile := filepath.Join(root, "go.mod")
	if info, err := os.Lstat(modFile); err == nil && info.Mode().IsRegular() {
		mod, _ = os.ReadFile(modFile)
	}
	module := ""
	if m := regexp.MustCompile(`(?m)^module\s+(\S+)`).FindSubmatch(mod); m != nil {
		module = strings.Trim(string(m[1]), "\"")
	}
	var events []event
	context := build.Default
	context.GOOS, context.GOARCH, context.CgoEnabled = "js", "ecmascript", false
	context.BuildTags = []string{"gopherjs"}
	queue := []string{root}
	visited := make(map[string]bool)
	for len(queue) > 0 {
		dir := queue[0]
		queue = queue[1:]
		if visited[dir] {
			continue
		}
		visited[dir] = true
		rel, err := filepath.Rel(root, dir)
		if err != nil || !filepath.IsLocal(rel) {
			continue
		}
		actual, err := filepath.EvalSymlinks(dir)
		if err != nil || actual != dir {
			events = append(events, event{rel, 1, "missing", "unavailable or symlinked package"})
			continue
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			events = append(events, event{rel, 1, "missing", "cannot read package"})
			continue
		}
		for _, entry := range entries {
			base := entry.Name()
			if !entry.Type().IsRegular() || !strings.HasSuffix(base, ".go") || strings.HasSuffix(base, "_test.go") {
				continue
			}
			file := filepath.Join(dir, base)
			name, _ := filepath.Rel(root, file)
			if match, err := context.MatchFile(dir, base); err == nil && !match {
				continue
			}
			set := token.NewFileSet()
			tree, err := parser.ParseFile(set, file, nil, parser.SkipObjectResolution)
			if err != nil {
				events = append(events, event{name, 1, "syntax", "Go parse error"})
				continue
			}
			events = append(events, event{name, 1, "file", tree.Name.Name})
			record := func(node ast.Node, kind, value string) {
				events = append(events, event{name, set.PositionFor(node.Pos(), false).Line, kind, value})
			}
			aliases := make(map[string]string)
			for _, imp := range tree.Imports {
				pkg, _ := strconv.Unquote(imp.Path.Value)
				alias := path.Base(pkg)
				if imp.Name != nil {
					alias = imp.Name.Name
				}
				aliases[alias] = pkg
				record(imp, "import", pkg)
				if module != "" && strings.HasPrefix(pkg, module+"/") {
					sub := strings.TrimPrefix(pkg, module+"/")
					if filepath.IsLocal(sub) {
						queue = append(queue, filepath.Join(root, sub))
					}
				}
			}
			ast.Inspect(tree, func(node ast.Node) bool {
				switch n := node.(type) {
				case *ast.FuncDecl:
					if n.Recv == nil && n.Name.Name == "main" && tree.Name.Name == "main" && dir == root {
						record(n, "main", "main")
					}
				case *ast.ForStmt:
					if n.Cond == nil {
						record(n, "loop", "for")
					}
				case *ast.CallExpr:
					sqlCall := false
					switch fn := n.Fun.(type) {
					case *ast.SelectorExpr:
						if id, ok := fn.X.(*ast.Ident); ok && aliases[id.Name] != "" {
							record(n, "call", aliases[id.Name]+"."+fn.Sel.Name)
						}
						if sel, ok := fn.X.(*ast.SelectorExpr); ok {
							if sel.Sel.Name == "FS" || sel.Sel.Name == "API" {
								record(n, "feature", sel.Sel.Name)
							}
						}
						switch fn.Sel.Name {
						case "Download", "FilePath", "FileBytes":
							record(n, "feature", "FS")
						case "Fetch":
							record(n, "feature", "HTTP")
						case "Exec", "Query", "QueryRow", "Prepare", "ExecContext", "QueryContext", "QueryRowContext", "PrepareContext", "DBRun", "DBGet", "DBAll", "DBValues":
							sqlCall = true
						case "Begin", "BeginTx", "GetUpdatesChan", "GetUpdates", "StartPolling":
							record(n, "method", fn.Sel.Name)
						case "Set":
							sel, ok := fn.X.(*ast.CallExpr)
							if !ok || len(sel.Args) != 1 {
								break
							}
							target, ok := sel.Args[0].(*ast.BasicLit)
							if ok && target.Value == `"exports"` && len(n.Args) > 0 {
								if first, ok := n.Args[0].(*ast.BasicLit); ok && first.Value == `"run"` {
									record(n, "export", "run")
								}
							}
						}
					}
					if !sqlCall {
						return true
					}
					for _, arg := range n.Args {
						literal, ok := arg.(*ast.BasicLit)
						if !ok || literal.Kind != token.STRING {
							continue
						}
						value, _ := strconv.Unquote(literal.Value)
						words := strings.Fields(value)
						if len(words) > 0 {
							switch word := strings.ToUpper(strings.TrimSuffix(words[0], ";")); word {
							case "BEGIN", "ROLLBACK", "COMMIT", "SAVEPOINT", "RELEASE", "PRAGMA", "ATTACH", "DETACH", "END":
								record(literal, "sql", word)
							}
						}
						break
					}
				}
				return true
			})
		}
	}
	if events == nil {
		events = []event{}
	}
	if err := json.NewEncoder(os.Stdout).Encode(events); err != nil {
		os.Exit(1)
	}
}
