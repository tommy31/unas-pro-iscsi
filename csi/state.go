package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
)

// statePath is the file that records the session of a volume. The identifier
// was matched against volumeIDPattern, so it cannot leave the state directory.
func (n *nodeServer) statePath(id string) string {
	return filepath.Join(n.stateDir, id+".json")
}

// saveState records the session of a volume before the first login, so that
// unstaging can close it even after the plugin was restarted. A volume already
// recorded with another session is refused: overwriting would leak that session.
func (n *nodeServer) saveState(id string, s session) error {
	current, found, err := n.loadState(id)
	if err != nil {
		return err
	}
	if found && current != s {
		return fmt.Errorf("volume %s is already staged on target %s at %s: unstage it first", id, current.TargetIQN, current.Portal)
	}
	if found {
		return nil
	}
	raw, err := json.Marshal(s)
	if err != nil {
		return fmt.Errorf("encode state of volume %s: %w", id, err)
	}
	// Written aside then renamed: a crash never leaves a half-written record.
	pending := n.statePath(id) + ".tmp"
	if err := os.WriteFile(pending, raw, 0o600); err != nil {
		return fmt.Errorf("write state of volume %s: %w", id, err)
	}
	if err := os.Rename(pending, n.statePath(id)); err != nil {
		return fmt.Errorf("write state of volume %s: %w", id, err)
	}
	return nil
}

// loadState returns the session recorded for a volume, and whether there is one.
func (n *nodeServer) loadState(id string) (session, bool, error) {
	path := n.statePath(id)
	raw, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return session{}, false, nil
	}
	if err != nil {
		return session{}, false, fmt.Errorf("read state of volume %s: %w", id, err)
	}
	var s session
	if err := json.Unmarshal(raw, &s); err != nil {
		return session{}, false, fmt.Errorf("state file %s is damaged (%v): check the sessions of the node with iscsiadm, then move the file away", path, err)
	}
	if err := checkSession(s); err != nil {
		return session{}, false, fmt.Errorf("state file %s is damaged (%v): check the sessions of the node with iscsiadm, then move the file away", path, err)
	}
	return s, true, nil
}
