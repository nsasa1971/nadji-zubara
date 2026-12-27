/* Čitanje CSV-a iz Google Search Console-a (Performance, izvoz „Dijagram“) u pregledaču, za admin Pregled. Ništa se ne šalje
   dok admin ne potvrdi pregled uvoza. Ovaj fajl nema zavisnosti i radi i u Node-u (tools/test_gsc_parse.py).
   Prihvata: zaglavlja engleska (Date, Clicks, Impressions, CTR, Position) ili srpska, latinica i ćirilica (Datum/Датум, Klikovi/Кликови,
   Prikazi/Приказивања, CTR (sa ili bez znaka %, ne uvozi se), Pozicija/Позиција); kolone se nalaze po zaglavlju, ne po redosledu; bez Prikazi upisuje 0, bez Pozicije null; razdvajač zarez, tačka-zarez ili tabulator; decimalni zarez ili tačka;
   datum YYYY-MM-DD ili DD.MM.YYYY (M/D/YYYY se odbija kao dvosmislen). Vraća {ok, rows:[{dan, klikovi, prikazi, pozicija}], from, to, dup} ili {ok:false, error}. */
(function(root){
  'use strict';
  var MAX_ROWS = 5000;

  function splitCsv(text, delim){
    var rows = [], row = [], cur = '', q = false;
    for(var i = 0; i < text.length; i++){
      var ch = text[i];
      if(q){
        if(ch === '"'){ if(text[i + 1] === '"'){ cur += '"'; i++; } else q = false; }
        else cur += ch;
      } else if(ch === '"') q = true;
      else if(ch === delim){ row.push(cur); cur = ''; }
      else if(ch === '\n'){ row.push(cur); rows.push(row); row = []; cur = ''; }
      else cur += ch;
    }
    row.push(cur);
    if(row.length > 1 || row[0] !== '') rows.push(row);
    return rows;
  }

  function pickDelimiter(headerLine){
    var best = ',', bestN = -1;
    [',', ';', '\t'].forEach(function(d){
      var n = 0, q = false;
      for(var i = 0; i < headerLine.length; i++){ var c = headerLine[i]; if(c === '"') q = !q; else if(!q && c === d) n++; }
      if(n > bestN){ best = d; bestN = n; }
    });
    return best;
  }

  function norm(s){
    return String(s == null ? '' : s).replace(/^\uFEFF/, '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
  }

  function findCol(head, words){
    for(var i = 0; i < head.length; i++){
      for(var j = 0; j < words.length; j++){ if(head[i].indexOf(words[j]) >= 0) return i; }
    }
    return -1;
  }

  function parseDate(s){
    s = String(s).trim();
    var y, m, d, a;
    if((a = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s)) || (a = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s))){ y = +a[1]; m = +a[2]; d = +a[3]; }
    else if((a = /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})\.?$/.exec(s))){ d = +a[1]; m = +a[2]; y = +a[3]; }
    else return null;
    if(m < 1 || m > 12 || d < 1 || y < 2015 || y > 2100) return null;
    var dim = [31, (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
    if(d > dim) return null;
    return y + '-' + (m < 10 ? '0' : '') + m + '-' + (d < 10 ? '0' : '') + d;
  }

  // ceo broj: dozvoljeni razmaci/tačke/zarezi kao razdvajači hiljada ("1.234", "1,234", "1 234")
  function parseIntCell(s){
    s = String(s).replace(/[\u00a0\u202f\u2009]/g, ' ').trim();
    if(/^\d+$/.test(s)) return +s;
    if(/^\d{1,3}([.,\s]\d{3})+$/.test(s)) return +s.replace(/[.,\s]/g, '');
    return null;
  }

  function parsePosCell(s){
    s = String(s).replace(/[\u00a0\u202f\u2009\s]/g, '');
    if(s === '' || s === '-' || s === '\u2014') return {v: null};
    var hasDot = s.indexOf('.') >= 0, hasCom = s.indexOf(',') >= 0;
    if(hasDot && hasCom) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else if(hasCom) s = s.replace(',', '.');
    if(!/^\d+(\.\d+)?$/.test(s)) return null;
    var n = +s;
    return (n >= 0 && n <= 1000) ? {v: Math.round(n * 100) / 100} : null;
  }

  function parseGsc(text){
    text = String(text == null ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    if(!text.trim()) return {ok: false, error: 'Fajl je prazan.'};
    var firstLine = text.split('\n').filter(function(l){ return l.trim() !== ''; })[0] || '';
    var table = splitCsv(text, pickDelimiter(firstLine)).filter(function(r){ return !(r.length === 1 && r[0].trim() === ''); });
    if(table.length < 2) return {ok: false, error: 'U fajlu nema redova sa podacima.'};
    var head = table[0].map(norm);
    var cd = findCol(head, ['datum', 'date', '\u0434\u0430\u0442\u0443\u043c', 'dan']);
    var cc = findCol(head, ['klik', 'click', '\u043a\u043b\u0438\u043a']);
    var ci = findCol(head, ['prikaz', 'impress', '\u043f\u0440\u0438\u043a\u0430\u0437']);
    var cp = findCol(head, ['pozicij', 'position', '\u043f\u043e\u0437\u0438\u0446']);
    if(cd < 0 || cc < 0){
      return {ok: false, error: 'Nisu pronađene kolone Datum i Klikovi (Date, Clicks). Izvezite „Dijagram“ iz Search Console-a (Performance).'};
    }
    if(table.length - 1 > MAX_ROWS) return {ok: false, error: 'Fajl ima previše redova (najviše ' + MAX_ROWS + ').'};
    var byDay = {}, dup = 0;
    for(var i = 1; i < table.length; i++){
      var r = table[i], line = i + 1;
      var dan = parseDate(r[cd]);
      if(!dan){
        var raw = String(r[cd] == null ? '' : r[cd]).trim();
        if(/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(raw)) return {ok: false, error: 'Red ' + line + ': datum „' + raw + '“ je dvosmislen (M/D/GGGG ili D/M/GGGG). Izvezite fajl sa datumom GGGG-MM-DD ili DD.MM.GGGG.'};
        return {ok: false, error: 'Red ' + line + ': datum „' + raw + '“ nije u obliku GGGG-MM-DD ili DD.MM.GGGG.'};
      }
      var kl = parseIntCell(r[cc] == null ? '' : r[cc]);
      if(kl == null) return {ok: false, error: 'Red ' + line + ': broj klikova „' + String(r[cc] == null ? '' : r[cc]).trim() + '“ nije ceo broj.'};
      var pr = 0;
      if(ci >= 0) pr = parseIntCell(r[ci] == null ? '' : r[ci]);
      if(pr == null) return {ok: false, error: 'Red ' + line + ': broj prikaza „' + String(r[ci] == null ? '' : r[ci]).trim() + '“ nije ceo broj.'};
      var po = null;
      if(cp >= 0){
        var pp = parsePosCell(r[cp] == null ? '' : r[cp]);
        if(!pp) return {ok: false, error: 'Red ' + line + ': pozicija „' + String(r[cp]).trim() + '“ nije broj.'};
        po = pp.v;
      }
      if(byDay[dan]) dup++;
      byDay[dan] = {dan: dan, klikovi: kl, prikazi: pr, pozicija: po};
    }
    var rows = Object.keys(byDay).sort().map(function(k){ return byDay[k]; });
    if(!rows.length) return {ok: false, error: 'U fajlu nema redova sa podacima.'};
    return {ok: true, rows: rows, from: rows[0].dan, to: rows[rows.length - 1].dan, dup: dup};
  }

  var api = {parseGsc: parseGsc};
  if(typeof module !== 'undefined' && module.exports) module.exports = api;
  root.GscParse = api;
})(typeof window !== 'undefined' ? window : globalThis);
