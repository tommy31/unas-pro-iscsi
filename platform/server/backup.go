package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	backupTasksRoute   = apiPrefix + "ext/backup-tasks"
	backupTaskRoute    = backupTasksRoute + "/{id}"
	backupSharesRoute  = apiPrefix + "ext/backup-destinations"
	backupTasksFile    = ".backup-tasks.json"
	backupSidecarExt   = ".json"
	backupPartialExt   = ".partial"
	maxBackupTasks     = 50
	maxFolderDepth     = 4
	backupSuccessful   = "successful"
	backupFailed       = "failed"
	backupCancelled    = "cancelled"
	shareDataDir       = ".data"
	backupDirMode      = 0o770
	backupFileMode     = 0o660
	backupCopyDeadline = 24 * time.Hour
)

var (
	backupNamePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 _.-]{0,62}$`)
	backupIDPattern   = regexp.MustCompile(`^[0-9a-f]{16}$`)
	backupCopyPattern = regexp.MustCompile(`^[0-9]{8}T[0-9]{6}Z\.img$`)
)

// backupRun is how the last run of a task ended. Slot is the instant of the
// schedule it answered, zero for a run asked by hand.
type backupRun struct {
	At    time.Time `json:"at"`
	State string    `json:"state"`
	Error string    `json:"error"`
	Copy  string    `json:"copy"`
	Slot  time.Time `json:"slot"`
}

// backupTask copies a LUN, as it is when the task runs, to a folder of a
// Drive shared drive, by hand or on a schedule, and keeps the last copies.
type backupTask struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	LunID   string `json:"lunId"`
	Share   string `json:"share"`
	Folder  string `json:"folder"`
	Enabled bool   `json:"enabled"`
	schedule
	Since time.Time  `json:"since"`
	Last  *backupRun `json:"last,omitempty"`
}

// backupProgress is how far the copy in progress is.
type backupProgress struct {
	StartedAt   time.Time `json:"startedAt"`
	CopiedBytes int64     `json:"copiedBytes"`
	TotalBytes  int64     `json:"totalBytes"`
}

// backupTaskJSON is one task as the page reads it.
type backupTaskJSON struct {
	backupTask
	LunName string          `json:"lunName"`
	Next    *time.Time      `json:"next,omitempty"`
	Running *backupProgress `json:"running,omitempty"`
}

// backupSidecar describes one copy next to it: what a restore needs to make
// a LUN of the image again.
type backupSidecar struct {
	LunName    string    `json:"lunName"`
	LunID      string    `json:"lunId"`
	SizeBytes  int64     `json:"sizeBytes"`
	WriteCache bool      `json:"writeCache"`
	TakenAt    time.Time `json:"takenAt"`
	Task       string    `json:"task"`
}

// backupJob is the copy in progress: one at a time, for the whole service.
type backupJob struct {
	task    string
	started time.Time
	total   int64
	copied  atomic.Int64
	cancel  context.CancelFunc
}

// backups runs the backup tasks. The tasks file and the job in progress are
// guarded by the lock of the writer; a copy runs without it.
type backups struct {
	wr        *writer
	sharesDir string
	ctx       context.Context
	job       *backupJob
	jobs      sync.WaitGroup
	copy      func(ctx context.Context, src, dst string, copied *atomic.Int64) error
}

// routes registers the calls of the backup page.
func (b *backups) routes(mux *http.ServeMux) {
	wr := b.wr
	mux.HandleFunc("GET "+backupSharesRoute, b.locked(b.listShares))
	mux.HandleFunc("GET "+backupTasksRoute, b.locked(b.listTasks))
	mux.HandleFunc("POST "+backupTasksRoute, wr.handle(b.createTask))
	mux.HandleFunc("PATCH "+backupTaskRoute, wr.handle(b.updateTask))
	mux.HandleFunc("DELETE "+backupTaskRoute, wr.handle(b.deleteTask))
	mux.HandleFunc("POST "+backupTaskRoute+"/run", wr.handle(b.runTask))
	mux.HandleFunc("POST "+backupTaskRoute+"/cancel", wr.handle(b.cancelTask))
}

// locked answers a read with the lock of the writer held.
func (b *backups) locked(read func() (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		b.wr.mu.Lock()
		defer b.wr.mu.Unlock()
		result, err := read()
		if err != nil {
			respondError(w, req, err)
			return
		}
		writeJSON(w, http.StatusOK, result)
	}
}

// tasksPath returns the file that holds the backup tasks.
func (b *backups) tasksPath() string {
	return filepath.Join(b.wr.lunDir, snapshotDir, backupTasksFile)
}

// loadTasks reads the backup tasks, by identifier. Without a file, there is none.
func (b *backups) loadTasks() (map[string]backupTask, error) {
	tasks := map[string]backupTask{}
	raw, err := os.ReadFile(b.tasksPath())
	if errors.Is(err, os.ErrNotExist) {
		return tasks, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read the backup tasks: %w", err)
	}
	if err := json.Unmarshal(raw, &tasks); err != nil {
		return nil, fmt.Errorf("backup tasks in %s: %w", b.tasksPath(), err)
	}
	return tasks, nil
}

// saveTasks replaces the tasks file in one step: a crash leaves the old file
// or the new one, never half of one.
func (b *backups) saveTasks(tasks map[string]backupTask) error {
	path := b.tasksPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("snapshot directory: %w", err)
	}
	raw, err := json.MarshalIndent(tasks, "", "  ")
	if err != nil {
		return fmt.Errorf("encode the backup tasks: %w", err)
	}
	if err := os.WriteFile(path+".new", raw, 0o600); err != nil {
		return fmt.Errorf("write the backup tasks: %w", err)
	}
	if err := os.Rename(path+".new", path); err != nil {
		return fmt.Errorf("replace the backup tasks: %w", err)
	}
	return nil
}

// shares lists the Drive shared drives: the directories that hold files.
func (b *backups) shares() ([]string, error) {
	entries, err := os.ReadDir(b.sharesDir)
	if err != nil {
		return nil, fmt.Errorf("list the shared drives: %w", err)
	}
	names := []string{}
	for _, e := range entries {
		if !e.IsDir() || !s3SharePattern.MatchString(e.Name()) {
			continue
		}
		if info, err := os.Stat(filepath.Join(b.sharesDir, e.Name(), shareDataDir)); err == nil && info.IsDir() {
			names = append(names, e.Name())
		}
	}
	return names, nil
}

// listShares answers GET /ext/backup-destinations.
func (b *backups) listShares() (any, error) {
	names, err := b.shares()
	if err != nil {
		return nil, err
	}
	return map[string][]string{"shares": names}, nil
}

// describe returns a task as the page reads it.
func (b *backups) describe(t backupTask, stores []backstore) backupTaskJSON {
	doc := backupTaskJSON{backupTask: t}
	for _, s := range stores {
		if s.Serial == t.LunID {
			doc.LunName = s.Name
		}
	}
	if t.Enabled {
		next := t.next(b.wr.now())
		doc.Next = &next
	}
	if job := b.job; job != nil && job.task == t.ID {
		doc.Running = &backupProgress{StartedAt: job.started, CopiedBytes: job.copied.Load(), TotalBytes: job.total}
	}
	return doc
}

// listTasks answers GET /ext/backup-tasks, oldest task first.
func (b *backups) listTasks() (any, error) {
	tasks, err := b.loadTasks()
	if err != nil {
		return nil, err
	}
	stores, err := b.wr.read.lio.backstores()
	if err != nil {
		return nil, err
	}
	list := []backupTaskJSON{}
	for _, t := range tasks {
		list = append(list, b.describe(t, stores))
	}
	sort.Slice(list, func(i, j int) bool {
		return list[i].Since.Before(list[j].Since) || (list[i].Since.Equal(list[j].Since) && list[i].ID < list[j].ID)
	})
	return map[string][]backupTaskJSON{"tasks": list}, nil
}

// checkTask refuses a task the service could not run.
func (b *backups) checkTask(t backupTask) error {
	if !backupNamePattern.MatchString(t.Name) {
		return badRequest("name: 1 to 63 letters, digits, spaces, '_', '.' or '-', starting with a letter or digit")
	}
	parts := strings.Split(t.Folder, "/")
	if len(parts) > maxFolderDepth {
		return badRequest("folder: %d levels at most", maxFolderDepth)
	}
	for _, part := range parts {
		if !lunNamePattern.MatchString(part) {
			return badRequest("folder: each level is 1 to 63 letters, digits, '_', '.' or '-', starting with a letter or digit")
		}
	}
	if err := t.schedule.check(); err != nil {
		return err
	}
	if _, err := b.wr.lunInDir(t.LunID); err != nil {
		return err
	}
	names, err := b.shares()
	if err != nil {
		return err
	}
	if !contains(names, t.Share) {
		return badRequest("share: no shared drive named %q", t.Share)
	}
	return nil
}

// newBackupID returns a random task identifier.
func newBackupID() (string, error) {
	raw := make([]byte, 8)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("task identifier: %w", err)
	}
	return hex.EncodeToString(raw), nil
}

// createTask answers POST /ext/backup-tasks.
func (b *backups) createTask(_ context.Context, _ string, body json.RawMessage) (any, error) {
	var in backupTask
	if err := json.Unmarshal(body, &in); err != nil {
		return nil, badRequest("body: %v", err)
	}
	if err := b.checkTask(in); err != nil {
		return nil, err
	}
	tasks, err := b.loadTasks()
	if err != nil {
		return nil, err
	}
	if len(tasks) >= maxBackupTasks {
		return nil, conflict("%d backup tasks at most", maxBackupTasks)
	}
	id, err := newBackupID()
	if err != nil {
		return nil, err
	}
	in.ID, in.Since, in.Last = id, b.wr.now(), nil
	tasks[id] = in
	if err := b.saveTasks(tasks); err != nil {
		return nil, err
	}
	return b.answer(in)
}

// answer describes one task after a change.
func (b *backups) answer(t backupTask) (any, error) {
	stores, err := b.wr.read.lio.backstores()
	if err != nil {
		return nil, err
	}
	return b.describe(t, stores), nil
}

// task returns one stored task, with all of them.
func (b *backups) task(id string) (backupTask, map[string]backupTask, error) {
	if !backupIDPattern.MatchString(id) {
		return backupTask{}, nil, notFound("backup task")
	}
	tasks, err := b.loadTasks()
	if err != nil {
		return backupTask{}, nil, err
	}
	t, found := tasks[id]
	if !found {
		return backupTask{}, nil, notFound("backup task")
	}
	return t, tasks, nil
}

// updateTask answers PATCH /ext/backup-tasks/{id}: the whole task is given
// again. The copies already made stay where they are.
func (b *backups) updateTask(_ context.Context, id string, body json.RawMessage) (any, error) {
	current, tasks, err := b.task(id)
	if err != nil {
		return nil, err
	}
	if b.job != nil && b.job.task == id {
		return nil, conflict("backup task %q is running: cancel it first", current.Name)
	}
	var in backupTask
	if err := json.Unmarshal(body, &in); err != nil {
		return nil, badRequest("body: %v", err)
	}
	if err := b.checkTask(in); err != nil {
		return nil, err
	}
	in.ID, in.Since, in.Last = id, b.wr.now(), current.Last
	tasks[id] = in
	if err := b.saveTasks(tasks); err != nil {
		return nil, err
	}
	return b.answer(in)
}

// deleteTask answers DELETE /ext/backup-tasks/{id}: the task is forgotten,
// its copies stay in the shared drive.
func (b *backups) deleteTask(_ context.Context, id string, _ json.RawMessage) (any, error) {
	current, tasks, err := b.task(id)
	if err != nil {
		return nil, err
	}
	if b.job != nil && b.job.task == id {
		return nil, conflict("backup task %q is running: cancel it first", current.Name)
	}
	delete(tasks, id)
	if err := b.saveTasks(tasks); err != nil {
		return nil, err
	}
	return struct{}{}, nil
}

// runTask answers POST /ext/backup-tasks/{id}/run: the copy starts and the
// answer does not wait for it.
func (b *backups) runTask(_ context.Context, id string, _ json.RawMessage) (any, error) {
	t, _, err := b.task(id)
	if err != nil {
		return nil, err
	}
	if err := b.start(t, time.Time{}); err != nil {
		return nil, err
	}
	return b.answer(t)
}

// cancelTask answers POST /ext/backup-tasks/{id}/cancel: the copy in progress
// stops and leaves no file.
func (b *backups) cancelTask(_ context.Context, id string, _ json.RawMessage) (any, error) {
	t, _, err := b.task(id)
	if err != nil {
		return nil, err
	}
	if b.job == nil || b.job.task != id {
		return nil, conflict("backup task %q is not running", t.Name)
	}
	b.job.cancel()
	return b.answer(t)
}

// record keeps how a run ended. A task deleted or replaced meanwhile keeps nothing.
func (b *backups) record(id string, run backupRun) {
	b.wr.mu.Lock()
	defer b.wr.mu.Unlock()
	b.job = nil
	tasks, err := b.loadTasks()
	if err == nil {
		if t, found := tasks[id]; found {
			if run.Slot.IsZero() && t.Last != nil {
				run.Slot = t.Last.Slot // a run by hand answers no instant of the schedule
			}
			t.Last = &run
			tasks[id] = t
			err = b.saveTasks(tasks)
		}
	}
	if err != nil {
		log.Printf("ERROR result of backup task %s not kept: %v", id, err)
	}
}

// runDue starts the tasks whose schedule named an instant since they were
// set, one at a time, until ctx is cancelled. An instant missed while the
// service was stopped is caught up once.
func (b *backups) runDue(ctx context.Context, every time.Duration) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := b.startDue(); err != nil {
				log.Printf("ERROR scheduled backups: %v", err)
			}
		}
	}
}

// startDue starts the first task that is due, when no copy is in progress.
// A task that cannot start keeps the failure as its last run: it is tried
// again at the next instant of its schedule only.
func (b *backups) startDue() error {
	b.wr.mu.Lock()
	defer b.wr.mu.Unlock()
	if b.job != nil {
		return nil
	}
	tasks, err := b.loadTasks()
	if err != nil {
		return err
	}
	ids := make([]string, 0, len(tasks))
	for id := range tasks {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	now := b.wr.now()
	for _, id := range ids {
		t := tasks[id]
		slot := t.previous(now)
		if !t.Enabled || !slot.After(t.Since) || (t.Last != nil && !t.Last.Slot.Before(slot)) {
			continue
		}
		if err := b.start(t, slot); err != nil {
			log.Printf("ERROR scheduled backup %q: %v", t.Name, err)
			t.Last = &backupRun{At: now, State: backupFailed, Error: err.Error(), Slot: slot}
			tasks[id] = t
			return b.saveTasks(tasks)
		}
		return nil
	}
	return nil
}
