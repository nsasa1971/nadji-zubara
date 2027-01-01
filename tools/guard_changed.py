# -*- coding: utf-8 -*-
"""Zaštita toka rada „Nove ordinacije (statične stranice)“: čita imena promenjenih fajlova sa standardnog ulaza (jedno po redu,
`git diff --cached --name-only`) i staje (izlaz 1) ako je nešto van dozvoljenih putanja ili ih je više od ograničenja.

Upotreba: git diff --cached --name-only | python tools/guard_changed.py <najviše_fajlova>
Izlaz 0 = u redu; 1 = neočekivani fajlovi ili previše promena."""
import re
import sys

ALLOWED = re.compile(r'^(data/new-clinics\.json|sitemap\.xml|robots\.txt|index\.html|js/static-paths\.js|([^/]+/){1,3}index\.html)$')


def check(names, max_files):
    """Vraća (ok, poruke). names: lista putanja."""
    names = [n for n in names if n.strip()]
    bad = [n for n in names if not ALLOWED.match(n)]
    msgs = []
    if bad:
        msgs.append('::error::Neočekivani fajlovi u commit-u:')
        msgs.extend(bad)
        return False, msgs
    msgs.append('Promenjenih fajlova: %d' % len(names))
    if len(names) > max_files:
        msgs.append('::error::Previše promenjenih fajlova (%d > %d); commit je preskočen.' % (len(names), max_files))
        msgs.extend(names[:30])
        return False, msgs
    return True, msgs


if __name__ == '__main__':
    limit = int(sys.argv[1]) if len(sys.argv) > 1 else 400
    ok, out = check(sys.stdin.read().splitlines(), limit)
    print('\n'.join(out))
    sys.exit(0 if ok else 1)
