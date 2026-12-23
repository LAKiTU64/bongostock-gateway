#!/usr/bin/env python3
"""Configure a single server-side key. No dependencies beyond Python 3 on macOS/Linux."""

import argparse
import fcntl
import getpass
import http.client
import json
import os
from pathlib import Path
import re
import shlex
import signal
import stat
import subprocess
import sys
import tempfile
import time
import warnings

ENV = Path("/etc/bongostock-gateway.env")
PREVIEW = Path("/etc/bongostock-preview.env")
FIELD = "BONGOSTOCK_DEEPSEEK_API_KEY"


class Problem(Exception):
    """Only fixed, non-sensitive user-facing errors may be displayed."""


def read_env(path):
    if not stat.S_ISREG(path.lstat().st_mode):
        raise Problem("配置路径不是普通文件，未修改。")
    return path.read_bytes()


def value(data, name):
    # The supplied systemd units use simple single-line assignments. Don't
    # source/execute a root-owned environment file as a shell script.
    matches = re.findall(rb"(?m)^[ \t]*" + name.encode() + rb"[ \t]*=[ \t]*(.*)$", data)
    if not matches:
        return ""
    return matches[-1].decode().strip().strip("'\"")


def with_key(data, key):
    if not re.fullmatch(r"[A-Za-z0-9._-]+", key):
        raise Problem("密钥为空或含有意外字符，未修改。请粘贴完整密钥，不要带引号。")
    assignment = FIELD.encode() + b"=" + key.encode() + b"\n"
    result = []
    inserted = False
    for line in data.splitlines(keepends=True):
        if re.match(rb"^[ \t]*" + FIELD.encode() + rb"[ \t]*=", line):
            if not inserted:
                result.append(assignment)
                inserted = True
        else:
            result.append(line)
    if not inserted:
        if data and not data.endswith(b"\n"):
            result.append(b"\n")
        result.append(assignment)
    return b"".join(result)


def replace_env(data):
    fd, name = tempfile.mkstemp(prefix=".bongostock-", dir=ENV.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, ENV)
    finally:
        Path(name).unlink(missing_ok=True)


def get_json(connection, route, token=None):
    try:
        headers = {"Authorization": "Bearer " + token} if token else {}
        connection.request("GET", route, headers=headers)
        response = connection.getresponse()
        if response.status != 200:  # http.client never follows redirects.
            raise Problem("接口校验未通过（HTTP %d）。" % response.status)
        return json.loads(response.read())
    finally:
        connection.close()


def validate(key):
    try:
        models = get_json(http.client.HTTPSConnection("api.deepseek.com", timeout=12), "/models", key)
        if not any(model.get("id") == "deepseek-flash" for model in models.get("data", [])):
            raise Problem("当前密钥未返回 deepseek-flash 模型。")
    except Problem:
        raise
    except Exception:
        raise Problem("DeepSeek 连接失败，无法核验密钥。") from None


def systemctl(action, service):
    return subprocess.run(["systemctl", action, service], stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, timeout=35).returncode == 0


def probe(port, token):
    def get(route, auth=None):
        return get_json(http.client.HTTPConnection("127.0.0.1", port, timeout=2), route, auth)
    if get("/healthz").get("ok") is not True:
        raise Problem("网关健康检查失败。")
    caps = get("/v1/capabilities", token)
    return caps.get("analysis", {}).get("ai")


def running(data):
    preview = read_env(PREVIEW) if PREVIEW.exists() else b""
    if re.search(rb"(?m)^[ \t]*" + FIELD.encode() + rb"[ \t]*=", preview):
        raise Problem("预览环境另设了同名变量，会覆盖共用密钥。未修改。")
    services = [
        ("bongostock-gateway.service", int(value(data, "BONGOSTOCK_PORT") or 8787), value(data, "BONGOSTOCK_TOKEN")),
        ("bongostock-preview.service", 8788, value(preview, "BONGOSTOCK_PREVIEW_TOKEN")),
    ]
    active = []
    for name, port, token in services:
        if not systemctl("is-active", name):
            print(name + " 未运行，不启动。")
            continue
        state = probe(port, token)
        if state is None:
            print(name + " 尚未提供个股分析，更新网关后生效。")
            continue
        print(name + (" 已启用 AI。" if state else " 已支持分析，AI 尚未启用。"))
        active.append((name, port, token))
    return active


