var test = require('node:test');
var assert = require('node:assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var Scales = require('../js/rating-scales');
var D = require('../lib/dartsbase');
var Rating = require('../lib/rating');

function page(id, players) {
  return '<main><h1 class="text-center">Тест. Одиночный разряд. 01.03.2026</h1>' +
    '<div id="' + id + '" class="card"><div class="badge text-bg-secondary">x01</div><div class="badge text-bg-secondary">Одиночный разряд</div>' +
    '<div class="col col-lg-3">Дата начала</div><div class="col col-lg-9">01.03.2026</div>' +
    '<div class="col col-lg-3">Стадия</div><div class="col col-lg-9">Завершен</div></div>' +
    '<div id="players"></div>' + players + '</main>';
}

function single(id, name) {
  return '<tr id="' + id + '"><td>1</td><td><div><a href="/players/' + id + '">' + name + '</a></div></td><td>1990</td><td>КМС</td><td>Самара</td><td>Самарская область</td></tr>';
}

function stats(list) {
  return '<table id="statTable">' + list.map(function (s) { return '<tr id="' + s[0] + '"><td>' + s[2] + '</td><td>' + s[1] + '</td></tr>'; }).join('') + '</table>';
}

function load(id, html, st) {
  return D.attachPlaces(D.parseTournament(html, id), D.parseStats(st));
}

test('scales follow the regulations', function () {
  assert.strictEqual(Scales.scalesFor('men').length, 9);
  assert.strictEqual(Scales.scalesFor('men-doubles').length, 3);
  assert.strictEqual(Scales.lookup(Scales.getScale('men', 'single-1'), 1).points, 180);
  assert.strictEqual(Scales.lookup(Scales.getScale('men', 'single-2'), 10).points, 43);
  assert.strictEqual(Scales.lookup(Scales.getScale('women', 'single-5'), 40).points, 4);
  assert.strictEqual(Scales.lookup(Scales.getScale('men', 'single-9'), 17).points, 13);
  assert.deepStrictEqual(Scales.lookup(Scales.getScale('men', 'single-7'), 10), { points: 45, exact: false, from: 9 });
  assert.strictEqual(Scales.lookup(Scales.getScale('men', 'single-7'), 65), null);
  assert.strictEqual(Scales.lookup(Scales.getScale('women-doubles', 'double-2'), 13).points, 11);
  assert.strictEqual(Scales.getScale('men', 'double-1'), null);
});

test('only dartsbase tournament links are accepted', function () {
  assert.strictEqual(D.parseTournamentId('https://dartsbase.ru/tournaments/21988'), '21988');
  assert.strictEqual(D.parseTournamentId('dartsbase.ru/tournaments/12/stats'), '12');
  assert.strictEqual(D.parseTournamentId('https://example.com/tournaments/12'), null);
  assert.strictEqual(D.parseTournamentId('https://dartsbase.ru.evil.com/tournaments/12'), null);
});

test('singles places and out-of-bracket players', function () {
  var t = load('5', page('5', single('1', 'Иванов Иван⚡️') + single('2', 'Петров Пётр') + single('3', 'Сидоров Сидор')),
    stats([['1', 'Иванов Иван', 1], ['2', 'Петров Пётр', 2], ['3', 'Сидоров Сидор', 999]]));
  assert.strictEqual(t.date, '01.03.2026');
  assert.strictEqual(t.entries[0].players[0].name, 'Иванов Иван');
  var m = D.mergeTournaments([t]);
  assert.deepStrictEqual(m.entries.map(function (e) { return e.place; }), [1, 2, 3]);
  assert.ok(m.entries[2].derived);
});

test('pairs get the pair place', function () {
  function member(id, name) { return '<tr id="' + id + '"><td><div class="d-flex"><div>' + name + '</div></div></td><td>1980</td><td>МС</td><td>Самара</td><td>Самарская область</td></tr>'; }
  var html = page('6', '<div class="card mb-2"><b>1.</b> <b>Иванов-Петров</b>' + member('1', 'Иванов Иван') + member('2', 'Петров Пётр') + '</div>');
  var t = load('6', html, stats([['900', 'Иванов-Петров', 1]]));
  assert.ok(t.teams);
  assert.strictEqual(t.entries[0].place, 1);
  assert.strictEqual(t.entries[0].players.length, 2);
});

test('qualification and playoff merge', function () {
  var q = load('7', page('7', single('1', 'А А') + single('2', 'Б Б') + single('3', 'В В')), stats([['1', '', 999], ['2', '', 999], ['3', '', 999]]));
  var p = load('8', page('8', single('1', 'А А') + single('2', 'Б Б')), stats([['1', '', 2], ['2', '', 1]]));
  var m = D.mergeTournaments([q, p]);
  assert.strictEqual(m.primary.id, '8');
  assert.deepStrictEqual(m.entries.map(function (e) { return e.players[0].id + ':' + e.place; }), ['2:1', '1:2', '3:3']);
});

test('saving a tournament recalculates and persists the rating', function () {
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdso-rating-'));
  var store = Rating.createStore(path.join(__dirname, '..'), path.join(dir, 'rating.json'));
  var before = store.read().categories.men;
  var leader = before.rows[0].name;
  var input = {
    category: 'men', scale: 'single-1', date: '01.03.2026', title: 'Тест', sources: ['100'],
    results: [{ name: leader, place: 1, points: 180, dbId: '749' }, { name: 'Новиков Новый', place: 2, points: 130 }]
  };
  var after = store.saveTournament(input);
  assert.strictEqual(after.dates[after.dates.length - 1], '01.03.2026');
  assert.strictEqual(after.rows.length, before.rows.length + 1);
  var row = after.rows.filter(function (r) { return r.name === leader; })[0];
  var i = (after.dates.length - 1) * 2;
  assert.deepStrictEqual(row.cells.slice(i, i + 2), ['1', '180']);
  assert.strictEqual(+row.cells[row.cells.length - 2], +before.rows[0].cells[before.rows[0].cells.length - 2] + 180);
  assert.throws(function () { store.saveTournament(input); }, /уже есть/);
  assert.throws(function () { store.saveTournament(Object.assign({}, input, { date: '02.03.2026' })); }, /уже внесён/);
  var replaced = store.saveTournament(Object.assign({}, input, { replace: true, results: [input.results[0]] }));
  var newbie = replaced.rows.filter(function (r) { return r.name === 'Новиков Новый'; })[0];
  assert.strictEqual(newbie.cells[i], '');
  var match = Rating.createMatcher(store.read(), 'men', []);
  assert.strictEqual(match({ id: '749', name: 'Другое Имя' }).name, leader);
  assert.strictEqual(match({ id: '1', name: leader.split(' ').slice(0, 2).join(' ') }).name, leader);
  fs.rmSync(dir, { recursive: true, force: true });
});
