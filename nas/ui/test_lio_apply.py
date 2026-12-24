"""Unit tests of lio_apply, run against a recording stand-in for rtslib_fb.

The stand-in holds one existing target, "iqn.t:a", which allows the host
"iqn.old:host" and exports the storage object "old".
"""
import io
import json
import sys
import tempfile
import types
import unittest

CALLS = []
FAIL_ON = set()
TARGETS = {}
STORAGES = {}


class FakeError(Exception):
    """Stand-in for RTSLibError."""


def _record(name):
    """Log one rtslib call and fail if the test asked this call to fail."""
    CALLS.append(name)
    if name in FAIL_ON:
        raise FakeError(name)


class FakeACL:
    """Stand-in for NodeACL: records its creation, tag and deletion."""

    def __init__(self, portal_group, iqn, mode=None):
        _record("acl %s" % iqn)
        self.node_wwn = iqn
        self._tag = None
        portal_group.acls.append(self)

    def __setattr__(self, key, value):
        if key.startswith("chap_"):
            _record("%s %s=%s" % (key, self.node_wwn, value))
        object.__setattr__(self, key, value)

    @property
    def tag(self):
        """Return the tag last set on this host."""
        return self._tag

    @tag.setter
    def tag(self, value):
        """Record the new tag of this host."""
        _record("tag %s=%s" % (self.node_wwn, value))
        self._tag = value

    def delete(self):
        """Record the removal of this host."""
        _record("delete acl %s" % self.node_wwn)


class FakeLUN:
    """Stand-in for LUN: records its creation and deletion."""

    def __init__(self, portal_group, storage_object=None):
        _record("lun %s on %s" % (storage_object.name, portal_group.parent_target.wwn))
        self.lun = len(portal_group.exports)
        self.storage_object = storage_object
        self.parent_tpg = portal_group
        portal_group.exports.append(self)
        storage_object.attached_luns.append(self)

    def delete(self):
        """Record the end of this export."""
        _record("unexport %s from %s" % (self.storage_object.name, self.parent_tpg.parent_target.wwn))


class FakeMappedLUN:
    """Stand-in for MappedLUN: records the mapping of a LUN for a host."""

    def __init__(self, acl, index, lun):
        _record("map %s for %s" % (lun.storage_object.name, acl.node_wwn))


class FakeStorage:
    """Stand-in for FileIOStorageObject: lookup without dev, creation with it."""

    def __new__(cls, name, dev=None, size=None, write_back=None):
        _record("storage %s" % name if dev else "lookup storage %s" % name)
        if dev is None and name in STORAGES:
            return STORAGES[name]
        storage = object.__new__(cls)
        storage.name = name
        storage.attached_luns = []
        STORAGES[name] = storage
        return storage

    def delete(self):
        """Record the removal of this storage object."""
        _record("delete storage %s" % self.name)


class FakeTPG:
    """Stand-in for TPG: holds hosts and exports, records attributes and the enable switch."""

    def __init__(self, target, tag, mode=None):
        self.parent_target = target
        self.acls = target.acls
        self.exports = target.exports

    node_acls = property(lambda self: iter(self.acls))
    luns = property(lambda self: iter(self.exports))

    def set_attribute(self, key, value):
        """Record one attribute of the portal group and keep it for get_attribute."""
        _record("attribute %s=%s" % (key, value))
        self.parent_target.attributes[key] = value

    def get_attribute(self, key):
        """Return an attribute of the portal group, CHAP being off until it is set."""
        return self.parent_target.attributes.get(key, "0")

    def set_parameter(self, key, value):
        """Record one parameter of the portal group."""
        _record("parameter %s=%s" % (key, value))

    def __setattr__(self, key, value):
        if key == "enable":
            _record("enable %s" % value)
        if key.startswith("chap_"):
            _record("%s group=%s" % (key, value))
            self.parent_target.attributes[key] = value
            return
        object.__setattr__(self, key, value)

    def __getattr__(self, key):
        """Return the CHAP credentials kept by the target, as rtslib reads them back from LIO."""
        if key.startswith("chap_"):
            return self.parent_target.attributes[key]
        raise AttributeError(key)


class FakeTarget:
    """Stand-in for Target: one object per IQN, records creation, lookup and deletion."""

    def __new__(cls, fabric, iqn, mode=None):
        _record("%s target %s" % (mode, iqn))
        if iqn in TARGETS:
            return TARGETS[iqn]
        target = object.__new__(cls)
        target.wwn, target.acls, target.exports, target.attributes = iqn, [], [], {}
        TARGETS[iqn] = target
        return target

    def delete(self):
        """Record the removal of this target."""
        _record("delete target %s" % self.wwn)


class FakeRoot:
    """Stand-in for RTSRoot: records the save of the configuration."""

    def save_to_file(self):
        """Record the save."""
        _record("save")


