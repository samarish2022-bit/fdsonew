/**
 * Хранение и пересчёт рейтинга на сервере.
 */
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var Scales = require('../js/rating-scales.js');

function badRequest(message, status) {
  var e = new Error(message);
  e.status = status || 400;
  return e;
}

function sumExcludingTwoSmallest(points) {
  var arr = points.map(function (v) { return parseInt(v, 10) || 0; }).sort(function (a, b) { return a - b; });
  arr = arr.length > 2 ? arr.slice(2) : [];
  return arr.reduce(function (s, n) { return s + n; }, 0);
}

function nameKey(name) {
  var words = String(name || '').toLowerCase().replace(/ё/g, 'е').match(/[\p{L}]+(?:-[\p{L}]+)*/gu) || [];
  return words.slice(0, 2).join(' ');
}

function fullKey(name) {
  return String(name || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
}

function dateValue(d) {
  var m = String(d || '').match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!m) return null;
  var dt = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  if (dt.getUTCDate() !== +m[1] || dt.getUTCMonth() !== +m[2] - 1) return null;
  return dt.getTime();
}

function str(v, max) {
  return v == null ? '' : String(v).trim().slice(0, max || 200);
}

/** Пересчитывает суммы и места, сортирует строки. */
function recalculate(data) {
  var dates = (data.dates || []).map(function (d) { return str(d, 40); });
  var width = dates.length * 2;
  var rows = (data.rows || []).map(function (row) {
    var src = Array.isArray(row.cells) ? row.cells : [];
    var cells = [];
    var points = [];
    for (var i = 0; i < width; i++) {
      cells.push(str(src[i], 12));
      if (i % 2) points.push(cells[i]);
    }
    var sum = points.reduce(function (s, v) { return s + (parseInt(v, 10) || 0); }, 0);
    var sum75 = sumExcludingTwoSmallest(points);
    cells.push(String(sum), String(sum75));
    return { name: str(row.name), cells: cells, sum75: sum75 };
  }).filter(function (r) { return r.name; });
  rows.sort(function (a, b) { return b.sum75 - a.sum75; });
  return {
    dates: dates,
    rows: rows.map(function (r, i) { return { rank: String(i + 1), name: r.name, cells: r.cells }; }),
    tournaments: (data.tournaments || []).filter(function (t) { return dates.indexOf(t.date) >= 0; })
  };
}

