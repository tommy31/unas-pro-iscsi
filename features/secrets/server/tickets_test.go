package main

import (
	"errors"
	"fmt"
	"net/http"
	"testing"
	"time"
)

// newClockedBook returns a ticket book and the clock it reads.
func newClockedBook() (*ticketBook, *fakeClock) {
	clock := &fakeClock{now: time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)}
	return newTicketBook(clock.Now), clock
}

// TestTicketSingleUse spends a ticket once: a second use is refused.
func TestTicketSingleUse(t *testing.T) {
	tb, _ := newClockedBook()
	raw, _, err := tb.issue("alice", "view", "k8s/demo")
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) != 43 {
		t.Fatalf("ticket has %d characters, want 43", len(raw))
	}
	if _, err := tb.redeem(raw, "alice", "view"); err != nil {
		t.Fatalf("first use refused: %v", err)
	}
	if _, err := tb.redeem(raw, "alice", "view"); !errors.Is(err, errTicketInvalid) {
		t.Fatalf("second use = %v, want errTicketInvalid", err)
	}
}

// TestTicketExpiry expires a ticket after 60 seconds and keeps it valid before.
func TestTicketExpiry(t *testing.T) {
	tb, clock := newClockedBook()
	raw, expires, err := tb.issue("alice", "view", "k8s/demo")
	if err != nil {
		t.Fatal(err)
	}
	if got := expires.Sub(clock.now); got != ticketTTL {
		t.Fatalf("ttl = %v, want %v", got, ticketTTL)
	}
	clock.now = clock.now.Add(ticketTTL - time.Millisecond)
	if _, err := tb.redeem(raw, "alice", ""); err != nil {
		t.Fatalf("refused 1 ms before expiry: %v", err)
	}
	raw, _, _ = tb.issue("alice", "view", "k8s/demo")
	clock.now = clock.now.Add(ticketTTL)
	if _, err := tb.redeem(raw, "alice", ""); !errors.Is(err, errTicketInvalid) {
		t.Fatalf("expired ticket = %v, want errTicketInvalid", err)
	}
}

// TestTicketBinding refuses a ticket used by another user or for another action, and spends it anyway.
func TestTicketBinding(t *testing.T) {
	tb, _ := newClockedBook()
	raw, _, _ := tb.issue("alice", "edit", "k8s/demo")
	if _, err := tb.redeem(raw, "bob", "edit"); !errors.Is(err, errTicketInvalid) {
		t.Fatalf("other user = %v", err)
	}
	if _, err := tb.redeem(raw, "alice", "edit"); !errors.Is(err, errTicketInvalid) {
		t.Fatal("a refused ticket was still usable")
	}
	raw, _, _ = tb.issue("alice", "edit", "k8s/demo")
	if _, err := tb.redeem(raw, "alice", "view"); !errors.Is(err, errTicketInvalid) {
		t.Fatalf("other action = %v", err)
	}
	raw, _, _ = tb.issue("alice", "edit", "k8s/demo")
	got, err := tb.redeem(raw, "alice", "")
	if err != nil || got.path != "k8s/demo" || got.action != "edit" {
		t.Fatalf("any action = %+v, %v", got, err)
	}
}

// TestTicketUnknown refuses a ticket the book never issued.
func TestTicketUnknown(t *testing.T) {
	tb, _ := newClockedBook()
	if _, err := tb.redeem("not-a-ticket", "alice", ""); !errors.Is(err, errTicketInvalid) {
		t.Fatalf("unknown ticket = %v", err)
	}
}

// TestTicketRateLimit allows thirty tickets a minute per user and refuses the next with 429.
func TestTicketRateLimit(t *testing.T) {
	tb, clock := newClockedBook()
	for i := range ticketsPerMinute {
		if _, _, err := tb.issue("alice", "view", fmt.Sprint("k8s/s", i)); err != nil {
			t.Fatalf("ticket %d refused: %v", i, err)
		}
	}
	_, _, err := tb.issue("alice", "view", "k8s/one-more")
	assertAPIError(t, err, http.StatusTooManyRequests)
	if _, _, err := tb.issue("bob", "view", "k8s/s"); err != nil {
		t.Fatalf("other user refused: %v", err)
	}
	clock.now = clock.now.Add(time.Minute)
	if _, _, err := tb.issue("alice", "view", "k8s/later"); err != nil {
		t.Fatalf("refused after the window: %v", err)
	}
}

// TestTicketLiveCap refuses the 1001st live ticket, and frees room when tickets expire.
func TestTicketLiveCap(t *testing.T) {
	tb, clock := newClockedBook()
	for i := range maxLiveTickets {
		user := fmt.Sprintf("user%d", i/ticketsPerMinute)
		if _, _, err := tb.issue(user, "view", "k8s/demo"); err != nil {
			t.Fatalf("ticket %d refused: %v", i, err)
		}
	}
	_, _, err := tb.issue("newcomer", "view", "k8s/demo")
	assertAPIError(t, err, http.StatusTooManyRequests)
	clock.now = clock.now.Add(ticketTTL)
	if _, _, err := tb.issue("newcomer", "view", "k8s/demo"); err != nil {
		t.Fatalf("refused after expiry: %v", err)
	}
}

// assertAPIError checks that err is a refusal of the service with status.
func assertAPIError(t *testing.T, err error, status int) {
	t.Helper()
	var ae *apiError
	if !errors.As(err, &ae) || ae.status != status {
		t.Fatalf("error = %v, want an apiError with status %d", err, status)
	}
}
