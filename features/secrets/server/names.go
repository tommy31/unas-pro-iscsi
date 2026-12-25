package main

import (
	"fmt"
	"regexp"
	"strings"
)

const (
	maxValueBytes   = 65536
	maxNameBytes    = 255
	maxPathSegments = 8
)

var (
	segmentPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$`)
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

// validName checks a secret name: 1 to 8 segments joined by "/", 255 bytes at most. Each segment
// starts with a letter or digit and holds letters, digits, '.', '_' or '-'; so no empty segment,
// no leading, trailing or double "/", and no "." or ".." segment.
func validName(name string) error {
	if len(name) > maxNameBytes {
		return invalid("name is longer than %d characters", maxNameBytes)
	}
	segments := strings.Split(name, "/")
	if len(segments) > maxPathSegments {
		return invalid("a name has at most %d segments", maxPathSegments)
	}
	for _, segment := range segments {
		if !segmentPattern.MatchString(segment) {
			return invalid("name %.64q: each part between \"/\" is 1 to 63 letters, digits, '.', '_' or '-', starting with a letter or digit", name)
		}
	}
	return nil
}

// checkValue checks the value of a secret: 1 to maxValueBytes bytes.
func checkValue(value string) error {
	if value == "" {
		return invalid("the value is empty: type one")
	}
	if len(value) > maxValueBytes {
		return invalid("the value is larger than %d bytes", maxValueBytes)
	}
	return nil
}
