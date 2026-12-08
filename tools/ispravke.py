# -*- coding: utf-8 -*-
"""
Trajne ispravke podataka uvezenih ordinacija: data/ispravke-uvezenih.json.

Format (id ordinacije -> polja koja se prepisuju):
  {
    "imp-...-valjevo": {"phone": "+381 14 222425", "napomena": "ispravljeno po pozivu 08.12.2026."}
  }
Dozvoljena polja: phone (+381 XX ..., 8 do 10 cifara posle 381), website (http/https adresa ili ""), name, address.
"napomena" je samo komentar (ne primenjuje se). Naziv se menja samo u prikazu: inicijali i adresa stranice (slug) ostaju iz id-ja.

Gde se primenjuje:
  * tools/generate_imported.py: pre upisa js/imported-clinics.js (ponovno generisanje ne briše ispravke);
  * tools/build_pages.py: nad učitanim ordinacijama (statične stranice) i upisuje js/imported-fixes.js;
  * js/data.js (getImportedClinics): isti podaci u pregledaču (pretraga, stranica ordinacije, admin).
js/imported-clinics.js se NE menja ručno.

  python tools/ispravke.py --check     proveri JSON (izlaz != 0 ako nešto nije ispravno)
  python tools/ispravke.py --write-js  upiši js/imported-fixes.js
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIXES_PATH = ROOT / 'data' / 'ispravke-uvezenih.json'
FIXES_JS = ROOT / 'js' / 'imported-fixes.js'
ALLOWED = ('phone', 'website', 'name', 'address')


def phone_ok(p):
    if not isinstance(p, str) or not p.startswith('+381'):
        return False
    digits = re.sub(r'\D', '', p)[3:]
    return 8 <= len(digits) <= 10 and re.fullmatch(r'\+381 [0-9]{2} [0-9]{5,8}', p) is not None


def check_entry(cid, fx):
    """Vraća listu grešaka za jedan unos."""
    errs = []
    if not isinstance(cid, str) or not re.fullmatch(r'imp-[a-z0-9-]{3,190}', cid):
        errs.append(f'{cid!r}: neispravan id (očekuje se imp-...)')
    if not isinstance(fx, dict) or not fx:
        return errs + [f'{cid}: unos mora biti objekat sa poljima']
    for k, v in fx.items():
        if k == 'napomena':
            if not isinstance(v, str):
                errs.append(f'{cid}.napomena: mora biti tekst')
            continue
        if k not in ALLOWED:
            errs.append(f'{cid}.{k}: nepoznato polje (dozvoljeno: {", ".join(ALLOWED)})')
        elif k == 'phone' and not phone_ok(v):
            errs.append(f'{cid}.phone: {v!r} nije u obliku "+381 XX BROJ" (8-10 cifara posle 381)')
        elif k == 'website' and not (v == '' or (isinstance(v, str) and re.fullmatch(r'https?://[^\s<>"\']+', v) and len(v) <= 300)):
            errs.append(f'{cid}.website: {v!r} nije http(s) adresa')
        elif k in ('name', 'address') and not (isinstance(v, str) and 2 <= len(v.strip()) <= 200 and '<' not in v):
            errs.append(f'{cid}.{k}: {v!r} nije ispravan tekst (2-200 znakova, bez "<")')
    return errs


def load_fixes(path=None, warn=print, strict=False):
    """Učitava i proverava ispravke. Neispravan unos se preskače uz upozorenje (strict=True: ValueError)."""
    path = Path(path) if path else FIXES_PATH
    if not path.exists():
        return {}
    try:
        raw = json.loads(path.read_text(encoding='utf-8'))
    except ValueError as e:
        if strict:
            raise ValueError(f'{path.name} nije ispravan JSON: {e}')
        warn(f'UPOZORENJE: {path.name} nije ispravan JSON ({e}); ispravke se ne primenjuju')
        return {}
    if not isinstance(raw, dict):
        if strict:
            raise ValueError(f'{path.name}: koren mora biti objekat id -> polja')
        warn(f'UPOZORENJE: {path.name}: koren mora biti objekat; ispravke se ne primenjuju')
        return {}
    out, all_errs = {}, []
    for cid, fx in raw.items():
        if isinstance(cid, str) and cid.startswith('_'):
            continue   # komentari na vrhu fajla
        errs = check_entry(cid, fx)
        if errs:
            all_errs += errs
            continue
        out[cid] = {k: v for k, v in fx.items() if k in ALLOWED}
    if all_errs:
        if strict:
            raise ValueError('\n'.join(all_errs))
        for e in all_errs:
            warn('UPOZORENJE: ispravka preskočena: ' + e)
    return out


def apply_fixes(records, fixes, warn=print):
    """Prepisuje polja u listi rečnika sa ključem 'id'. Vraća broj primenjenih ispravki; nepoznat id = upozorenje."""
    by_id = {r['id']: r for r in records}
    n = 0
    for cid, fx in fixes.items():
        r = by_id.get(cid)
        if r is None:
            warn(f'UPOZORENJE: ispravka za nepoznat id {cid} (ordinacije nema u podacima)')
            continue
        for k, v in fx.items():
            r[k] = v if not (k == 'website' and v == '') else '#'
        n += 1
    return n


def js_text(fixes):
    body = json.dumps({k: fixes[k] for k in sorted(fixes)}, ensure_ascii=False, indent=1, sort_keys=True)
    return ('/* Trajne ispravke uvezenih ordinacija. GENERISANO iz data/ispravke-uvezenih.json (tools/build_pages.py ili\n'
            '   tools/ispravke.py --write-js); ne menjati ručno. Primenjuje ih getImportedClinics() u js/data.js. */\n'
            'const IMPORTED_FIXES = ' + body + ';\n')


def write_js(fixes, path=None):
    path = Path(path) if path else FIXES_JS
    text = js_text(fixes)
    if not path.exists() or path.read_text(encoding='utf-8') != text:
        path.write_text(text, encoding='utf-8')
        return True
    return False


if __name__ == '__main__':
    arg = sys.argv[1] if len(sys.argv) > 1 else '--check'
    try:
        fx = load_fixes(strict=True)
    except ValueError as e:
        print('GREŠKA u data/ispravke-uvezenih.json:\n' + str(e))
        sys.exit(1)
    if arg == '--write-js':
        print('js/imported-fixes.js', 'upisan' if write_js(fx) else 'već aktuelan', f'({len(fx)} ispravki)')
    else:
        print(f'U redu: {len(fx)} ispravki.')
