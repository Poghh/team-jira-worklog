# Loaded before a mitmproxy test tool. mitmdump keeps what it prints in memory when it writes to a file (its packaged
# build ignores PYTHONUNBUFFERED): written line by line, the page shows the tool's log while it is on.
import sys

for out in (sys.stdout, sys.stderr):
    out.reconfigure(line_buffering=True)
