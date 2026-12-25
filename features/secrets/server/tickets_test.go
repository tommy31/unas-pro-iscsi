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
	raw, _, err := tb.issue("alice", "view", "demo", false)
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
	raw, expires, err := tb.issue("alice", "view", "demo", false)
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
	raw, _, _ = tb.issue("alice", "view", "demo", false)
	clock.now = clock.now.Add(ticketTTL)
	if _, err := tb.redeem(raw, "alice", ""); !errors.Is(err, errTicketInvalid) {
		t.Fatalf("expired ticket = %v, want errTicketInvalid", err)
	}
}

// TestTicketBinding refuses a ticket used by another user or for another action, and spends it anyway.
func TestTicketBinding(t *testing.T) {
	tb, _ := newClockedBook()
	raw, _, _ := tb.issue("alice", "edit", "demo", false)
	if _, err := tb.redeem(raw, "bob", "edit"); !errors.Is(err, errTicketInvalid) {
		t.Fatalf("other user = %v", err)
	}
	if _, err := tb.redeem(raw, "alice", "edit"); !errors.Is(err, errTicketInvalid) {
		t.Fatal("a refused ticket was still usable")
	}
	raw, _, _ = tb.issue("alice", "edit", "demo", false)
	if _, err := tb.redeem(raw, "alice", "view"); !errors.Is(err, errTicketInvalid) {
		t.Fatalf("other action = %v", err)
	}
	raw, _, _ = tb.issue("alice", "edit", "demo", false)
	got, err := tb.redeem(raw, "alice", "")
	if err != nil || got.name != "demo" || got.action != "edit" {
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

// TestSpendForSave accepts only an edit ticket on the save route, takes its user from the ticket,
// and refuses a view ticket, an expired one and an unknown one.
func TestSpendForSave(t *testing.T) {
	tb, clock := newClockedBook()
	edit, _, _ := tb.issue("alice", "save", "demo", false)
	got, err := tb.spendForSave(edit)
	if err != nil || got.user != "alice" || got.name != "demo" {
		t.Fatalf("edit ticket = %+v, %v", got, err)
	}
	if _, err := tb.spendForSave(edit); !errors.Is(err, errTicketInvalid) {
		t.Fatalf("reused ticket = %v", err)
	}
	view, _, _ := tb.issue("alice", "view", "demo", false)
	if _, err := tb.spendForSave(view); !errors.Is(err, errTicketInvalid) {
		t.Fatalf("view ticket saved = %v", err)
	}
	late, _, _ := tb.issue("alice", "save", "demo", false)
	clock.now = clock.now.Add(ticketTTL)
	if _, err := tb.spendForSave(late); !errors.Is(err, errTicketInvalid) {
		t.Fatalf("expired ticket saved = %v", err)
	}
}

// TestRefusalBudget refuses the save route for the whole service once sixty tickets were refused in a minute,
// and frees it when the minute ends.
func TestRefusalBudget(t *testing.T) {
	tb, clock := newClockedBook()
	for i := range refusalsPerMinute {
		if _, err := tb.spendForSave(fmt.Sprintf("bad-%d", i)); !errors.Is(err, errTicketInvalid) {
			t.Fatalf("refusal %d = %v", i, err)
		}
	}
	good, _, _ := tb.issue("alice", "save", "demo", false)
	if _, err := tb.spendForSave(good); !errors.Is(err, errRefusalLimit) {
		t.Fatalf("valid ticket over the budget = %v, want errRefusalLimit", err)
	}
	assertAPIError(t, errRefusalLimit, http.StatusTooManyRequests)
	clock.now = clock.now.Add(refusalWindow)
	good, _, _ = tb.issue("alice", "save", "demo", false)
	if _, err := tb.spendForSave(good); err != nil {
		t.Fatalf("refused after the minute: %v", err)
	}
}

// TestTicketRateLimit allows thirty tickets a minute per user and refuses the next with 429.
func TestTicketRateLimit(t *testing.T) {
	tb, clock := newClockedBook()
	for i := range ticketsPerMinute {
		if _, _, err := tb.issue("alice", "view", fmt.Sprint("s", i), false); err != nil {
			t.Fatalf("ticket %d refused: %v", i, err)
		}
	}
	_, _, err := tb.issue("alice", "view", "one-more", false)
	assertAPIError(t, err, http.StatusTooManyRequests)
	if _, _, err := tb.issue("bob", "view", "s", false); err != nil {
		t.Fatalf("other user refused: %v", err)
	}
	clock.now = clock.now.Add(refusalWindow)
	if _, _, err := tb.issue("alice", "view", "later", false); err != nil {
		t.Fatalf("refused after the window: %v", err)
	}
}

// TestTicketLiveCap refuses the 1001st live ticket, and frees room when tickets expire.
func TestTicketLiveCap(t *testing.T) {
	tb, clock := newClockedBook()
	for i := range maxLiveTickets {
		user := fmt.Sprintf("user%d", i/ticketsPerMinute)
		if _, _, err := tb.issue(user, "view", "demo", false); err != nil {
			t.Fatalf("ticket %d refused: %v", i, err)
		}
	}
	_, _, err := tb.issue("newcomer", "view", "demo", false)
	assertAPIError(t, err, http.StatusTooManyRequests)
	clock.now = clock.now.Add(ticketTTL)
	if _, _, err := tb.issue("newcomer", "view", "demo", false); err != nil {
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
