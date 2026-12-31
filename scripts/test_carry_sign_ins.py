"""Made-up keys and files only; the real keychain is never touched."""
import importlib.util, os, tempfile, unittest
from pathlib import Path

s = importlib.util.spec_from_file_location("carry", Path(__file__).with_name("carry-sign-ins.py"))
c = importlib.util.module_from_spec(s); s.loader.exec_module(c)


class Carry(unittest.TestCase):
    def setUp(self):
        self.t = tempfile.TemporaryDirectory(); self.o, self.n = Path(self.t.name, "o"), Path(self.t.name, "n")
        self.o.mkdir(); self.n.mkdir(); self.addCleanup(self.t.cleanup)
        self.old = {"mcpSignInKey": "old", "aKey": "ਸਤਿ-1", "nested": {"x": 1}}
        (self.o / "credentials.bin").write_bytes(c.lock(self.old, "pw-old"))

    def go(self, k="pw-old"):
        return c.carry(self.o, self.n, lambda: k, lambda: "pw-new")

    def test_empty_new_app_gets_everything(self):
        before = (self.o / "credentials.bin").read_bytes()
        r = self.go(); f = self.n / "credentials.bin"
        self.assertEqual(c.unlock(f.read_bytes(), "pw-new"), self.old)
        self.assertEqual(os.stat(f).st_mode & 0o777, 0o600)
        self.assertEqual((self.o / "credentials.bin").read_bytes(), before)
        self.assertNotIn("ਸਤਿ-1", str(r))

    def test_new_values_stay_but_the_data_key_is_the_old_one(self):
        (self.n / "credentials.bin").write_bytes(c.lock({"mcpSignInKey": "new", "aKey": "2", "b": "3"}, "pw-new"))
        self.go()
        self.assertEqual(c.unlock((self.n / "credentials.bin").read_bytes(), "pw-new"),
                         {"mcpSignInKey": "old", "aKey": "2", "nested": {"x": 1}, "b": "3"})
        self.assertTrue((self.n / "credentials.bin.before-switch").exists())

    def test_wrong_key_changes_nothing(self):
        with self.assertRaises(ValueError):
            self.go("nope")
        self.assertEqual(list(self.n.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
