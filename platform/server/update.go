package main

import (
	"context"
	"encoding/json"
	"strings"
)

// hostGroupPatch is the body of PATCH /host-groups/{id}. The form sends only
// the fields it changed, each with its complete new value.
type hostGroupPatch struct {
	Name           *string          `json:"name"`
	TargetIQN      *string          `json:"targetIqn"`
	LunIDs         *[]string        `json:"lunIds"`
	Interfaces     *[]interfaceJSON `json:"interfaces"`
	HostInitiators *[]initiatorJSON `json:"hostInitiators"`
	Enabled        *bool            `json:"enabled"`
}

// lunPatch is the body of PATCH /luns/{id}, with the same convention. The
// ZFS-only fields (recordSize, compressionLevel) have no effect and are not read.
type lunPatch struct {
	Name          *string   `json:"name"`
	Quota         *float64  `json:"quota"`
	ProvisionType *string   `json:"provisionType"`
	DataSync      *string   `json:"dataSync"`
	HostGroupIDs  *[]string `json:"hostGroupIds"`
}

// updateHostGroup answers PATCH /host-groups/{id}: it changes the name, the
// hosts, the LUNs or the switch of one target.
func (wr *writer) updateHostGroup(ctx context.Context, id string, body json.RawMessage) (any, error) {
	var in hostGroupPatch
	if err := json.Unmarshal(body, &in); err != nil {
		return nil, badRequest("body: %v", err)
	}
	state, err := wr.state()
	if err != nil {
		return nil, err
	}
	for _, t := range state.targets {
		if hostGroupID(t.IQN) != id {
			continue
		}
		params, err := wr.hostGroupChanges(in, t, state)
		if err != nil {
			return nil, err
		}
		if len(params) > 1 {
			if err := wr.lio.apply(ctx, "update_target", params); err != nil {
				return nil, err
			}
		}
		return wr.findHostGroup(t.IQN)
	}
	return nil, notFound("host group")
}

// hostGroupChanges validates a patch against its target and returns what the
// helper must change, keyed like the helper expects.
func (wr *writer) hostGroupChanges(in hostGroupPatch, t target, state lioState) (map[string]any, error) {
	params := map[string]any{"iqn": t.IQN}
	if in.TargetIQN != nil && *in.TargetIQN != t.IQN {
		return nil, badRequest("the target IQN of a host group cannot be changed: create a new host group")
	}
	if in.Interfaces != nil {
		if err := wr.checkInterfaces(*in.Interfaces); err != nil {
			return nil, err
		}
	}
	if in.Name != nil && *in.Name != t.Alias {
		if err := checkRename(*in.Name, state.targets); err != nil {
			return nil, err
		}
		params["alias"] = *in.Name
	}
	if err := addMembership(params, in, t, state.stores); err != nil {
		return nil, err
	}
	return params, nil
}

// checkRename validates a new host group name, which no other group may hold.
func checkRename(name string, targets []target) error {
	if !groupNamePattern.MatchString(name) {
		return badRequest("name: 1 to 63 letters, digits, spaces, '_', '.' or '-', starting with a letter or digit")
	}
	for _, t := range targets {
		if t.Alias == name {
			return conflict("a host group named %q already exists", name)
		}
	}
	return nil
}

// addMembership adds to params the hosts, LUNs and switch a patch asks for,
// and refuses whatever would cut off a host that is connected.
func addMembership(params map[string]any, in hostGroupPatch, t target, stores []backstore) error {
	active := activeHosts(t)
	if in.HostInitiators != nil {
		hosts, err := initiatorParams(t.IQN, *in.HostInitiators)
		if err != nil {
			return err
		}
		for _, iqn := range active {
			if !listsHost(hosts, iqn) {
				return conflict("host %s is connected: disconnect it before removing it", iqn)
			}
		}
		params["initiators"] = hosts
	}
	if in.LunIDs != nil {
		names, err := backstoreNames(*in.LunIDs, stores)
		if err != nil {
			return err
		}
		for _, name := range t.Backstores {
			if !contains(names, name) && len(active) > 0 {
				return conflict("LUN %q is in use by %s: disconnect it first", name, strings.Join(active, ", "))
			}
		}
		params["backstores"] = names
	}
	if in.Enabled != nil && *in.Enabled != t.Enabled {
		if !*in.Enabled && len(active) > 0 {
			return conflict("host group %q is in use by %s: disconnect it first", t.Alias, strings.Join(active, ", "))
		}
		params["enabled"] = *in.Enabled
	}
	return nil
}

// listsHost reports whether a validated host list allows the given IQN.
func listsHost(hosts []map[string]string, iqn string) bool {
	for _, host := range hosts {
		if host["iqn"] == iqn {
			return true
		}
	}
	return false
}

// updateLUN answers PATCH /luns/{id}: it changes the host groups that export
// a LUN. Size, provisioning and sync are fixed when the LUN is created.
func (wr *writer) updateLUN(ctx context.Context, id string, body json.RawMessage) (any, error) {
	var in lunPatch
	if err := json.Unmarshal(body, &in); err != nil {
		return nil, badRequest("body: %v", err)
	}
	state, err := wr.state()
	if err != nil {
		return nil, err
	}
	for _, b := range state.stores {
		if b.Serial != id {
			continue
		}
		if err := checkFixedLUNFields(in, toLUN(b, state.targets, wr.read.poolID)); err != nil {
			return nil, err
		}
		if in.HostGroupIDs != nil {
			iqns, err := lunTargets(*in.HostGroupIDs, b.Name, state.targets)
			if err != nil {
				return nil, err
			}
			if err := wr.lio.apply(ctx, "update_lun", map[string]any{"name": b.Name, "targets": iqns}); err != nil {
				return nil, err
			}
		}
		return wr.findLUN(b.Name)
	}
	return nil, notFound("LUN")
}

// checkFixedLUNFields refuses a patch that changes what is set for good when
// a LUN is created.
func checkFixedLUNFields(in lunPatch, current lunJSON) error {
	switch {
	case in.Name != nil && *in.Name != current.Name:
		return badRequest("a LUN cannot be renamed")
	case in.Quota != nil && *in.Quota != current.Quota:
		return badRequest("the size of a LUN cannot be changed")
	case in.ProvisionType != nil && *in.ProvisionType != current.ProvisionType:
		return badRequest("the provisioning type of a LUN cannot be changed")
	case in.DataSync != nil && *in.DataSync != current.DataSync:
		return badRequest("the sync mode of a LUN cannot be changed")
	}
	return nil
}

// lunTargets resolves the host groups that must export a LUN, and refuses to
// withdraw it from a group whose hosts are connected.
func lunTargets(ids []string, name string, targets []target) ([]string, error) {
	iqns, err := targetIQNs(ids, targets)
	if err != nil {
		return nil, err
	}
	for _, t := range targets {
		hosts := activeHosts(t)
		if contains(t.Backstores, name) && !contains(iqns, t.IQN) && len(hosts) > 0 {
			return nil, conflict("LUN %q is in use by %s: disconnect it first", name, strings.Join(hosts, ", "))
		}
	}
	return iqns, nil
}
