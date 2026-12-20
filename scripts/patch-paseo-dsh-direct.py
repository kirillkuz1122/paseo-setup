#!/usr/bin/env python3
"""Плагин Paseo при открытии старого чата читает журналы всех подагентов сразу. У работ Артели их сотни:
открытие не укладывается в 30 секунд, и чат после перезапуска не открыть. Читаем только последних восемь.
Запускать заново после обновления плагина. Откат: рядом лежит generated-bridge.ts.bak-artel."""
import glob, os, shutil, sys
A, B = 'of discoveredChildRefs(parentEvents))', 'of discoveredChildRefs(parentEvents).slice(-8))'
files = glob.glob(os.path.expanduser('~/.paseo/plugins/paseo-dsh-direct/*/node_modules/paseo-dsh-direct/server/generated-bridge.ts'))
if not files: sys.exit('плагин не найден')
for f in files:
    s = open(f).read()
    if B in s: print('уже исправлено:', f); continue
    if s.count(A) != 1: sys.exit(f'код плагина изменился, проверь руками: {f}')
    shutil.copy2(f, f + '.bak-artel'); open(f, 'w').write(s.replace(A, B)); print('исправлено:', f)
