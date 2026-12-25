package main

import (
	"context"
	"errors"
	"sort"
	"strings"
	"sync"
)

// walkState collects the secrets found by the walk and the folders still to enter.
type walkState struct {
	found []string
	next  []string
}

// forEachBounded runs fn for each index below n, at most listConcurrency at a time, and joins the errors.
// A cancelled context stops new calls and reports its error for the calls not started.
func forEachBounded(ctx context.Context, n int, fn func(i int) error) error {
	errs := make([]error, n)
	slots := make(chan struct{}, listConcurrency)
	var wg sync.WaitGroup
	for i := range n {
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			errs[i] = ctx.Err()
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-slots }()
			errs[i] = fn(i)
		}()
	}
	wg.Wait()
	return errors.Join(errs...)
}

// walkNames returns the full names of the secrets of the mount, sorted. It walks the folders
// level by level, eight calls at a time, at most maxPathSegments deep. The walk stops at the
// first level that takes the count over maxListEntries; the answer is then cut and marked truncated.
func (a api) walkNames(ctx context.Context) ([]string, bool, error) {
	st := &walkState{}
	pending := []string{""}
	for depth := 0; len(pending) > 0; depth++ {
		listed, err := a.listLevel(ctx, pending)
		if err != nil {
			return nil, false, err
		}
		st.next = nil
		for i, prefix := range pending {
			st.take(prefix, listed[i], depth)
		}
		if len(st.found) > maxListEntries {
			break
		}
		pending = st.next
	}
	sort.Strings(st.found)
	if len(st.found) > maxListEntries {
		return st.found[:maxListEntries], true, nil
	}
	return st.found, false, nil
}

// listLevel lists the keys under each prefix of one level, listConcurrency calls at a time.
func (a api) listLevel(ctx context.Context, prefixes []string) ([][]string, error) {
	listed := make([][]string, len(prefixes))
	err := forEachBounded(ctx, len(prefixes), func(i int) error {
		keys, err := a.bao.List(ctx, prefixes[i])
		listed[i] = keys
		return err
	})
	return listed, err
}

// take sorts the keys under prefix, found at depth folders deep: a valid secret name joins the
// found secrets, and a folder joins the next level while its own children can still be valid names.
func (st *walkState) take(prefix string, keys []string, depth int) {
	for _, key := range keys {
		if strings.HasSuffix(key, "/") {
			if depth+2 <= maxPathSegments {
				st.next = append(st.next, prefix+key)
			}
			continue
		}
		if full := prefix + key; validName(full) == nil {
			st.found = append(st.found, full)
		}
	}
}

// metadataOf reads the metadata of each named secret, listConcurrency at a time, in the order of names.
func (a api) metadataOf(ctx context.Context, names []string) ([]secretMeta, error) {
	metas := make([]secretMeta, len(names))
	err := forEachBounded(ctx, len(names), func(i int) error {
		meta, err := a.bao.Metadata(ctx, names[i])
		metas[i] = meta
		return err
	})
	return metas, err
}
