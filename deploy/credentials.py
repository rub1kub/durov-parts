"""Install the three operator-supplied credentials from stdin on the application host."""
import json
import os
import re
import secrets
import sys
import tempfile
from pathlib import Path

config = Path('/etc/durov-parts')
config.mkdir(mode=0o700, exist_ok=True)
path = config / 'app.env'
values = dict(line.split('=', 1) for line in path.read_text().splitlines() if '=' in line) if path.exists() else {}
fields = {'BOT_TOKEN': r'\d+:[\w-]+', 'TONAPI_KEY': r'[A-Za-z0-9._=-]+', 'TONCENTER_API_KEY': r'[A-Za-z0-9._=-]+'}
supplied = json.load(sys.stdin)
if set(supplied) != set(fields) or any(not re.fullmatch(pattern, supplied[key]) for key, pattern in fields.items()):
    sys.exit('Invalid credential format')
values.update(supplied)
values.setdefault('WEBHOOK_SECRET', secrets.token_urlsafe(36))
values.setdefault('ORIGIN', 'https://durov.grampump.app')
values.setdefault('DATA_DIR', '/var/lib/durov-parts')
values.setdefault('PORT', '9482')
with tempfile.NamedTemporaryFile(mode='w', dir=config, delete=False) as output:
    output.writelines(f'{key}={value}\n' for key, value in values.items())
    output.flush()
    os.fsync(output.fileno())
os.replace(output.name, path)
print('Production environment installed (0600)')
