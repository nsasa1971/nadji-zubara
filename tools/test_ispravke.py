# -*- coding: utf-8 -*-
"""Testovi (bez mreže) za trajne ispravke uvezenih ordinacija (tools/ispravke.py i njihova primena u build-u)."""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ispravke as ix
import build_pages as bp

ID = 'imp-stomatoloska-ordinacija-dr-ljiljana-milutinovic-valjevo'


def write(d, obj):
    p = Path(d) / 'f.json'
    p.write_text(json.dumps(obj), encoding='utf-8')
    return p


class Fixes(unittest.TestCase):
    def test_valid_and_ignored_fields(self):
        with tempfile.TemporaryDirectory() as d:
            w = []
            fx = ix.load_fixes(write(d, {'_opis': 'komentar', ID: {'phone': '+381 14 222425', 'napomena': 'x'}}), warn=w.append)
        self.assertEqual(fx, {ID: {'phone': '+381 14 222425'}})
        self.assertEqual(w, [])

    def test_invalid_entries_skipped_with_warning(self):
        bad = {ID: {'phone': '014 222 425'}, 'imp-x-ada': {'email': 'a@b.rs'}, 'xyz': {'phone': '+381 11 1234567'},
               'imp-ok-ada': {'phone': '+381 11 1234567'}, 'imp-kratak-ada': {'phone': '+381 14 2224'}, 'imp-web-ada': {'website': 'javascript:alert(1)'}}
        with tempfile.TemporaryDirectory() as d:
            w = []
            fx = ix.load_fixes(write(d, bad), warn=w.append)
            self.assertEqual(list(fx), ['imp-ok-ada'])
            self.assertEqual(len(w), 5)
            with self.assertRaises(ValueError):
                ix.load_fixes(write(d, bad), strict=True)

    def test_missing_and_broken_file(self):
        self.assertEqual(ix.load_fixes('/nonexistent/x.json'), {})
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / 'f.json'
            p.write_text('{nije json', encoding='utf-8')
            w = []
            self.assertEqual(ix.load_fixes(p, warn=w.append), {})
            self.assertEqual(len(w), 1)
            p.write_text('[1]', encoding='utf-8')
            self.assertEqual(ix.load_fixes(p, warn=w.append), {})

    def test_apply_fixes(self):
        recs = [{'id': 'a', 'phone': '', 'website': '#'}, {'id': 'b', 'phone': '+381 11 1111111', 'website': 'https://x.rs'}]
        w = []
        n = ix.apply_fixes(recs, {'a': {'phone': '+381 14 222425'}, 'b': {'website': ''}, 'nema': {'phone': '+381 11 1234567'}}, warn=w.append)
        self.assertEqual(n, 2)
        self.assertEqual(recs[0]['phone'], '+381 14 222425')
        self.assertEqual(recs[1]['website'], '#')       # prazan sajt u podacima je '#'
        self.assertEqual(len(w), 1)

    def test_js_file_is_deterministic(self):
        fx = {'imp-b-ada': {'phone': '+381 11 1234567'}, 'imp-a-ada': {'name': 'Ime Š'}}
        t = ix.js_text(fx)
        self.assertEqual(t, ix.js_text(dict(reversed(list(fx.items())))))
        self.assertIn('const IMPORTED_FIXES = {', t)
        self.assertLess(t.index('imp-a-ada'), t.index('imp-b-ada'))
        self.assertIn('Ime Š', t)


class Build(unittest.TestCase):
    def test_real_fixes_file_is_valid(self):
        fx = ix.load_fixes(strict=True)    # data/ispravke-uvezenih.json mora biti ispravan
        self.assertIn(ID, fx)

    def test_build_applies_phone(self):
        old = ix.FIXES_PATH
        with tempfile.TemporaryDirectory() as d:
            ix.FIXES_PATH = write(d, {ID: {'phone': '+381 14 222425'}})
            try:
                c = {x['id']: x for x in bp.load_clinics()}[ID]
            finally:
                ix.FIXES_PATH = old
        self.assertEqual(c['phone'], '+381 14 222425')
        self.assertEqual(c['phone_raw'], '+381 14 222425')

    def test_build_without_fix_leaves_phone_empty(self):
        old = ix.FIXES_PATH
        with tempfile.TemporaryDirectory() as d:
            ix.FIXES_PATH = write(d, {})
            try:
                c = {x['id']: x for x in bp.load_clinics()}[ID]
            finally:
                ix.FIXES_PATH = old
        self.assertEqual(c['phone'], '')      # js/imported-clinics.js nema ručnu izmenu; ispravka dolazi samo iz JSON-a

    def test_generated_js_matches_json(self):
        self.assertEqual(ix.FIXES_JS.read_text(encoding='utf-8'), ix.js_text(ix.load_fixes(strict=True)))


if __name__ == '__main__':
    unittest.main()