def restart(service, expected):
    name, port, token = service
    if not systemctl("restart", name):
        raise Problem("服务重启失败。")
    for _ in range(20):
        try:
            if probe(port, token) is expected:
                return
        except (Problem, OSError, http.client.HTTPException, ValueError):
            pass
        time.sleep(0.5)
    raise Problem("重启后个股分析状态未通过检查。")


def configure(check=False):
    if os.geteuid() != 0:
        raise Problem("请用 root 或 sudo 在网关服务器上运行，或从本机使用 --ssh。")
    if not ENV.exists():
        raise Problem("未找到 /etc/bongostock-gateway.env，请先安装网关。")
    previous = read_env(ENV)
    active = running(previous)
    stored = value(previous, FIELD)
    if check:
        if not stored:
            raise Problem("尚未配置 BongoStock 专用的 DeepSeek 密钥。")
        validate(stored)
        print("已保存的密钥可访问 deepseek-flash。未生成内容，未改配置。")
        return
    if not sys.stdin.isatty():
        raise Problem("需要交互式终端，不能通过管道提交密钥。")
    print("密钥仅保存在网关，所有已认证用户共用。校验通过后将重启上面支持分析的服务。")
    print("请粘贴专用密钥并回车。输入不会显示，留空取消。", flush=True)
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        key = getpass.getpass("BongoStock DeepSeek API Key: ").strip()
    if not key:
        print("已取消，未写入。")
        return
    updated = with_key(previous, key)
    validate(key)
    if read_env(ENV) != previous:
        raise Problem("环境文件已被其他进程修改，未覆盖，请重新运行。")
    if (updated == previous and stat.S_IMODE(ENV.stat().st_mode) == 0o600
            and all(probe(port, token) is True for _, port, token in active)):
        print("已配置相同密钥，模型列表校验通过，无需重启。")
        return

    touched = []
    try:
        replace_env(updated)
        for service in active:
            touched.append(service)
            restart(service, True)
    except BaseException:
        # Keep the old contents only in memory; never leave a second file
        # containing all gateway credentials on disk.
        try:
            if read_env(ENV) == updated:
                replace_env(previous)
            elif read_env(ENV) != previous:
                raise Problem("配置同时被修改，未覆盖。请检查网关。")
        except OSError:
            raise Problem("写入失败，无法确认配置已还原，请检查网关。") from None
        failed = []
        for service in touched:
            try:
                restart(service, bool(stored))
            except Exception:
                failed.append(service[0])
        if failed:
            raise Problem("已恢复原配置，请检查服务：" + "、".join(failed)) from None
        raise Problem("更新未通过，已恢复原配置和原服务状态。") from None
    print("专用密钥已保存，模型列表校验通过。" +
          ("已验证运行中的新版网关启用了 AI。" if active else "新版网关下次启动时读取。"))


def main():
    parser = argparse.ArgumentParser(description="配置 BongoStock 网关共用的 DeepSeek API Key")
    parser.add_argument("--ssh", metavar="HOST", help="从本机通过 SSH 在远端运行，例如 bongostock-server")
    parser.add_argument("--check", action="store_true", help="只检查现有配置，不写入、不重启")
    args = parser.parse_args()
    if args.ssh:
        if not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.@-]*", args.ssh):
            raise Problem("请指定有效的 SSH 主机别名。")
        if not args.check and not sys.stdin.isatty():
            raise Problem("请在交互式终端执行。")
        # Only this program (not a credential) travels in the command. The
        # prompt runs on the remote TTY. No temporary upload or shell history.
        source = Path(__file__).read_text(encoding="utf-8")
        command = "python3 -I -c " + shlex.quote(source) + (" --check" if args.check else "")
        return subprocess.run(["ssh", "-tt", args.ssh, command]).returncode
    if args.check:
        configure(check=True)
        return 0
    os.umask(0o077)
    signal.signal(signal.SIGHUP, signal.default_int_handler)
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    with open("/run/bongostock-deepseek.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        configure()
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Problem as error:
        sys.exit(str(error))
    except (KeyboardInterrupt, EOFError):
        sys.exit("操作已取消。")
    except Exception:
        sys.exit("操作失败，请检查网关服务、文件权限和网络。未输出敏感信息。")
