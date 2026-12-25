package main

import (
	"strings"
	"testing"
)

// TestValidPath checks the path rules, including the traversal attempts that must never reach OpenBao.
func TestValidPath(t *testing.T) {
	tests := []struct {
		name string
		path string
		ok   bool
	}{
		{"simple", "k8s/demo", true},
		{"single segment", "demo", true},
		{"eight segments", "a/b/c/d/e/f/g/h", true},
		{"nine segments", "a/b/c/d/e/f/g/h/i", false},
		{"empty", "", false},
		{"dot dot", "..", false},
		{"dot", ".", false},
		{"traversal", "k8s/../demo", false},
		{"percent encoded dot", "%2e%2e", false},
		{"leading slash", "/k8s/demo", false},
		{"trailing slash", "k8s/demo/", false},
		{"empty segment", "k8s//demo", false},
		{"space", "k8s/my demo", false},
		{"leading dash", "-demo", false},
		{"too long segment", strings.Repeat("a", 64), false},
		{"longest segment", strings.Repeat("a", 63), true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if err := validPath(tt.path); (err == nil) != tt.ok {
				t.Fatalf("validPath(%.40q) = %v, want ok=%t", tt.path, err, tt.ok)
			}
		})
	}
}

// TestValidFolder checks that a folder is the root or a valid path ending with "/".
func TestValidFolder(t *testing.T) {
	tests := []struct {
		folder string
		ok     bool
	}{
		{"", true},
		{"k8s/", true},
		{"k8s/apps/", true},
		{"k8s", false},
		{"/", false},
		{"k8s//", false},
		{"../", false},
	}
	for _, tt := range tests {
		if err := validFolder(tt.folder); (err == nil) != tt.ok {
			t.Errorf("validFolder(%q) = %v, want ok=%t", tt.folder, err, tt.ok)
		}
	}
}

// TestFormPairs checks the key and value rules of the edit form.
func TestFormPairs(t *testing.T) {
	many := make([]string, maxKeys+1)
	for i := range many {
		many[i] = "k" + strings.Repeat("x", 1)
	}
	tests := []struct {
		name   string
		keys   []string
		values []string
		ok     bool
	}{
		{"valid", []string{"user", "password"}, []string{"a", "b"}, true},
		{"empty value allowed", []string{"user"}, []string{""}, true},
		{"lost value", []string{"user", "x"}, []string{"a"}, false},
		{"no key", nil, nil, false},
		{"too many keys", many, make([]string, maxKeys+1), false},
		{"bad key", []string{"us er"}, []string{"a"}, false},
		{"long key", []string{strings.Repeat("k", 65)}, []string{"a"}, false},
		{"duplicate key", []string{"user", "user"}, []string{"a", "b"}, false},
		{"value too large", []string{"blob"}, []string{strings.Repeat("v", maxValueBytes+1)}, false},
		{"value at the limit", []string{"blob"}, []string{strings.Repeat("v", maxValueBytes)}, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			data, err := formPairs(tt.keys, tt.values)
			if (err == nil) != tt.ok {
				t.Fatalf("formPairs = %v, want ok=%t", err, tt.ok)
			}
			if err == nil && len(data) != len(tt.keys) {
				t.Fatalf("formPairs kept %d pairs, want %d", len(data), len(tt.keys))
			}
		})
	}
}
