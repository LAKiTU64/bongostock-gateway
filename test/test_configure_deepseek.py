"""Exercise the CLI against a private temporary directory, never a real gateway."""

from contextlib import redirect_stdout
from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch

path = Path(__file__).resolve().parents[1] / "deploy" / "configure-deepseek.py"
spec = spec_from_file_location("configure", path)
cli = module_from_spec(spec)
spec.loader.exec_module(cli)


class ConfigTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        cli.ENV = self.folder / "gateway.env"
        cli.PREVIEW = self.folder / "preview.env"
        self.original = (b'# keep this comment\nBONGOSTOCK_TOKEN="unrelated-owner"\n'
                         b'BONGOSTOCK_USER_TOKENS={"guest":"unrelated-guest"}\nMX_APIKEY=unrelated\n')
        cli.ENV.write_bytes(self.original)
        cli.PREVIEW.write_text("BONGOSTOCK_PREVIEW_TOKEN=unrelated-preview\n")
        self.mock(cli.os, "geteuid", return_value=0)
        self.mock(cli.sys.stdin, "isatty", return_value=True)
        self.prompt = self.mock(cli.getpass, "getpass", return_value="fake-script-test")
        self.validate = self.mock(cli, "validate")
        self.systemctl = self.mock(cli, "systemctl", return_value=True)
        self.probe = self.mock(cli, "probe", side_effect=lambda *args: bool(cli.value(cli.ENV.read_bytes(), cli.FIELD)))
        self.mock(cli.time, "sleep")
        self.output = StringIO()
        output = redirect_stdout(self.output)
        output.__enter__()
        self.addCleanup(output.__exit__, None, None, None)

    def mock(self, module, attr, **kwargs):
        stub = patch.object(module, attr, **kwargs)
        self.addCleanup(stub.stop)
        return stub.start()

    def test_uses_one_key_preserves_everything_else_and_is_idempotent(self):
        cli.configure()
        data = cli.ENV.read_bytes()
        self.assertEqual(data, self.original + b"BONGOSTOCK_DEEPSEEK_API_KEY=fake-script-test\n")
        self.assertEqual(stat.S_IMODE(cli.ENV.stat().st_mode), 0o600)
        self.assertEqual(cli.PREVIEW.read_text(), "BONGOSTOCK_PREVIEW_TOKEN=unrelated-preview\n")
        self.assertNotIn("fake-script-test", self.output.getvalue())
        self.assertNotIn("unrelated", self.output.getvalue())
        cli.configure()
        cli.configure(check=True)
        self.assertEqual(self.prompt.call_count, 2)
        restarts = [args for args, _ in self.systemctl.call_args_list if args[0] == "restart"]
        self.assertEqual(restarts, [("restart", "bongostock-gateway.service"), ("restart", "bongostock-preview.service")])
        self.assertEqual(len(list(self.folder.iterdir())), 2)

    def test_legacy_or_inactive_services_are_not_restarted(self):
        self.systemctl.side_effect = lambda action, name: name == "bongostock-gateway.service"
        self.probe.side_effect = lambda *args: None
        cli.configure()
        self.assertEqual(cli.value(cli.ENV.read_bytes(), cli.FIELD), "fake-script-test")
        self.assertTrue(all(args[0] == "is-active" for args, _ in self.systemctl.call_args_list))

    def test_rejected_or_cancelled_key_and_conflicting_settings_do_not_write(self):
        self.prompt.return_value = ""
        cli.configure()
        self.prompt.return_value = "bad\nEXTRA=x"
        with self.assertRaises(cli.Problem):
            cli.configure()
        self.prompt.return_value = "invalid"
        self.validate.side_effect = cli.Problem("denied")
        with self.assertRaises(cli.Problem):
            cli.configure()
        self.validate.side_effect = None
        cli.PREVIEW.write_text(cli.FIELD + "=other\n")
        with self.assertRaises(cli.Problem):
            cli.configure()
        self.assertEqual(self.original, cli.ENV.read_bytes())
        self.assertTrue(all(args[0] != "restart" for args, _ in self.systemctl.call_args_list))

    def test_rotate_only_dedicated_assignments_and_roll_back_both_services(self):
        old = self.original + b'BONGOSTOCK_DEEPSEEK_API_KEY="old"\n  BONGOSTOCK_DEEPSEEK_API_KEY = previous'
        cli.ENV.write_bytes(old)
        self.assertEqual(cli.with_key(old, "new"), self.original + b"BONGOSTOCK_DEEPSEEK_API_KEY=new\n")
        self.probe.side_effect = lambda port, token: port != 8788 or cli.ENV.read_bytes() == old
        with self.assertRaisesRegex(cli.Problem, "恢复原配置和原服务状态"):
            cli.configure()
        self.assertEqual(cli.ENV.read_bytes(), old)
        self.assertEqual(sum(args[0] == "restart" for args, _ in self.systemctl.call_args_list), 4)
        self.assertEqual(len(list(self.folder.iterdir())), 2)

    def test_does_not_follow_environment_symlinks_or_clobber_another_edit(self):
        self.validate.side_effect = lambda _: cli.ENV.write_bytes(self.original + b"NEW=one\n")
        with self.assertRaisesRegex(cli.Problem, "其他进程"):
            cli.configure()
        self.assertIn(b"NEW=one", cli.ENV.read_bytes())
        cli.ENV.unlink()
        cli.ENV.symlink_to(cli.PREVIEW)
        with self.assertRaisesRegex(cli.Problem, "普通文件"):
            cli.configure()


if __name__ == "__main__":
    unittest.main()
