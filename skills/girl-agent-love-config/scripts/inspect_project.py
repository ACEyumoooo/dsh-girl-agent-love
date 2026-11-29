"""Compatibility CLI: the real read-only DSH parser lives in host/inspect-project.js."""
import os
import subprocess
import sys
from pathlib import Path

def main():
    plugin = Path(__file__).resolve().parents[3]
    try:
        return subprocess.run([os.environ.get('GALGAME_NODE', 'node'), str(plugin / 'host/inspect-project.js'), *sys.argv[1:]], check=False).returncode
    except FileNotFoundError:
        print('[FAIL] 找不到DSH所用Node，请设置GALGAME_NODE；未执行结构检查')
        return 1

if __name__ == '__main__':
    sys.exit(main())
