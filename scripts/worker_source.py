"""The web worker's source: the files of app/worker/, joined in this order into one classic script.

They share one global scope, as the parts of a single file would. The order matters only for what
runs when the script loads: core.js opens it (scripts/extract-build.py finds the end of the
Emscripten glue by its header comment), and main.js, which receives the page's messages, ends it.
"""
import os

PARTS = ['core', 'plan', 'stores', 'fs', 'output', 'scheduler', 'helper', 'job', 'identify', 'archives', 'convert', 'main']


def worker_source(app):
    folder = os.path.join(app, 'worker')
    names = [p + '.js' for p in PARTS]
    extra = sorted(f for f in os.listdir(folder) if f.endswith('.js') and f not in names)
    if extra:
        raise SystemExit('scripts/worker_source.py does not list app/worker/' + ', app/worker/'.join(extra))
    text = ''
    for name in names:
        with open(os.path.join(folder, name), encoding='utf-8', newline='') as f:
            text += f.read()
    return text