function createStore(rootDir, file) {
  file = file || path.join(rootDir, 'data', 'rating.json');
  var defaults = null;

  function loadDefaults() {
    if (defaults) return defaults;
    defaults = {};
    Scales.CATEGORIES.forEach(function (cat) {
      var ctx = { window: {} };
      vm.runInNewContext(fs.readFileSync(path.join(rootDir, 'js', cat.file), 'utf8'), ctx);
      var d = ctx.window[cat.defaultGlobal] || { dates: [], rows: [] };
      defaults[cat.id] = { dates: d.dates, rows: d.rows, tournaments: [] };
    });
    return defaults;
  }

  function read() {
    var stored = {};
    if (fs.existsSync(file)) stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    var cats = stored.categories || {};
    var out = { categories: {}, players: stored.players || {} };
    Scales.CATEGORIES.forEach(function (cat) {
      out.categories[cat.id] = cats[cat.id] || JSON.parse(JSON.stringify(loadDefaults()[cat.id]));
      if (!out.categories[cat.id].tournaments) out.categories[cat.id].tournaments = [];
    });
    return out;
  }

  function write(state) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    var tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
    fs.renameSync(tmp, file);
  }

  function requireCategory(id) {
    var cat = Scales.getCategory(id);
    if (!cat) throw badRequest('Неизвестный рейтинг');
    return cat;
  }

  function saveTable(categoryId, data) {
    requireCategory(categoryId);
    if (!data || !Array.isArray(data.dates) || !Array.isArray(data.rows)) throw badRequest('Неверный формат таблицы');
    var state = read();
    var next = recalculate({ dates: data.dates, rows: data.rows, tournaments: state.categories[categoryId].tournaments });
    if (!next.rows.length) throw badRequest('Нельзя сохранить пустую таблицу рейтинга');
    state.categories[categoryId] = next;
    write(state);
    return next;
  }

  function saveTournament(input) {
    var cat = requireCategory(input.category);
    var date = str(input.date, 10);
    var when = dateValue(date);
    if (when == null) throw badRequest('Укажите дату соревнования');
    var scale = Scales.getScale(cat.id, input.scale);
    if (!scale) throw badRequest('Выберите категорию соревнования');
    var results = Array.isArray(input.results) ? input.results : [];
    if (!results.length) throw badRequest('В таблице нет участников');
    if (results.length > 1000) throw badRequest('Слишком много участников');

    var seen = {};
    var clean = results.map(function (r, i) {
      var name = str(r && r.name).replace(/\s+/g, ' ');
      if (!name) throw badRequest('Строка ' + (i + 1) + ': не указан участник');
      var key = fullKey(name);
      if (seen[key]) throw badRequest('Участник указан дважды: ' + name);
      seen[key] = true;
      var place = String(r.place == null ? '' : r.place).trim();
      var points = String(r.points == null ? '' : r.points).trim();
      if (!/^\d{1,4}$/.test(place) || +place < 1) throw badRequest(name + ': укажите место');
      if (!/^\d{1,5}$/.test(points)) throw badRequest(name + ': укажите очки');
      var dbId = /^\d{1,12}$/.test(String(r.dbId || '')) ? String(r.dbId) : '';
      return { name: name, place: String(+place), points: String(+points), dbId: dbId };
    });

    var sources = (Array.isArray(input.sources) ? input.sources : []).map(String).filter(function (s) { return /^\d{1,9}$/.test(s); }).slice(0, 10);
    var state = read();
    var table = state.categories[cat.id];
    var dates = table.dates.slice();
    var rows = table.rows.map(function (r) {
      var cells = [];
      for (var i = 0; i < dates.length * 2; i++) cells.push(r.cells && r.cells[i] != null ? r.cells[i] : '');
      return { name: r.name, cells: cells };
    });

    var dup = table.tournaments.filter(function (t) {
      return t.date !== date && (t.sources || []).some(function (s) { return sources.indexOf(s) >= 0; });
    })[0];
    if (dup) throw badRequest('Этот турнир ДартсБазы уже внесён в рейтинг за ' + dup.date, 409);

    var idx = dates.indexOf(date);
    if (idx >= 0 && !input.replace) {
      var err = badRequest('В рейтинге уже есть соревнование за ' + date, 409);
      err.code = 'exists';
      throw err;
    }
    if (idx < 0) {
      idx = dates.length;
      for (var i = 0; i < dates.length; i++) {
        var v = dateValue(dates[i]);
        if (v != null && v > when) { idx = i; break; }
      }
      dates.splice(idx, 0, date);
      rows.forEach(function (r) { r.cells.splice(idx * 2, 0, '', ''); });
    } else {
      rows.forEach(function (r) { r.cells[idx * 2] = ''; r.cells[idx * 2 + 1] = ''; });
    }

    var byName = {};
    rows.forEach(function (r) { byName[fullKey(r.name)] = r; });
    clean.forEach(function (res) {
      var row = byName[fullKey(res.name)];
      if (!row) {
        row = { name: res.name, cells: [] };
        for (var j = 0; j < dates.length * 2; j++) row.cells.push('');
        rows.push(row);
        byName[fullKey(res.name)] = row;
      }
      row.cells[idx * 2] = res.place;
      row.cells[idx * 2 + 1] = res.points;
      if (res.dbId) state.players[res.dbId] = row.name;
    });

    var tournaments = table.tournaments.filter(function (t) { return t.date !== date; });
    tournaments.push({
      date: date,
      title: str(input.title, 300),
      scale: scale.id,
      sources: sources,
      updatedAt: new Date().toISOString()
    });
    var next = recalculate({ dates: dates, rows: rows, tournaments: tournaments });
    state.categories[cat.id] = next;
    write(state);
    return next;
  }

  function top(limit) {
    var state = read();
    var out = {};
    Scales.CATEGORIES.forEach(function (cat) {
      var t = recalculate(state.categories[cat.id]);
      out[cat.id] = t.rows.slice(0, limit || 3).map(function (r) {
        return { name: r.name, points: parseInt(r.cells[r.cells.length - 1], 10) || 0 };
      });
    });
    return out;
  }

  return { read: read, saveTable: saveTable, saveTournament: saveTournament, top: top };
}

/** Подбирает имя участника из рейтинга сайта. */
function createMatcher(state, categoryId, people) {
  var cat = Scales.getCategory(categoryId);
  function index(names) {
    var map = {};
    names.forEach(function (n) {
      var k = nameKey(n);
      if (!k) return;
      map[k] = map[k] || [];
      if (map[k].indexOf(n) < 0) map[k].push(n);
    });
    return map;
  }
  var own = state.categories[cat.id].rows.map(function (r) { return r.name; });
  var ownIdx = index(own);
  var ownFull = {};
  own.forEach(function (n) { ownFull[fullKey(n)] = n; });

  var others = [];
  var sameGender = cat.id.split('-')[0];
  Scales.CATEGORIES.forEach(function (c) {
    if (c.id !== cat.id && c.id.split('-')[0] === sameGender) {
      state.categories[c.id].rows.forEach(function (r) { others.push(r.name); });
    }
  });
  (people || []).forEach(function (p) { if (p && p.name) others.push(String(p.name).trim()); });
  var otherIdx = index(others);

  return function (player) {
    var remembered = state.players[player.id];
    if (remembered) {
      var hit = ownFull[fullKey(remembered)];
      if (hit) return { name: hit, match: 'exact' };
      return { name: remembered, match: 'new' };
    }
    var k = nameKey(player.name);
    var list = ownIdx[k] || [];
    if (list.length === 1) return { name: list[0], match: 'name' };
    if (list.length > 1) return { name: player.name, match: 'ambiguous' };
    var alt = otherIdx[k] || [];
    if (alt.length) {
      var longest = alt.slice().sort(function (a, b) { return b.length - a.length; })[0];
      return { name: longest, match: 'new' };
    }
    return { name: player.name, match: 'unknown' };
  };
}

module.exports = {
  createStore: createStore,
  createMatcher: createMatcher,
  recalculate: recalculate,
  nameKey: nameKey
};
