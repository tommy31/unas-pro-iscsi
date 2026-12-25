#!/usr/bin/python3
"""Apply one change to the LIO iSCSI target through rtslib, then save it.

Reads one JSON document on stdin: {"op": "<operation>", "params": {...}}.
Exits 0 on success. On failure, prints the traceback on stderr and exits 1; an
object created by the failed call is removed first, so LIO stays as it was.
"""
import json
import os
import sys
import traceback

from rtslib_fb import (
    LUN,
    TPG,
    FabricModule,
    FileIOStorageObject,
    MappedLUN,
    NetworkPortal,
    NodeACL,
    RTSLibError,
    RTSRoot,
    Target,
)

# Every target listens on all addresses: the NAS gets its address by DHCP
# after LIO is restored at boot, so a portal bound to it could not open.
PORTAL_ADDRESS = "0.0.0.0"
PORTAL_PORT = 3260

# Directory of the configuration file that rtslib restores at boot.
SAVE_DIR = "/etc/rtslib-fb-target"


def _portal_group(iqn):
    """Return the first portal group of an existing target."""
    return TPG(Target(FabricModule("iscsi"), iqn, mode="lookup"), 1, mode="lookup")


def _export(portal_group, storage):
    """Export a storage object on a portal group, for every host it allows."""
    lun = LUN(portal_group, storage_object=storage)
    for acl in portal_group.node_acls:
        MappedLUN(acl, lun.lun, lun)


def _remove_storage(storage):
    """Stop exporting a storage object everywhere, then remove it from LIO."""
    for lun in list(storage.attached_luns):
        lun.delete()
    storage.delete()


def create_lun(params):
    """Create a storage object on an existing image file and export it on the given targets.

    Returns the function that removes it again.
    """
    portal_groups = [_portal_group(iqn) for iqn in params["targets"]]
    storage = FileIOStorageObject(
        params["name"], dev=params["file"], size=params["size"], write_back=params["write_back"]
    )
    try:
        for portal_group in portal_groups:
            _export(portal_group, storage)
    except Exception:
        _remove_storage(storage)
        raise
    return lambda: _remove_storage(storage)


def delete_lun(params):
    """Remove a storage object and its exports. The image file is left in place."""
    _remove_storage(FileIOStorageObject(params["name"]))


def create_target(params):
    """Create a target with its portal, allowed hosts and exported storage objects.

    Returns the function that removes it again.
    """
    storages = [FileIOStorageObject(name) for name in params["backstores"]]
    target = Target(FabricModule("iscsi"), params["iqn"], mode="create")
    try:
        portal_group = TPG(target, 1, mode="create")
        # Hosts are filtered by their IQN only: no CHAP, no access for unknown hosts.
        portal_group.set_attribute("authentication", "0")
        portal_group.set_attribute("generate_node_acls", "0")
        portal_group.set_parameter("TargetAlias", params["alias"])
        NetworkPortal(portal_group, PORTAL_ADDRESS, PORTAL_PORT, mode="create")
        for host in params["initiators"]:
            acl = NodeACL(portal_group, host["iqn"], mode="create")
            if host["tag"]:
                acl.tag = host["tag"]
        for storage in storages:
            _export(portal_group, storage)
        portal_group.enable = params["enabled"]
    except Exception:
        target.delete()
        raise
    return target.delete


def delete_target(params):
    """Remove a target with its portal, allowed hosts and exports. Storage objects stay."""
    Target(FabricModule("iscsi"), params["iqn"], mode="lookup").delete()


