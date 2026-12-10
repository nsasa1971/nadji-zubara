# -*- coding: utf-8 -*-
"""Testovi (bez mreže) za parseCoords iz js/admin.js: koordinate sa Google Maps (tačka ili decimalni zarez). Pokreće funkciju u Node-u."""
import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = (ROOT / 'js' / 'admin.js').read_text(encoding='utf-8')


def run(inputs):
    m = re.search(r"  const COORD_LAT = .*?\n  function mapsSearchUrl", SRC, re.S)
    code = m.group(0).rsplit('  function mapsSearchUrl', 1)[0]
    js = code + "\nconsole.log(JSON.stringify(" + json.dumps(inputs, ensure_ascii=False) + ".map(parseCoords)));"
    out = subprocess.run(['node', '-e', js], capture_output=True, text=True, check=True).stdout
    return json.loads(out)


@unittest.skipUnless(shutil.which('node'), 'Node nije dostupan')
class ParseCoords(unittest.TestCase):
    def ok(self, text, lat, lng, converted):
        r = run([text])[0]
        self.assertNotIn('error', r, text)
        self.assertEqual((r['lat'], r['lng'], r['converted']), (lat, lng, converted), text)

    def bad(self, text, fragment):
        r = run([text])[0]
        self.assertIn('error', r, text)
        self.assertIn(fragment, r['error'], text)

    def test_decimalna_tacka_nepromenjena(self):
        for t in ('45.2396, 19.8227', '45.2396,19.8227', '45.2396 19.8227', '45.2396; 19.8227', '  45.2396,  19.8227 '):
            self.ok(t, 45.2396, 19.8227, False)

    def test_decimalni_zarez(self):
        for t in ('43,3209, 21,8958', '43,3209; 21,8958', '43,3209 21,8958', '43,3209;21,8958', '43,3209,   21,8958'):
            self.ok(t, 43.3209, 21.8958, True)

    def test_prazno_brise(self):
        self.assertEqual(run(['', '   '])[0], {'empty': True})

    def test_dvosmisleno_odbijeno(self):
        for t in ('43,3209,21,8958', '43,3209', '43.3209 21.8958 5', '43,3209, 21.8958', '45,2396,19,8227,1', 'abc'):
            self.bad(t, 'oblik nije jasan')

    def test_primer_u_poruci(self):
        r = run(['43,3209,21,8958'])[0]
        self.assertIn('45.2396, 19.8227', r['error'])
        self.assertIn('43,3209, 21,8958', r['error'])

    def test_validacija_srbije_i_redosleda(self):
        self.bad('51.5, 0.12', 'van Srbije')
        self.bad('21,8958, 43,3209', 'redosled')
        self.bad('19.8227, 45.2396', 'redosled')


if __name__ == '__main__':
    unittest.main()
