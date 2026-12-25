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
	ticketTTL        = 60 * time.Second
	ticketBytes      = 32
	maxLiveTickets   = 1000
	ticketsPerMinute = 30
)

// errTicketInvalid answers a ticket that is unknown, used, expired or not the user's.
var errTicketInvalid = errors.New("ticket is unknown, used, expired or not yours")

// ticket is what one view or edit frame may do: it is bound to a user, an action and a path.
type ticket struct {
	user, action, path string
	expires            time.Time
}

// ticketBook keeps the live tickets and the times of the tickets each user asked for.
// Tickets are stored as SHA-256 hashes: a memory dump or a debug log holds no usable ticket.
type ticketBook struct {
	mu     sync.Mutex
	now    func() time.Time
	live   map[[sha256.Size]byte]ticket
	issued map[string][]time.Time
}

// newTicketBook returns an empty book that reads the time from now.
func newTicketBook(now func() time.Time) *ticketBook {
	return &ticketBook{now: now, live: map[[sha256.Size]byte]ticket{}, issued: map[string][]time.Time{}}
}

// issue creates a ticket for user, action and path and returns its raw value and expiry.
func (tb *ticketBook) issue(user, action, path string) (string, time.Time, error) {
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
	t := ticket{user: user, action: action, path: path, expires: now.Add(ticketTTL)}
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
	hash := sha256.Sum256([]byte(raw))
	t, ok := tb.live[hash]
	if !ok {
		return ticket{}, errTicketInvalid
	}
	delete(tb.live, hash)
	if t.user != user || (action != "" && t.action != action) {
		return ticket{}, errTicketInvalid
	}
	return t, nil
}

// sweep drops the tickets that have expired and the issue times older than a minute.
// It runs under the lock on each call: no goroutine is needed.
func (tb *ticketBook) sweep(now time.Time) {
	for hash, t := range tb.live {
		if !now.Before(t.expires) {
			delete(tb.live, hash)
		}
	}
	for user, times := range tb.issued {
		kept := times[:0]
		for _, at := range times {
			if now.Sub(at) < time.Minute {
				kept = append(kept, at)
			}
		}
		if len(kept) == 0 {
			delete(tb.issued, user)
		} else {
			tb.issued[user] = kept
		}
	}
}

// randomText returns n random bytes as unpadded base64url text.
func randomText(n int) (string, error) {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("random bytes: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}
