# -*- coding: utf-8 -*-
"""Testovi zaštite toka rada (tools/guard_changed.py) i godine u podnožju statičnih stranica (tools/build_pages.py)."""
import datetime
import re
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'tools'))
import guard_changed  # noqa: E402


def pages(n):
    return ['grad%d/ordinacija/index.html' % i for i in range(n)]


class Guard(unittest.TestCase):
    def test_tacno_400_prolazi_a_401_staje(self):
        self.assertTrue(guard_changed.check(pages(400), 400)[0])
        ok, msgs = guard_changed.check(pages(401), 400)
        self.assertFalse(ok)
        self.assertTrue(any('401 > 400' in m for m in msgs))

    def test_ogromna_promena_staje_na_400_a_prolazi_sa_allow_many(self):
        names = pages(2726) + ['data/new-clinics.json', 'sitemap.xml']
        self.assertFalse(guard_changed.check(names, 400)[0])
        self.assertTrue(guard_changed.check(names, 5000)[0])
        self.assertFalse(guard_changed.check(pages(5001), 5000)[0])

    def test_neocekivani_fajl_staje_uvek(self):
        for limit in (400, 5000):
            for bad in ['js/admin.js', 'tools/__pycache__/x.pyc', 'css/style.css', 'a/b/c/d/index.html']:
                ok, msgs = guard_changed.check(pages(3) + [bad], limit)
                self.assertFalse(ok, bad)
                self.assertIn(bad, msgs)

    def test_dozvoljene_putanje(self):
        for good in ['index.html', 'sitemap.xml', 'robots.txt', 'js/static-paths.js', 'data/new-clinics.json',
                     'beograd/index.html', 'beograd/ordinacija/index.html', 'beograd/a/b/index.html']:
            self.assertTrue(guard_changed.check([good], 400)[0], good)

    def test_cli_izlazni_kod(self):
        run = lambda names, limit: subprocess.run([sys.executable, str(ROOT / 'tools' / 'guard_changed.py'), str(limit)],
                                                  input='\n'.join(names), capture_output=True, text=True).returncode
        self.assertEqual(run(pages(400), 400), 0)
        self.assertEqual(run(pages(401), 400), 1)
        self.assertEqual(run(pages(401), 5000), 0)
        self.assertEqual(run(['js/admin.js'], 5000), 1)


class GodinaUPodnozju(unittest.TestCase):
    """Godina se ne upisuje u statične stranice: promena godine ne sme da promeni nijedan generisani fajl."""

    def test_podnozje_bez_godine(self):
        import build_pages
        build_pages._CHROME = None
        foot = build_pages.chrome()[1]
        self.assertIn('data-year', foot)
        self.assertNotRegex(foot, r'©\s*(<[^>]*>\s*)*\d{4}')
        self.assertNotIn(str(datetime.date.today().year), foot)

    def test_isto_podnozje_bez_obzira_na_datum(self):
        import build_pages
        real = build_pages.datetime
        outs = []
        try:
            for year in (2026, 2027, 2031):
                class FakeDate(datetime.date):
                    @classmethod
                    def today(cls, y=year):
                        return datetime.date(y, 1, 1)
                fake = type('D', (), {'date': FakeDate, 'datetime': datetime.datetime, 'timedelta': datetime.timedelta})
                build_pages.datetime = fake
                build_pages._CHROME = None
                outs.append(build_pages.chrome()[1])
        finally:
            build_pages.datetime = real
            build_pages._CHROME = None
        self.assertEqual(outs[0], outs[1])
        self.assertEqual(outs[1], outs[2])

    def test_js_popunjava_godinu(self):
        self.assertIn('[data-year]', (ROOT / 'js' / 'main.js').read_text(encoding='utf-8'))


if __name__ == '__main__':
    unittest.main()
