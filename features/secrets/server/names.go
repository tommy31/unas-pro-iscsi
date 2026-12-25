package main

import (
	"fmt"
	"regexp"
	"strings"
)

const (
	maxPathSegments = 8
	maxKeys         = 50
	maxValueBytes   = 65536
)

var (
	segmentPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$`)
	keyPattern     = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)
	mountPattern   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$`)
)

// inputError is a request the person must correct; its message is shown as it is.
type inputError struct{ msg string }

// Error returns the message shown to the person.
func (e *inputError) Error() string { return e.msg }

// invalid builds the error of a request the person must correct.
func invalid(format string, args ...any) error {
	return &inputError{msg: fmt.Sprintf(format, args...)}
}

// validPath checks a secret path: 1 to 8 segments that each match segmentPattern.
// Dots alone, empty segments, a leading "/" and percent escapes never match.
func validPath(path string) error {
	segments := strings.Split(path, "/")
	if len(segments) > maxPathSegments {
		return invalid("a path has at most %d segments", maxPathSegments)
	}
	for _, segment := range segments {
		if !segmentPattern.MatchString(segment) {
			return invalid("path segment %.64q: 1 to 63 letters, digits, '.', '_' or '-', starting with a letter or digit", segment)
		}
	}
	return nil
}

// validFolder checks a folder: "" is the root, any other folder is a valid path ending with "/".
func validFolder(folder string) error {
	if folder == "" {
		return nil
	}
	if !strings.HasSuffix(folder, "/") {
		return invalid("a folder name ends with \"/\"")
	}
	return validPath(strings.TrimSuffix(folder, "/"))
}

// formPairs turns the key and value fields of the edit form into the data of one secret.
func formPairs(keys, values []string) (map[string]string, error) {
	if len(keys) != len(values) {
		return nil, invalid("the form lost a key or a value: try again")
	}
	if len(keys) == 0 {
		return nil, invalid("a secret needs at least one key")
	}
	if len(keys) > maxKeys {
		return nil, invalid("a secret has at most %d keys", maxKeys)
	}
	data := make(map[string]string, len(keys))
	for i, key := range keys {
		if err := checkPair(key, values[i], data); err != nil {
			return nil, err
		}
		data[key] = values[i]
	}
	return data, nil
}

// checkPair checks one key and value against the rules and against the keys already read.
func checkPair(key, value string, seen map[string]string) error {
	if !keyPattern.MatchString(key) {
		return invalid("key %.64q: 1 to 64 letters, digits, '_', '.' or '-'", key)
	}
	if _, dup := seen[key]; dup {
		return invalid("key %.64q is listed twice", key)
	}
	if len(value) > maxValueBytes {
		return invalid("the value of %.64q is larger than %d bytes", key, maxValueBytes)
	}
	return nil
}
