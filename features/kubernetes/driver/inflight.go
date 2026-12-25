package main

import "sync"

// inFlight holds the volumes an operation is running on. Two CSI calls on one
// volume must never overlap: the second caller is told to retry.
type inFlight struct {
	mu  sync.Mutex
	ids map[string]bool
}

// newInFlight returns an empty set of running operations.
func newInFlight() *inFlight {
	return &inFlight{ids: map[string]bool{}}
}

// acquire reserves a volume and reports whether it was free.
func (f *inFlight) acquire(id string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.ids[id] {
		return false
	}
	f.ids[id] = true
	return true
}

// release frees a volume reserved by acquire.
func (f *inFlight) release(id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.ids, id)
}
