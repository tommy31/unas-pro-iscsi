package main

import (
	"strings"
	"testing"
)

// TestValidName checks the name rule: 1 to 8 segments of 1 to 63 characters joined by "/", 255 bytes at most,
// and no traversal, escape, empty segment, leading, trailing or double "/".
func TestValidName(t *testing.T) {
	eight := strings.Join([]string{"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "b", "c", "d", "e", "f", "g", "h"}, "/")
	tests := []struct {
		name string
		ok   bool
	}{
		{"radarr-api-key", true},
		{"a", true},
		{"v1.2_x", true},
		{"k8s/truc/machin", true},
		{"a/b/c/d/e/f/g/h", true},
		{"a/b/c/d/e/f/g/h/i", false},
		{eight, true},
		{strings.Repeat("a", 63), true},
		{strings.Repeat("a", 64), false},
		{strings.Join([]string{strings.Repeat("a", 63), strings.Repeat("b", 63), strings.Repeat("c", 63), strings.Repeat("d", 63)}, "/"), true},
		{strings.Join([]string{strings.Repeat("a", 63), strings.Repeat("b", 63), strings.Repeat("c", 63), strings.Repeat("d", 63), "e"}, "/"), false},
		{"", false},
		{"..", false},
		{".", false},
		{"%2e%2e", false},
		{"%2e", false},
		{"k8s/../demo", false},
		{"a/./b", false},
		{"/demo", false},
		{"demo/", false},
		{"a//b", false},
		{"-demo", false},
		{"my demo", false},
		{"demo\n", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if err := validName(tt.name); (err == nil) != tt.ok {
				t.Fatalf("validName(%.40q) = %v, want ok=%t", tt.name, err, tt.ok)
			}
		})
	}
}

// TestCheckValue accepts 1 to maxValueBytes bytes and refuses an empty or an oversized value.
func TestCheckValue(t *testing.T) {
	if checkValue("") == nil {
		t.Fatal("empty value accepted")
	}
	if checkValue(strings.Repeat("v", maxValueBytes+1)) == nil {
		t.Fatal("oversized value accepted")
	}
	if err := checkValue(strings.Repeat("v", maxValueBytes)); err != nil {
		t.Fatalf("value at the limit refused: %v", err)
	}
}

// TestCheckOneValue accepts exactly one value field.
func TestCheckOneValue(t *testing.T) {
	if checkOneValue(nil) == nil || checkOneValue([]string{"a", "b"}) == nil {
		t.Fatal("a form without exactly one value accepted")
	}
	if err := checkOneValue([]string{"a"}); err != nil {
		t.Fatalf("one value refused: %v", err)
	}
}
