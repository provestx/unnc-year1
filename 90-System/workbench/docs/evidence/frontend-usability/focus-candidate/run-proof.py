from pathlib import Path
import datetime
import json
import os
import subprocess
import sys

app = Path('/workspace/unnc-focus-proof/90-System/workbench')
out = Path(__file__).resolve().parent
name = sys.argv[1]
command = sys.argv[2:]
env = os.environ.copy()
for key in ('CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_API_KEY', 'CLOUDFLARE_EMAIL', 'GRADER_API_KEY', 'IMPORT_ROUTINE_TOKEN', 'NOTION_TOKEN'):
    env.pop(key, None)
settings = dict(STUDY_ROOT='/tmp/unnc-frontend-empty-study', CLOUDFLARE_DEPLOY='1', WRANGLER_SEND_METRICS='false', WRANGLER_WRITE_LOGS='false', CLOUDFLARE_CF_FETCH_ENABLED='false', FRONTEND_EVIDENCE_DIR=str(out), FRONTEND_RUN_LABEL='candidate')
env.update(settings)
started = datetime.datetime.now(datetime.timezone.utc).isoformat()
logfile = out / f'candidate-{name}.log'
with logfile.open('w') as log:
    result = subprocess.run(command, cwd=app, env=env, stdout=log, stderr=subprocess.STDOUT)
report = dict(name=name, command=command, cwd=str(app), environment=settings, startedAt=started, endedAt=datetime.datetime.now(datetime.timezone.utc).isoformat(), exitCode=result.returncode, log=str(logfile))
(out / f'candidate-{name}-result.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report, indent=2))
raise SystemExit(result.returncode)
