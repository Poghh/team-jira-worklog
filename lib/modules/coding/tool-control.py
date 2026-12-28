# Loaded before a mitmproxy test tool: joins its script to the control panel shown on the page. The script does
#     import tool_control
#     tool_control.on("ten-lenh", fn)   # fn(data: dict), when the panel sends that command
#     tool_control.state(fn)            # fn() -> dict: what the panel shows
# Files, not a port: the proxy may be open to the network, and nobody there should be able to press a button.
import asyncio
import json
import logging
import os
import sys
import time
import types

CONTROL = os.environ.get("TOOL_CONTROL", "")
STATE = os.environ.get("TOOL_STATE", "")
MOST = 200_000

# mitmproxy loads this file again when it changes: the tool's functions are kept.
hub = sys.modules.get("tool_control")
if hub is None:
    hub = types.ModuleType("tool_control")
    hub.handlers = {}
    hub.reader = None
    hub.offset = 0
    hub.done = {}
    hub.on = lambda name, fn: hub.handlers.__setitem__(name, fn)
    hub.state = lambda fn: setattr(hub, "reader", fn)
    sys.modules["tool_control"] = hub


class ToolControl:
    def __init__(self):
        self.task = None
        self.written = None
        self.broken = ""

    def running(self):
        if CONTROL and STATE and self.task is None:
            self.task = asyncio.get_running_loop().create_task(self.loop())

    def done(self):
        if self.task:
            self.task.cancel()

    async def loop(self):
        while True:
            try:
                for line in self.lines():
                    await self.press(line)
                self.publish()
            except Exception as err:  # A broken panel must not stop the proxy.
                self.say_once(f"Bảng điều khiển lỗi: {type(err).__name__}: {err}")
            await asyncio.sleep(0.25)

    def say_once(self, text):
        if text != self.broken:
            self.broken = text
            logging.warning(text)

    def lines(self):
        try:
            with open(CONTROL, "rb") as file:
                file.seek(hub.offset)
                new = file.read()
        except FileNotFoundError:
            return []
        # A line still being written is left for the next round.
        whole = new[: new.rfind(b"\n") + 1]
        hub.offset += len(whole)
        return whole.decode("utf-8", "replace").splitlines()

    async def press(self, line):
        try:
            command = json.loads(line)
            key, name, data = command["id"], command["name"], command.get("data") or {}
        except (KeyError, TypeError, ValueError):
            return
        problem = ""
        fn = hub.handlers.get(name)
        if fn is None:
            problem = f"Script không có lệnh «{name}»."
        else:
            try:
                got = fn(data)
                if asyncio.iscoroutine(got):
                    await got
            except Exception as err:
                problem = str(err) or type(err).__name__
        if problem:
            logging.warning("%s Lệnh «%s» lỗi: %s", time.strftime("%H:%M:%S"), name, problem)
        hub.done[key] = problem
        while len(hub.done) > 30:
            hub.done.pop(next(iter(hub.done)))

    def publish(self):
        shown = hub.reader() if hub.reader else {}
        text = json.dumps({"state": shown, "done": hub.done}, ensure_ascii=False)
        if text == self.written:
            return
        if len(text) > MOST:
            raise ValueError("trạng thái quá dài")
        with open(STATE + ".tmp", "w", encoding="utf-8") as file:
            file.write(text)
        os.replace(STATE + ".tmp", STATE)
        self.written = text


addons = [ToolControl()]
