package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"time"
)

const (
	ticketTTL         = 60 * time.Second
	ticketBytes       = 32
	maxLiveTickets    = 1000
	ticketsPerMinute  = 30
	refusalsPerMinute = 60
	refusalWindow     = time.Minute
)

// errTicketInvalid answers a ticket that is unknown, used, expired or not the user's.
var errTicketInvalid = errors.New("ticket is unknown, used, expired or not yours")

// errRefusalLimit answers a save while the service refused too many tickets this minute.
var errRefusalLimit = &apiError{http.StatusTooManyRequests, "ErrTooManyRequests", "too many refused views on this service: wait a minute"}

// ticket is what one view or edit frame may do: it is bound to a user, an action and a name.
type ticket struct {
	user, action, name string
	mustBeNew          bool
	expires            time.Time
}

// ticketBook keeps the live tickets, the times of the tickets each user asked for, and the
// times of the refused tickets of the save route. Tickets are stored as SHA-256 hashes:
// a memory dump or a debug log holds no usable ticket.
type ticketBook struct {
	mu      sync.Mutex
	now     func() time.Time
	live    map[[sha256.Size]byte]ticket
	issued  map[string][]time.Time
	refused []time.Time
}

// newTicketBook returns an empty book that reads the time from now.
func newTicketBook(now func() time.Time) *ticketBook {
	return &ticketBook{now: now, live: map[[sha256.Size]byte]ticket{}, issued: map[string][]time.Time{}}
}

// issue creates a ticket for user, action and name and returns its raw value and expiry.
// A compose ticket has no name; mustBeNew asks a save to create the secret and nothing else.
func (tb *ticketBook) issue(user, action, name string, mustBeNew bool) (string, time.Time, error) {
	tb.mu.Lock()
	defer tb.mu.Unlock()
	now := tb.now()
	tb.sweep(now)
	if len(tb.live) >= maxLiveTickets {
		return "", time.Time{}, &apiError{http.StatusTooManyRequests, "ErrTooManyRequests", "too many open views: close some and try again"}
	}
	if len(tb.issued[user]) >= ticketsPerMinute {
		return "", time.Time{}, &apiError{http.StatusTooManyRequests, "ErrTooManyRequests", "too many views asked in a minute: wait a moment"}
	}
	raw, err := randomText(ticketBytes)
	if err != nil {
		return "", time.Time{}, err
	}
	t := ticket{user: user, action: action, name: name, mustBeNew: mustBeNew, expires: now.Add(ticketTTL)}
	tb.live[sha256.Sum256([]byte(raw))] = t
	tb.issued[user] = append(tb.issued[user], now)
	return raw, t.expires, nil
}

// redeem spends the ticket raw for user and action ("" accepts any action).
// The ticket is gone after this call whatever the outcome: one use only.
func (tb *ticketBook) redeem(raw, user, action string) (ticket, error) {
	tb.mu.Lock()
	defer tb.mu.Unlock()
	tb.sweep(tb.now())
	return tb.spend(raw, user, action)
}

// spendForSave spends a save ticket of the save route; any other action is refused and counted. The refusal budget of the route is
// checked first, and a refused ticket counts against it; all under one lock.
func (tb *ticketBook) spendForSave(raw string) (ticket, error) {
	tb.mu.Lock()
	defer tb.mu.Unlock()
	now := tb.now()
	tb.sweep(now)
	if len(tb.refused) >= refusalsPerMinute {
		return ticket{}, errRefusalLimit
	}
	t, err := tb.spend(raw, "", "")
	if err == nil && t.action != "save" && t.action != "restore" {
		err = errTicketInvalid
	}
	if err != nil {
		tb.refused = append(tb.refused, now)
		return ticket{}, err
	}
	return t, nil
}

// spend removes the ticket raw from the live tickets and checks its user and action; the caller holds the lock.
// An empty user skips the user check, for the save route, which takes the user from the ticket.
func (tb *ticketBook) spend(raw, user, action string) (ticket, error) {
	hash := sha256.Sum256([]byte(raw))
	t, ok := tb.live[hash]
	if !ok {
		return ticket{}, errTicketInvalid
	}
	delete(tb.live, hash)
	if (user != "" && t.user != user) || (action != "" && t.action != action) {
		return ticket{}, errTicketInvalid
	}
	return t, nil
}

// sweep drops the tickets that have expired, the issue times older than a minute and the
// refusals older than the window. It runs under the lock on each call: no goroutine is needed.
func (tb *ticketBook) sweep(now time.Time) {
	for hash, t := range tb.live {
		if !now.Before(t.expires) {
			delete(tb.live, hash)
		}
	}
	for user, times := range tb.issued {
		kept := recentTimes(times, now)
		if len(kept) == 0 {
			delete(tb.issued, user)
		} else {
			tb.issued[user] = kept
		}
	}
	tb.refused = recentTimes(tb.refused, now)
}

// recentTimes keeps the times within refusalWindow of now, reusing the backing array.
func recentTimes(times []time.Time, now time.Time) []time.Time {
	kept := times[:0]
	for _, at := range times {
		if now.Sub(at) < refusalWindow {
			kept = append(kept, at)
		}
	}
	return kept
}

// randomText returns n random bytes as unpadded base64url text.
func randomText(n int) (string, error) {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("random bytes: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}
