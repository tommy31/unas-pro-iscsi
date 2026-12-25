package main

import (
	"context"
	"fmt"
	"strings"
	"testing"
)

// walkOf runs the walk of the fake vault and returns the names, the truncation and the error.
func walkOf(t *testing.T, f *fakeBao, ctx context.Context) ([]string, bool, error) {
	t.Helper()
	a := api{bao: newBaoClient(f.server.URL, "kv", testBaoToken), tickets: newTicketBook(nowFunc)}
	return a.walkNames(ctx)
}

// TestWalkNestedNames lists nested secrets with their full names, a folder and a secret both called "a",
// and leaves out a secret deeper than eight segments.
func TestWalkNestedNames(t *testing.T) {
	f := newFakeBao(t)
	for _, name := range []string{"a", "a/b", "c/d/e", "x/y/z/w/v/u/t/s", "p/q/r/s/t/u/v/w/x"} {
		f.put(name, map[string]any{"value": "1"})
	}
	got, truncated, err := walkOf(t, f, context.Background())
	if err != nil || truncated {
		t.Fatalf("walk = %v, %t, %v", got, truncated, err)
	}
	want := "a,a/b,c/d/e,x/y/z/w/v/u/t/s"
	if strings.Join(got, ",") != want {
		t.Fatalf("names = %s, want %s", strings.Join(got, ","), want)
	}
}

// TestWalkStopsAtTheCap cuts the answer at 500 over the whole walk, marks it truncated, and does not
// list the folders below the level that takes the count over the cap.
func TestWalkStopsAtTheCap(t *testing.T) {
	f := newFakeBao(t)
	for i := range maxListEntries + 10 {
		f.put(fmt.Sprintf("big/s%04d", i), map[string]any{"value": "1"})
	}
	f.put("deep/a/b/c/d", map[string]any{"value": "1"})
	got, truncated, err := walkOf(t, f, context.Background())
	if err != nil || !truncated || len(got) != maxListEntries || got[0] != "big/s0000" {
		t.Fatalf("capped walk: %d names, truncated=%t, %v", len(got), truncated, err)
	}
	f.mu.Lock()
	lists := f.lists
	f.mu.Unlock()
	if lists != 3 {
		t.Fatalf("LIST calls = %d, want 3: the root, then big/ and deep/ only", lists)
	}
}

// TestWalkRefusesBadContext stops the walk at once when the request is cancelled.
func TestWalkRefusesBadContext(t *testing.T) {
	f := seedDemo(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, _, err := walkOf(t, f, ctx); err == nil {
		t.Fatal("cancelled walk answered")
	}
}

// TestWalkFailsOnVaultError reports a refused vault as an error of the walk.
func TestWalkFailsOnVaultError(t *testing.T) {
	f := seedDemo(t)
	f.refuse = true
	if _, _, err := walkOf(t, f, context.Background()); err == nil {
		t.Fatal("refused walk answered")
	}
}

// TestForEachBoundedJoinsErrors runs every index and joins the failures.
func TestForEachBoundedJoinsErrors(t *testing.T) {
	seen := make([]bool, 20)
	err := forEachBounded(context.Background(), 20, func(i int) error {
		seen[i] = true
		if i == 3 {
			return fmt.Errorf("index three")
		}
		return nil
	})
	for i, ok := range seen {
		if !ok {
			t.Fatalf("index %d not run", i)
		}
	}
	if err == nil || !strings.Contains(err.Error(), "index three") {
		t.Fatalf("error = %v", err)
	}
}

// TestListFullNamesEverywhere checks that list, describe and the ticket of a nested name carry the full name.
func TestListFullNamesEverywhere(t *testing.T) {
	f := newFakeBao(t)
	f.put("k8s/truc/machin", map[string]any{"value": "1"})
	h, _ := newTestHandler(t, f)
	ticket := ticketFor(t, h, "view", "k8s/truc/machin")
	if rec := frameGet(h, ticket, "light"); rec.Code != 200 {
		t.Fatalf("view of a nested name: %d", rec.Code)
	}
	out := captureJournal(t)
	if rec := deliver(h, authedJSON(t, apiPrefix+"describe", nameRequest{Name: "k8s/truc/machin"})); rec.Code != 200 {
		t.Fatalf("describe: %d", rec.Code)
	}
	ticket = ticketFor(t, h, "view", "k8s/truc/machin")
	frameGet(h, ticket, "light")
	if !strings.Contains(out.String(), `viewed name="k8s/truc/machin"`) {
		t.Fatalf("journal lacks the full name: %s", out)
	}
}
