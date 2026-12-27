package sqlite

import (
	"errors"
	"strings"
)

// validateStatement permits one statement with an optional trailing semicolon.
// Quoted semicolons and SQL comments are skipped while checking its boundary.
func validateStatement(query string) error {
	firstWord := ""
	content, ended := false, false
	for index := 0; index < len(query); {
		char := query[index]
		if strings.ContainsRune(" \t\r\n\v\f", rune(char)) {
			index++
			continue
		}
		if strings.HasPrefix(query[index:], "--") {
			end := strings.IndexByte(query[index:], '\n')
			if end < 0 {
				break
			}
			index += end + 1
			continue
		}
		if strings.HasPrefix(query[index:], "/*") {
			end := strings.Index(query[index+2:], "*/")
			if end < 0 {
				return errors.New("sqlite: unterminated SQL comment")
			}
			index += end + 4
			continue
		}
		if ended {
			return ErrMultipleStatements
		}
		if char == ';' {
			ended = true
			index++
			continue
		}
		if !content {
			end := index
			for end < len(query) && ((query[end] >= 'a' && query[end] <= 'z') || (query[end] >= 'A' && query[end] <= 'Z')) {
				end++
			}
			firstWord = strings.ToUpper(query[index:end])
		}
		content = true
		if char == '\'' || char == '"' || char == '`' || char == '[' {
			end, err := quoteEnd(query, index)
			if err != nil {
				return err
			}
			index = end
			continue
		}
		index++
	}
	if !content {
		return errors.New("sqlite: SQL statement is empty")
	}
	switch firstWord {
	case "BEGIN", "COMMIT", "END", "ROLLBACK", "SAVEPOINT", "RELEASE":
		return ErrTransactions
	default:
		return nil
	}
}

func quoteEnd(query string, start int) (int, error) {
	quote := query[start]
	if quote == '[' {
		quote = ']'
	}
	for index := start + 1; index < len(query); index++ {
		if query[index] != quote {
			continue
		}
		if quote != ']' && index+1 < len(query) && query[index+1] == quote {
			index++
			continue
		}
		return index + 1, nil
	}
	return 0, errors.New("sqlite: unterminated quoted SQL token")
}
