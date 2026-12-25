#!/usr/bin/env python3
"""quickjs로 core.js + core.test.js 단위 테스트 실행."""
import json, os, sys
import quickjs

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ctx = quickjs.Context()
ctx.eval('globalThis.window = globalThis;')
with open(os.path.join(ROOT, 'core.js'), encoding='utf-8') as f:
    ctx.eval(f.read())
with open(os.path.join(ROOT, 'tests', 'core.test.js'), encoding='utf-8') as f:
    ctx.eval(f.read())
raw = ctx.eval('JSON.stringify(runCoreTests(HKCore))')
data = json.loads(raw)
for r in data['results']:
    if not r['ok']:
        print('FAIL:', r['name'], '-', r['detail'])
print(f"core tests: {data['passed']}/{data['passed'] + data['failed']} passed")
sys.exit(0 if data['failed'] == 0 else 1)
