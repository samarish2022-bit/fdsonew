/**
 * Шкалы начисления рейтинговых очков по положениям о рейтинге ФДСО.
 * Используется и в браузере, и на сервере.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FDSORatingScales = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  var LEVELS = ['область', 'муниципальный', 'остальные'];

  var LOWER_BRACKET = [
    [1, 180, 140, 100], [2, 130, 100, 70], [3, 100, 80, 55], [5, 75, 60, 42],
    [9, 60, 48, 34], [10, 54, 43, 30], [11, 48, 38, 27], [13, 38, 30, 22],
    [17, 26, 21, 15], [25, 18, 14, 10], [33, 10, 7, 5]
  ];

  var ALL_PLACES = [
    [180, 140, 100], [130, 100, 70], [110, 85, 58], [90, 75, 52], [82, 68, 48],
    [77, 62, 45], [73, 58, 39], [68, 52, 36], [60, 48, 34], [54, 43, 30],
    [50, 40, 28], [46, 36, 26], [42, 33, 24], [40, 31, 23], [36, 29, 21],
    [32, 27, 20], [30, 25, 18], [29, 24, 17], [28, 23, 16], [27, 22, 15],
    [26, 20, 15], [25, 19, 14], [24, 18, 13], [23, 17, 12], [22, 16, 12],
    [21, 16, 11], [20, 15, 11], [19, 15, 10], [17, 14, 10], [16, 14, 9],
    [15, 13, 9], [14, 13, 8], [13, 11, 7], [12, 10, 7], [11, 9, 6],
    [10, 8, 5], [9, 7, 5], [8, 6, 4], [7, 5, 3], [6, 4, 3]
  ].map(function (v, i) { return [i + 1].concat(v); });

  var STAGES = [
    [1, 180, 140, 100], [2, 130, 100, 70], [3, 100, 80, 55], [5, 75, 60, 42],
    [9, 45, 36, 26], [17, 22, 18, 13], [33, 10, 7, 5]
  ];

  var DOUBLES = [
    [1, 60, 54, 50], [2, 50, 44, 40], [3, 42, 36, 33], [4, 42, 36, 31],
    [5, 34, 30, 26], [6, 31, 28, 24], [7, 28, 25, 21], [9, 22, 19, 17],
    [11, 17, 15, 12], [13, 13, 11, 9], [15, 10, 7, 5], [17, 5, 3, 2]
  ];

  function build(prefix, table, offset, group) {
    return LEVELS.map(function (level, i) {
      var num = offset + i + 1;
      return {
        id: prefix + '-' + num,
        number: num,
        group: group,
        label: num + ' категория — ' + level,
        points: table.map(function (row) { return [row[0], row[i + 1]]; })
      };
    });
  }

  var SINGLES_SCALES = [].concat(
    build('single', LOWER_BRACKET, 0, 'С нижней сеткой'),
    build('single', ALL_PLACES, 3, 'Со всеми местами'),
    build('single', STAGES, 6, 'Без нижней сетки (стадии)')
  );
  var DOUBLES_SCALES = build('double', DOUBLES, 0, 'Парный разряд');

  var CATEGORIES = [
    { id: 'men', title: 'Мужской рейтинг', doubles: false, storageKey: 'fdso_men_tournaments', defaultGlobal: 'FDSO_DEFAULT_MEN_TOURNAMENTS', file: 'default-men-tournaments.js', detail: 'rating-men-detail.html' },
    { id: 'women', title: 'Женский рейтинг', doubles: false, storageKey: 'fdso_women_tournaments', defaultGlobal: 'FDSO_DEFAULT_WOMEN_TOURNAMENTS', file: 'default-women-tournaments.js', detail: 'rating-women-detail.html' },
    { id: 'men-doubles', title: 'Мужской парный рейтинг', doubles: true, storageKey: 'fdso_men_doubles_tournaments', defaultGlobal: 'FDSO_DEFAULT_MEN_DOUBLES_TOURNAMENTS', file: 'default-men-doubles-tournaments.js', detail: 'rating-men-doubles-detail.html' },
    { id: 'women-doubles', title: 'Женский парный рейтинг', doubles: true, storageKey: 'fdso_women_doubles_tournaments', defaultGlobal: 'FDSO_DEFAULT_WOMEN_DOUBLES_TOURNAMENTS', file: 'default-women-doubles-tournaments.js', detail: 'rating-women-doubles-detail.html' }
  ];

  function getCategory(id) {
    for (var i = 0; i < CATEGORIES.length; i++) if (CATEGORIES[i].id === id) return CATEGORIES[i];
    return null;
  }

  function scalesFor(categoryId) {
    var cat = getCategory(categoryId);
    if (!cat) return [];
    return cat.doubles ? DOUBLES_SCALES : SINGLES_SCALES;
  }

  function getScale(categoryId, scaleId) {
    var list = scalesFor(categoryId);
    for (var i = 0; i < list.length; i++) if (list[i].id === scaleId) return list[i];
    return null;
  }

  /**
   * Очки за место. Промежуточное место получает очки ближайшего места выше.
   * Возвращает { points, exact } или null, если места нет в шкале.
   */
  function lookup(scale, place) {
    place = parseInt(place, 10);
    if (!scale || !(place >= 1)) return null;
    var rows = scale.points;
    if (place > rows[rows.length - 1][0]) return null;
    var found = null;
    for (var i = 0; i < rows.length && rows[i][0] <= place; i++) found = rows[i];
    return found ? { points: found[1], exact: found[0] === place, from: found[0] } : null;
  }

  return {
    CATEGORIES: CATEGORIES,
    getCategory: getCategory,
    scalesFor: scalesFor,
    getScale: getScale,
    lookup: lookup
  };
});