def _set_initiators(portal_group, hosts):
    """Make a portal group allow exactly the given hosts, each seeing every exported LUN."""
    wanted = {host["iqn"]: host["tag"] for host in hosts}
    current = {acl.node_wwn: acl for acl in portal_group.node_acls}
    for iqn, acl in current.items():
        if iqn not in wanted:
            acl.delete()
    for iqn, tag in wanted.items():
        acl = current.get(iqn)
        if acl is None:
            acl = NodeACL(portal_group, iqn, mode="create")
            if portal_group.get_attribute("authentication") == "1":
                # A host added to a group that requires CHAP must log in with the same credentials.
                acl.chap_userid = portal_group.chap_userid
                acl.chap_password = portal_group.chap_password
            for lun in portal_group.luns:
                MappedLUN(acl, lun.lun, lun)
        if tag and acl.tag != tag:
            acl.tag = tag


def _set_exports(portal_group, names):
    """Make a portal group export exactly the named storage objects."""
    current = {lun.storage_object.name: lun for lun in portal_group.luns}
    for name, lun in current.items():
        if name not in names:
            lun.delete()
    for name in names:
        if name not in current:
            _export(portal_group, FileIOStorageObject(name))


def update_target(params):
    """Change the parts of a target that are given: alias, allowed hosts, exports, enable switch.

    Hosts are set before exports, so that a new host and a new LUN are mapped once.
    """
    portal_group = _portal_group(params["iqn"])
    if "alias" in params:
        portal_group.set_parameter("TargetAlias", params["alias"])
    if "initiators" in params:
        _set_initiators(portal_group, params["initiators"])
    if "backstores" in params:
        _set_exports(portal_group, params["backstores"])
    if "enabled" in params:
        portal_group.enable = params["enabled"]


def update_lun(params):
    """Make exactly the given targets export a storage object."""
    storage = FileIOStorageObject(params["name"])
    exported = {lun.parent_tpg.parent_target.wwn: lun for lun in storage.attached_luns}
    for iqn, lun in exported.items():
        if iqn not in params["targets"]:
            lun.delete()
    for iqn in params["targets"]:
        if iqn not in exported:
            _export(_portal_group(iqn), storage)


def _set_credentials(portal_group, userid, password):
    """Set the same CHAP credentials on a portal group and on every host it allows.

    LIO checks the credentials of each host. The portal group keeps a copy, read
    back when a host is added later.
    """
    for holder in [portal_group, *portal_group.node_acls]:
        holder.chap_userid = userid
        holder.chap_password = password


def set_chap(params):
    """Require CHAP from every host of a target, or stop requiring it.

    The credentials are in place before CHAP is required, and removed after it
    stops being required: no host is asked for credentials the target lacks.
    """
    portal_group = _portal_group(params["iqn"])
    if params["enabled"]:
        _set_credentials(portal_group, params["userid"], params["password"])
        portal_group.set_attribute("authentication", "1")
    else:
        portal_group.set_attribute("authentication", "0")
        _set_credentials(portal_group, "", "")


OPERATIONS = {
    "create_lun": create_lun,
    "delete_lun": delete_lun,
    "update_lun": update_lun,
    "create_target": create_target,
    "delete_target": delete_target,
    "update_target": update_target,
    "set_chap": set_chap,
}


def _check_can_save():
    """Refuse to change LIO when the change could not be saved afterwards."""
    if not os.access(SAVE_DIR, os.W_OK | os.X_OK):
        raise OSError("cannot write in %s: the change would be lost at the next restart" % SAVE_DIR)


def main(stream):
    """Run the operation described on stream, then save the LIO configuration.

    A creation that cannot be saved is removed again, so that the running
    configuration never differs from the saved one.
    """
    request = json.load(stream)
    operation = OPERATIONS.get(request.get("op"))
    if operation is None:
        raise ValueError("unknown operation %r" % request.get("op"))
    _check_can_save()
    undo = operation(request["params"])
    try:
        RTSRoot().save_to_file()
    except Exception:
        if undo is not None:
            undo()
        raise


if __name__ == "__main__":
    try:
        main(sys.stdin)
    except (RTSLibError, KeyError, ValueError, OSError):
        traceback.print_exc()
        sys.exit(1)
