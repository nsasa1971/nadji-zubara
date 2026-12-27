# -*- coding: utf-8 -*-
"""Testovi (bez mreže) za js/gsc-parse.js: čitanje CSV-a iz Google Search Console-a (engleska i srpska zaglavlja, latinica i ćirilica,
zarez ili tačka u decimalama, dva oblika datuma). Pokreće modul u Node-u."""
import json
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MOD = (ROOT / 'js' / 'gsc-parse.js').as_posix()


def parse(text):
    js = "const {parseGsc}=require(%s);const t=JSON.parse(process.argv[1]);console.log(JSON.stringify(parseGsc(t)));" % json.dumps(MOD)
    out = subprocess.run(['node', '-e', js, json.dumps(text)], capture_output=True, text=True, check=True).stdout
    return json.loads(out)


@unittest.skipUnless(shutil.which('node'), 'Node nije dostupan')
class ParseGsc(unittest.TestCase):
    def test_engleski(self):
        r = parse('Date,Clicks,Impressions,CTR,Position\n2026-12-17,12,340,3.5%,11.2\n2026-12-16,9,300,3%,12\n')
        self.assertTrue(r['ok'])
        self.assertEqual(r['from'], '2026-12-16')
        self.assertEqual(r['to'], '2026-12-17')
        self.assertEqual(r['rows'][1], {'dan': '2026-12-17', 'klikovi': 12, 'prikazi': 340, 'pozicija': 11.2})
        self.assertEqual(r['rows'][0]['pozicija'], 12)

    def test_latinica_srpski_datum_i_decimalni_zarez(self):
        r = parse('Datum,Klikovi,Prikazi,CTR,Pozicija\n17.12.2026,12,340,"3,5%","11,25"\n1.2.2026.,3,50,"6%","8,0"\n')
        self.assertTrue(r['ok'])
        self.assertEqual([x['dan'] for x in r['rows']], ['2026-02-01', '2026-12-17'])
        self.assertEqual(r['rows'][1]['pozicija'], 11.25)

    def test_cirilica_i_tacka_zarez(self):
        r = parse('\ufeffДатум;Кликови;Приказивања;CTR;Позиција\n2026-12-17;12;340;3,5%;11,2\n')
        self.assertTrue(r['ok'])
        self.assertEqual(r['rows'][0], {'dan': '2026-12-17', 'klikovi': 12, 'prikazi': 340, 'pozicija': 11.2})

    def test_tabulator_i_hiljade(self):
        r = parse('Date\tClicks\tImpressions\n2026-12-17\t1.234\t12 345\n')
        self.assertTrue(r['ok'])
        self.assertEqual(r['rows'][0]['klikovi'], 1234)
        self.assertEqual(r['rows'][0]['prikazi'], 12345)
        self.assertIsNone(r['rows'][0]['pozicija'])

    def test_bez_pozicije_i_prazna_pozicija(self):
        r = parse('Date,Clicks,Impressions,Position\n2026-12-17,1,2,\n')
        self.assertTrue(r['ok'])
        self.assertIsNone(r['rows'][0]['pozicija'])

    def test_duplikat_dana_ostaje_poslednji(self):
        r = parse('Date,Clicks,Impressions\n2026-12-17,1,2\n17.12.2026,5,6\n')
        self.assertTrue(r['ok'])
        self.assertEqual(len(r['rows']), 1)
        self.assertEqual(r['rows'][0]['klikovi'], 5)
        self.assertEqual(r['dup'], 1)

    def test_odbijeni_unosi(self):
        for text in ['', 'Date,Clicks,Impressions\n', 'Foo,Bar\n1,2\n',
                     'Date,Clicks,Impressions\n2026-02-31,1,2\n',        # nepostojeći dan
                     'Date,Clicks,Impressions\n12/17/2026,1,2\n',         # dvosmislen oblik
                     'Date,Clicks,Impressions\n2026-12-17,abc,2\n',
                     'Date,Clicks,Impressions\n2026-12-17,1.5,2\n',       # klikovi nisu ceo broj
                     'Date,Clicks,Impressions,Position\n2026-12-17,1,2,x\n',
                     'Date,Clicks,Impressions,Position\n2026-12-17,1,2,5000\n']:
            r = parse(text)
            self.assertFalse(r['ok'], text)
            self.assertTrue(r['error'])

    def test_kolone_po_zaglavlju_a_ne_po_redosledu(self):
        r = parse('Pozicija,Стопа учешћа,Приказивања,Кликови,Датум\n"11,5",3.5%,340,12,2026-12-17\n')
        self.assertTrue(r['ok'], r)
        self.assertEqual(r['rows'][0], {'dan': '2026-12-17', 'klikovi': 12, 'prikazi': 340, 'pozicija': 11.5})

    def test_ctr_sa_znakom_procenta_ne_smeta(self):
        r = parse('Datum;Klikovi;Prikazi;CTR;Pozicija\n17.12.2026.;12;340;3,5%;11,2\n')
        self.assertTrue(r['ok'], r)
        self.assertEqual(r['rows'][0], {'dan': '2026-12-17', 'klikovi': 12, 'prikazi': 340, 'pozicija': 11.2})

    def test_bez_prikaza_upisuje_nulu_a_bez_pozicije_null(self):
        r = parse('Date,Clicks\n2026-12-17,4\n')
        self.assertTrue(r['ok'], r)
        self.assertEqual(r['rows'][0], {'dan': '2026-12-17', 'klikovi': 4, 'prikazi': 0, 'pozicija': None})

    def test_dvosmislen_datum_daje_jasnu_gresku(self):
        for d in ['12/17/2026', '1/2/2026', '03/04/2026']:
            r = parse('Date,Clicks,Impressions\n%s,1,2\n' % d)
            self.assertFalse(r['ok'], d)
            self.assertIn('dvosmislen', r['error'])
            self.assertIn('Red 2', r['error'])

    def test_poruka_sadrzi_red(self):
        r = parse('Date,Clicks,Impressions\n2026-12-17,1,2\n2026-12-18,x,2\n')
        self.assertFalse(r['ok'])
        self.assertIn('Red 3', r['error'])


if __name__ == '__main__':
    unittest.main()