def _portal(portal_group, address, port, mode=None):
    """Stand-in for NetworkPortal: records the portal address."""
    _record("portal %s:%d" % (address, port))


sys.modules["rtslib_fb"] = types.SimpleNamespace(
    LUN=FakeLUN, TPG=FakeTPG, FabricModule=lambda name: name, FileIOStorageObject=FakeStorage,
    MappedLUN=FakeMappedLUN, NetworkPortal=_portal, NodeACL=FakeACL, RTSLibError=FakeError,
    RTSRoot=FakeRoot, Target=FakeTarget,
)
import lio_apply  # noqa: E402  (must follow the stand-in registration)

LUN_PARAMS = {"name": "vm1", "file": "/mnt/iscsi/vm1.img", "size": 1000, "write_back": False, "targets": ["iqn.t:a"]}
TARGET_PARAMS = {
    "iqn": "iqn.t:new", "alias": "VM hosts", "enabled": True, "backstores": ["old"],
    "initiators": [{"iqn": "iqn.h:1", "tag": "linux"}, {"iqn": "iqn.h:2", "tag": ""}],
}


def run(op, params):
    """Run one operation through main, as the service does."""
    lio_apply.main(io.StringIO(json.dumps({"op": op, "params": params})))


class LioApplyTest(unittest.TestCase):
    """Order of the rtslib calls for each operation, and clean-up on failure."""

    def setUp(self):
        """Rebuild the existing target, forget past calls, and save in a writable place."""
        FAIL_ON.clear()
        TARGETS.clear()
        STORAGES.clear()
        group = FakeTPG(FakeTarget("iscsi", "iqn.t:a"), 1)
        FakeACL(group, "iqn.old:host")
        FakeLUN(group, storage_object=FakeStorage("old", dev="/mnt/iscsi/old.img"))
        CALLS.clear()
        lio_apply.SAVE_DIR = tempfile.gettempdir()

    def test_nothing_changes_when_the_configuration_cannot_be_saved(self):
        """A change is refused before it starts if its result could not be saved."""
        lio_apply.SAVE_DIR = "/nonexistent/rtslib"
        with self.assertRaises(OSError):
            run("create_lun", LUN_PARAMS)
        self.assertEqual(CALLS, [])

    def test_creations_are_undone_when_the_save_fails(self):
        """A LUN or target that was created but not saved is removed again."""
        FAIL_ON.add("save")
        with self.assertRaises(FakeError):
            run("create_lun", LUN_PARAMS)
        self.assertEqual(CALLS[-3:], ["save", "unexport vm1 from iqn.t:a", "delete storage vm1"])
        CALLS.clear()
        with self.assertRaises(FakeError):
            run("create_target", TARGET_PARAMS)
        self.assertEqual(CALLS[-2:], ["save", "delete target iqn.t:new"])
        CALLS.clear()
        with self.assertRaises(FakeError):
            run("delete_target", {"iqn": "iqn.t:a"})
        self.assertEqual(CALLS[-1], "save")

    def test_create_lun_exports_for_every_allowed_host(self):
        """A new LUN is created after its targets are found, then mapped and saved."""
        run("create_lun", LUN_PARAMS)
        self.assertEqual(CALLS, [
            "lookup target iqn.t:a", "storage vm1", "lun vm1 on iqn.t:a", "map vm1 for iqn.old:host", "save",
        ])

    def test_create_lun_on_unknown_target_creates_nothing(self):
        """A missing target is detected before the storage object exists."""
        FAIL_ON.add("lookup target iqn.t:a")
        with self.assertRaises(FakeError):
            run("create_lun", LUN_PARAMS)
        self.assertEqual(CALLS, ["lookup target iqn.t:a"])

    def test_create_lun_is_undone_when_export_fails(self):
        """A LUN that cannot be mapped is removed and nothing is saved."""
        FAIL_ON.add("map vm1 for iqn.old:host")
        with self.assertRaises(FakeError):
            run("create_lun", LUN_PARAMS)
        self.assertEqual(CALLS[-2:], ["unexport vm1 from iqn.t:a", "delete storage vm1"])

    def test_delete_lun_stops_its_exports_then_removes_it(self):
        """Deleting a LUN ends its exports, removes its storage object, then saves."""
        run("delete_lun", {"name": "old"})
        self.assertEqual(CALLS, ["lookup storage old", "unexport old from iqn.t:a", "delete storage old", "save"])

    def test_create_target_builds_everything_then_enables(self):
        """A new target is open only once portal, hosts and LUNs are in place."""
        run("create_target", TARGET_PARAMS)
        self.assertEqual(CALLS, [
            "lookup storage old", "create target iqn.t:new",
            "attribute authentication=0", "attribute generate_node_acls=0",
            "parameter TargetAlias=VM hosts", "portal 0.0.0.0:3260",
            "acl iqn.h:1", "tag iqn.h:1=linux", "acl iqn.h:2",
            "lun old on iqn.t:new", "map old for iqn.h:1", "map old for iqn.h:2",
            "enable True", "save",
        ])

    def test_create_target_is_undone_when_a_step_fails(self):
        """A target that cannot be completed is deleted and nothing is saved."""
        FAIL_ON.add("acl iqn.h:2")
        with self.assertRaises(FakeError):
            run("create_target", TARGET_PARAMS)
        self.assertEqual(CALLS[-1], "delete target iqn.t:new")

    def test_delete_target_removes_it_and_saves(self):
        """Deleting a target looks it up, deletes it, then saves."""
        run("delete_target", {"iqn": "iqn.t:a"})
        self.assertEqual(CALLS, ["lookup target iqn.t:a", "delete target iqn.t:a", "save"])

    def test_update_target_adds_a_host_and_a_lun_mapped_once(self):
        """A host and a LUN added together are each mapped exactly once."""
        FakeStorage("vm1", dev="/mnt/iscsi/vm1.img")
        CALLS.clear()
        run("update_target", {
            "iqn": "iqn.t:a", "alias": "Lab", "enabled": False, "backstores": ["old", "vm1"],
            "initiators": [{"iqn": "iqn.old:host", "tag": "linux"}, {"iqn": "iqn.h:new", "tag": ""}],
        })
        self.assertEqual(CALLS, [
            "lookup target iqn.t:a", "parameter TargetAlias=Lab",
            "tag iqn.old:host=linux", "acl iqn.h:new", "map old for iqn.h:new",
            "lookup storage vm1", "lun vm1 on iqn.t:a", "map vm1 for iqn.old:host", "map vm1 for iqn.h:new",
            "enable False", "save",
        ])

    def test_update_target_removes_hosts_and_luns_left_out(self):
        """A host or LUN absent from the wanted list is removed; absent keys change nothing."""
        run("update_target", {"iqn": "iqn.t:a", "initiators": [], "backstores": []})
        self.assertEqual(CALLS, ["lookup target iqn.t:a", "delete acl iqn.old:host", "unexport old from iqn.t:a", "save"])
        CALLS.clear()
        run("update_target", {"iqn": "iqn.t:a"})
        self.assertEqual(CALLS, ["lookup target iqn.t:a", "save"])

    def test_update_lun_moves_it_between_targets(self):
        """A LUN is exported on the wanted targets only."""
        FakeTarget("iscsi", "iqn.t:b")
        CALLS.clear()
        run("update_lun", {"name": "old", "targets": ["iqn.t:b"]})
        self.assertEqual(CALLS, [
            "lookup storage old", "unexport old from iqn.t:a", "lookup target iqn.t:b", "lun old on iqn.t:b", "save",
        ])
        CALLS.clear()
        run("update_lun", {"name": "old", "targets": ["iqn.t:a", "iqn.t:b"]})
        self.assertEqual(CALLS, ["lookup storage old", "save"])

    def test_set_chap_stores_credentials_before_requiring_them(self):
        """Group and hosts hold the credentials before the target asks for them."""
        run("set_chap", {"iqn": "iqn.t:a", "enabled": True, "userid": "kube", "password": "s3cret-s3cret"})
        self.assertEqual(CALLS, [
            "lookup target iqn.t:a",
            "chap_userid group=kube", "chap_password group=s3cret-s3cret",
            "chap_userid iqn.old:host=kube", "chap_password iqn.old:host=s3cret-s3cret",
            "attribute authentication=1", "save",
        ])

    def test_set_chap_off_stops_requiring_before_clearing(self):
        """CHAP stops being required before the credentials are removed."""
        run("set_chap", {"iqn": "iqn.t:a", "enabled": False})
        self.assertEqual(CALLS, [
            "lookup target iqn.t:a", "attribute authentication=0",
            "chap_userid group=", "chap_password group=",
            "chap_userid iqn.old:host=", "chap_password iqn.old:host=", "save",
        ])

    def test_host_added_to_a_chap_group_gets_its_credentials(self):
        """A new host of a group that requires CHAP logs in with the credentials of the group."""
        run("set_chap", {"iqn": "iqn.t:a", "enabled": True, "userid": "kube", "password": "s3cret-s3cret"})
        CALLS.clear()
        run("update_target", {"iqn": "iqn.t:a", "initiators": [{"iqn": "iqn.old:host", "tag": ""}, {"iqn": "iqn.h:new", "tag": ""}]})
        self.assertEqual(CALLS, [
            "lookup target iqn.t:a", "acl iqn.h:new",
            "chap_userid iqn.h:new=kube", "chap_password iqn.h:new=s3cret-s3cret",
            "map old for iqn.h:new", "save",
        ])

    def test_unknown_operation_is_refused(self):
        """An operation outside the list changes and saves nothing."""
        with self.assertRaises(ValueError):
            run("format_disk", {})
        self.assertEqual(CALLS, [])


if __name__ == "__main__":
    unittest.main()
