# -*- coding: utf-8 -*-
"""Testovi (bez mreže) za izbor rezultata Nominatim-a u js/admin.js (pickGeoResult): samo kuća, isti grad/opština, u Srbiji."""
import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path

SRC = (Path(__file__).resolve().parent.parent / 'js' / 'admin.js').read_text(encoding='utf-8')


def pick(results, grad):
    a = re.search(r"  const COORD_LAT = .*?\n  /\* Automatsko", SRC, re.S).group(0).rsplit('  /* Automatsko', 1)[0]
    b = re.search(r"  const CYR = .*?\n  let lastGeoAt", SRC, re.S).group(0).rsplit('  let lastGeoAt', 1)[0]
    js = a + b + "\nconsole.log(JSON.stringify(pickGeoResult(" + json.dumps(results, ensure_ascii=False) + "," + json.dumps(grad, ensure_ascii=False) + ")));"
    return json.loads(subprocess.run(['node', '-e', js], capture_output=True, text=True, check=True).stdout)


def house(lat='43.3209', lon='21.8958', **addr):
    base = {'house_number': '12', 'road': 'Nikole Pašića', 'city': 'Niš'}
    base.update(addr)
    return {'lat': lat, 'lon': lon, 'addresstype': 'house', 'type': 'house', 'place_rank': 30, 'display_name': 'x', 'address': base}


@unittest.skipUnless(shutil.which('node'), 'Node nije dostupan')
class PickGeo(unittest.TestCase):
    def test_kuca_isti_grad(self):
        r = pick([house()], 'Niš')
        self.assertEqual((r['lat'], r['lng']), (43.3209, 21.8958))

    def test_grad_bez_dijakritika_i_celicni(self):
        self.assertIsNotNone(pick([house()], 'Nis'))
        self.assertIsNotNone(pick([house(city='Ниш')], 'Niš'))
        self.assertIsNotNone(pick([house(city='Niš', suburb='Medijana')], 'Medijana'))

    def test_opstina_ili_predgradje(self):
        self.assertIsNotNone(pick([house(city='Beograd', suburb='Zemun', lat='44.84', lon='20.40')], 'Zemun'))
        self.assertIsNotNone(pick([house(city='Beograd', municipality='Opština Zemun', lat='44.84', lon='20.40')], 'Zemun'))

    def test_drugi_grad_odbijen(self):
        self.assertIsNone(pick([house(city='Kragujevac')], 'Niš'))

    def test_ulica_bez_broja_odbijena(self):
        r = house(); del r['address']['house_number']; r['addresstype'] = 'road'; r['place_rank'] = 26
        self.assertIsNone(pick([r], 'Niš'))

    def test_nije_kuca_odbijeno(self):
        r = house(); r['addresstype'] = 'suburb'; r['type'] = 'suburb'; r['place_rank'] = 20
        self.assertIsNone(pick([r], 'Niš'))

    def test_van_srbije_odbijeno(self):
        self.assertIsNone(pick([house(lat='48.2', lon='16.37', city='Niš')], 'Niš'))

    def test_prvi_prihvatljiv(self):
        r = pick([house(city='Kragujevac'), house(lat='43.3300', lon='21.9000')], 'Niš')
        self.assertEqual(r['lat'], 43.33)

    def test_prazno(self):
        self.assertIsNone(pick([], 'Niš'))


if __name__ == '__main__':
    unittest.main()
