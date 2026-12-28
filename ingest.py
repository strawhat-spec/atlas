"""Run file decoders outside the HTTP process. No original files on disk."""
import json
import sys
import subprocess
import os
import service


def extract(payload, name):
    if "data" not in payload:
        return service.parse(payload, name)
    try:
        child = subprocess.run([sys.executable, __file__], input=json.dumps([payload, name]).encode(),
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=50,
                               env={k: os.environ[k] for k in ("PATH","SystemRoot","TEMP","TMP","LANG")
                                    if k in os.environ})
        result = json.loads(child.stdout)
    except (ValueError, subprocess.TimeoutExpired, OSError):
        raise service.Invalid("Document exceeds processing limits or is unreadable.")
    if isinstance(result, str):
        raise service.Invalid(result)
    return result


if __name__ == "__main__":
    if sys.platform.startswith("linux"):
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (768 << 20, 768 << 20))
        resource.setrlimit(resource.RLIMIT_CPU, (30, 32))
    try:
        data, title = json.load(sys.stdin)
        pages = service.parse(data, title)
        if sum(len(s) for _, s in pages) > 300000:
            raise service.Invalid("Choose a shorter document.")
        print(json.dumps(pages))
    except service.Invalid as exc:
        print(json.dumps(str(exc)))
