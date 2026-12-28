/**
 * Чтение участников и мест турнира с публичных страниц dartsbase.ru.
 */
var https = require('https');

var HOST = 'dartsbase.ru';
var MAX_BYTES = 8 * 1024 * 1024;
var NO_PLACE = 999;
// Параллельные соединения с ДартсБазой часто зависают, поэтому запросы идут по одному.
var agent = new https.Agent({ keepAlive: true, maxSockets: 1, family: 4 });

function decodeEntities(s) {
  var named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', mdash: '—', ndash: '–' };
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, function (all, code) {
    if (code.charAt(0) === '#') {
      var n = code.charAt(1).toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
    }
    var key = code.toLowerCase();
    return Object.prototype.hasOwnProperty.call(named, key) ? named[key] : all;
  });
}

function text(html) {
  return decodeEntities(String(html || '').replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ').trim();
}

function cleanName(s) {
  return String(s || '').normalize('NFC').replace(/[^\p{L}\s'’.-]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function cells(rowHtml) {
  var out = [];
  var re = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
  var m;
  while ((m = re.exec(rowHtml))) out.push(m[1]);
  return out;
}

function rows(html) {
  var out = [];
  var re = /<tr\b[^>]*\bid="(\d+)"[^>]*>([\s\S]*?)<\/tr>/gi;
  var m;
  while ((m = re.exec(html))) out.push({ id: m[1], cells: cells(m[2]) });
  return out;
}

function parseTournamentId(input) {
  var s = String(input || '').trim();
  if (/^\d{1,9}$/.test(s)) return s;
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  var url;
  try { url = new URL(s); } catch (e) { return null; }
  var host = url.hostname.toLowerCase();
  if (host !== HOST && host !== 'www.' + HOST) return null;
  var m = url.pathname.match(/^\/tournaments\/(\d{1,9})(?:\/|$)/);
  return m ? m[1] : null;
}

function field(html, label) {
  var re = new RegExp('<div class="col[^"]*">\\s*' + label + '\\s*</div>\\s*<div class="col[^"]*">([\\s\\S]*?)</div>');
  var m = html.match(re);
  return m ? text(m[1]) : '';
}

function player(id, c, offset) {
  var nameCell = c[offset] || '';
  var link = nameCell.match(/<a\b[^>]*href="\/players\/\d+"[^>]*>([\s\S]*?)<\/a>/i);
  var first = nameCell.match(/<div>\s*([^<]+?)\s*<\/div>/i);
  var raw = link ? text(link[1]) : (first ? text(first[1]) : text(nameCell));
  return {
    id: id,
    name: cleanName(raw),
    birthYear: text(c[offset + 1]),
    rank: text(c[offset + 2]),
    city: text(c[offset + 3]),
    region: text(c[offset + 4])
  };
}

function parseTournament(html, id) {
  var main = html.indexOf('<main') >= 0 ? html.slice(html.indexOf('<main')) : html;
  main = main.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  var h1 = main.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  var date = field(main, 'Дата начала');
  if (!h1 || !date) return null;

  var badges = [];
  var cardStart = main.indexOf('id="' + id + '"');
  var card = cardStart >= 0 ? main.slice(cardStart, cardStart + 3000) : '';
  var bre = /<div class="badge[^"]*">([^<]*)<\/div>/g;
  var b;
  while ((b = bre.exec(card))) badges.push(text(b[1]));

  var start = main.indexOf('id="players"');
  var body = start >= 0 ? main.slice(start) : main;
  var footer = body.indexOf('<footer');
  if (footer >= 0) body = body.slice(0, footer);

  var entries = [];
  var teamRe = /<b>\s*\d+\.\s*<\/b>\s*<b>([\s\S]*?)<\/b>/g;
  var heads = [];
  var t;
  while ((t = teamRe.exec(body))) heads.push({ name: text(t[1]), at: t.index });

  if (heads.length) {
    heads.forEach(function (h, i) {
      var chunk = body.slice(h.at, i + 1 < heads.length ? heads[i + 1].at : body.length);
      var members = rows(chunk).map(function (r) { return player(r.id, r.cells, 0); }).filter(function (p) { return p.name; });
      if (members.length) entries.push({ key: 'team:' + i, team: h.name, players: members });
    });
  } else {
    rows(body).forEach(function (r) {
      if (r.cells.length < 2) return;
      var p = player(r.id, r.cells, 1);
      if (p.name) entries.push({ key: p.id, team: '', players: [p] });
    });
  }

  return {
    id: id,
    url: 'https://' + HOST + '/tournaments/' + id,
    title: text(h1[1]),
    date: date,
    stage: field(main, 'Стадия'),
    type: field(main, 'Тип турнира'),
    discipline: badges[1] || '',
    teams: heads.length > 0,
    entries: entries
  };
}

function parseStats(html) {
  var start = html.indexOf('id="statTable"');
  if (start < 0) return null;
  var end = html.indexOf('</table>', start);
  var table = html.slice(start, end < 0 ? html.length : end);
  return rows(table).map(function (r) {
    var place = parseInt(text(r.cells[0]), 10);
    return { id: r.id, name: text(r.cells[1]), place: place > 0 ? place : null };
  });
}

function attachPlaces(tournament, stats) {
  var byId = {};
  var byName = {};
  (stats || []).forEach(function (s) {
    byId[s.id] = s.place;
    byName[s.name.toLowerCase()] = s.place;
  });
  tournament.entries.forEach(function (e) {
    var place = tournament.teams ? byName[e.team.toLowerCase()] : byId[e.key];
    e.place = place || null;
  });
  return tournament;
}

function hasPlace(place) {
  return place != null && place > 0 && place < NO_PLACE;
}

/** Объединяет несколько турниров (например, квалификацию и плей-офф) в один протокол. */
function mergeTournaments(list) {
  var warnings = [];
  var primary = list[0];
  var best = -1;
  list.forEach(function (t) {
    var n = t.entries.filter(function (e) { return hasPlace(e.place); }).length;
    if (n > best) { best = n; primary = t; }
  });

  var merged = [];
  var index = {};
  var order = [primary].concat(list.filter(function (t) { return t !== primary; }));
  var conflicts = 0;
  order.forEach(function (t) {
    t.entries.forEach(function (e) {
      var ids = e.players.map(function (p) { return p.id; });
      var existing = null;
      ids.forEach(function (id) { if (index[id]) existing = index[id]; });
      if (existing) {
        if (hasPlace(e.place)) {
          if (!hasPlace(existing.place)) existing.place = e.place;
          else if (existing.place !== e.place) conflicts++;
        }
        return;
      }
      var entry = { team: e.team, players: e.players, place: e.place, source: t.id };
      merged.push(entry);
      ids.forEach(function (id) { index[id] = entry; });
    });
  });

  list.forEach(function (t) {
    if (t.stage && !/^заверш/i.test(t.stage)) {
      warnings.push('Турнир №' + t.id + ' ещё не завершён в ДартсБазе (стадия «' + t.stage + '»).');
    }
    if (t.statsMissing) warnings.push('Не удалось загрузить статистику турнира №' + t.id + ', места из него не получены.');
  });
  if (conflicts) warnings.push('У ' + conflicts + ' участников разные места в указанных турнирах. Взяты места из турнира №' + primary.id + '.');

  var placed = merged.filter(function (e) { return hasPlace(e.place); });
  var rest = merged.length - placed.length;
  if (!placed.length) {
    merged.forEach(function (e) { e.place = null; e.derived = false; });
    warnings.push('В ДартсБазе нет мест для этого соревнования. Заполните места вручную.');
  } else if (rest) {
    var maxPlace = Math.max.apply(null, placed.map(function (e) { return e.place; }));
    var next = Math.max(placed.length + 1, maxPlace + 1);
    merged.forEach(function (e) {
      if (!hasPlace(e.place)) { e.place = next; e.derived = true; }
    });
    warnings.push('Участникам без места в сетке (' + rest + ') проставлено ' + next + '-е место.');
  }

  merged.sort(function (a, b) { return (a.place || 1e9) - (b.place || 1e9); });
  return { primary: primary, entries: merged, warnings: warnings };
}

function getOnce(path, timeoutMs, redirects) {
  return new Promise(function (resolve, reject) {
    var req = https.get({
      host: HOST,
      path: path,
      agent: agent,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FDSO-rating-import)', 'Accept': 'text/html' }
    }, function (res) {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        var next = new URL(res.headers.location, 'https://' + HOST + path);
        if (redirects <= 0 || (next.hostname !== HOST && next.hostname !== 'www.' + HOST)) {
          return reject(new Error('Неожиданное перенаправление ДартсБазы'));
        }
        return getOnce(next.pathname + next.search, timeoutMs, redirects - 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        var err = new Error('ДартсБаза ответила кодом ' + res.statusCode);
        err.status = res.statusCode;
        return reject(err);
      }
      var chunks = [];
      var size = 0;
      res.on('data', function (c) {
        size += c.length;
        if (size > MAX_BYTES) { req.destroy(new Error('Слишком большой ответ ДартсБазы')); return; }
        chunks.push(c);
      });
      res.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')); });
      res.on('error', reject);
    });
    var timer = null;
    req.on('socket', function () {
      timer = setTimeout(function () { req.destroy(new Error('ДартсБаза не ответила вовремя')); }, timeoutMs);
    });
    req.on('close', function () { clearTimeout(timer); });
    req.on('error', reject);
  });
}

async function fetchPage(path, attempts, timeoutMs) {
  var last;
  for (var i = 0; i < (attempts || 3); i++) {
    try {
      return await getOnce(path, timeoutMs || (i === 0 ? 4000 : 10000), 3);
    } catch (e) {
      last = e;
      if (e.status && e.status < 500 && e.status !== 429) break;
      await new Promise(function (r) { setTimeout(r, 400 * (i + 1)); });
    }
  }
  throw last;
}

async function loadTournament(id, get) {
  get = get || fetchPage;
  var statsPromise = get('/tournaments/' + id + '/stats').then(parseStats, function () { return null; });
  var html = await get('/tournaments/' + id);
  var t = parseTournament(html, id);
  if (!t) throw new Error('Турнир №' + id + ' не найден в ДартсБазе');
  var stats = await statsPromise;
  t.statsMissing = !stats;
  return attachPlaces(t, stats);
}

async function loadFullName(id, get) {
  get = get || function (p) { return fetchPage(p, 2, 4000); };
  try {
    var html = await get('/players/' + id);
    var m = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    return m ? cleanName(text(m[1])) : '';
  } catch (e) {
    return '';
  }
}

module.exports = {
  parseTournamentId: parseTournamentId,
  parseTournament: parseTournament,
  parseStats: parseStats,
  attachPlaces: attachPlaces,
  mergeTournaments: mergeTournaments,
  loadTournament: loadTournament,
  loadFullName: loadFullName,
  cleanName: cleanName
};
