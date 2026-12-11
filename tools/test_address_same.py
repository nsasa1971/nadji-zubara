# -*- coding: utf-8 -*-
"""Poređenje adresa (js/data.js: addressKey, sameAddress) i primena adrese iz profila (js/profile-overrides.js).
Pin ostaje kad je adresa ista posle normalizacije; skriva se kad je ulica ili broj drugačiji.
Test pokreće JavaScript u Node-u (preskače se ako Node nije dostupan)."""
import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def grab(src, start, end_marker):
    a = src.index(start)
    b = src.index(end_marker, a)
    return src[a:b]


@unittest.skipUnless(shutil.which('node'), 'Node nije dostupan')
class AddressTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        data = (ROOT / 'js' / 'data.js').read_text(encoding='utf-8')
        po = (ROOT / 'js' / 'profile-overrides.js').read_text(encoding='utf-8')
        # data.js: od normalizeText do kraja sameAddress
        a = data.index('function normalizeText')
        b = data.index('function sameAddress')
        b = data.index('\n}\n', b) + 3
        cls.js_data = data[a:b]
        a = po.index('function applyProfileToClinic')
        b = po.index('\n}\n', a) + 3
        cls.js_apply = po[a:b]

    def run_js(self, body):
        prog = self.js_data + '\n' + 'var PF={HOURS_KEYS:[]};function knownServices(){return[]}function initialsFromName(){return "O"}const PLACEHOLDER_DESCRIPTION_RE=/^x/;\n' + self.js_apply + '\n' + body
        out = subprocess.run(['node', '-e', prog], capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, out.stderr)
        return json.loads(out.stdout)

    def test_same_address_variants(self):
        r = self.run_js('''console.log(JSON.stringify([
          sameAddress("Petefi Šandor 18","Petefi Šandor 18, Temerin","Temerin"),
          sameAddress("Petefi Šandor 18","petefi sandor 18,  temerin,","Temerin"),
          sameAddress("Petefi Šandor 18","Petefi Šandor 18, Temerin, Srbija","Temerin"),
          sameAddress("Njegoševa 5","NJEGOSEVA 5","Novi Sad")]))''')
        self.assertEqual(r, [True, True, True, True])

    def test_different_address(self):
        r = self.run_js('''console.log(JSON.stringify([
          sameAddress("Petefi Šandor 18","Njegoševa 5, Temerin","Temerin"),
          sameAddress("Petefi Šandor 18","Petefi Šandor 20, Temerin","Temerin"),
          sameAddress("Petefi Šandor 18","Petefi Šandor 18a, Temerin","Temerin"),
          sameAddress("","","Temerin")]))''')
        self.assertEqual(r, [False, False, False, False])

    def test_pin_kept_or_hidden(self):
        r = self.run_js('''function t(oldA,newA){const c={address:oldA,city:"Temerin",coordsVerified:true,lat:45.4,lng:19.9};applyProfileToClinic(c,{address:newA},[]);return [c.coordsVerified,c.address];}
          console.log(JSON.stringify([t("Petefi Šandor 18","Petefi Šandor 18, Temerin"),t("Petefi Šandor 18","Njegoševa 5, Temerin"),t("Petefi Šandor 18","Petefi Šandor 20, Temerin")]))''')
        self.assertEqual(r[0], [True, 'Petefi Šandor 18, Temerin'])
        self.assertEqual(r[1][0], False)
        self.assertEqual(r[2][0], False)


if __name__ == '__main__':
    unittest.main()
