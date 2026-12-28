/**
 * Общая логика рейтинга ФДСО:
 * - сводные таблицы (место / участник / очки) на rating.html
 * - детализация турниров на rating-*-detail.html
 */
(function (global) {
  'use strict';

  function escapeHtml(s) {
    if (s == null || s === '') return '';
    var div = document.createElement('div');
    div.textContent = s;
    return div.innerHTML;
  }

  /** Сумма очков за вычетом двух наименьших (пустые = 0). */
  function sumExcludingTwoSmallest(pointValues) {
    var arr = (pointValues || []).map(function (v) { return parseInt(v, 10) || 0; });
    arr.sort(function (a, b) { return a - b; });
    if (arr.length > 2) arr = arr.slice(2);
    else arr = [];
    return arr.reduce(function (s, n) { return s + n; }, 0);
  }

  var CATEGORY_BY_KEY = {
    fdso_men_tournaments: 'men',
    fdso_women_tournaments: 'women',
    fdso_men_doubles_tournaments: 'men-doubles',
    fdso_women_doubles_tournaments: 'women-doubles'
  };
  var serverData = null;

  /** Загружает опубликованный рейтинг с сервера. */
  function fetchServerData() {
    if (!/^https?:$/.test(location.protocol) || typeof fetch !== 'function') return Promise.resolve(null);
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 8000);
    return fetch('/api/rating', { cache: 'no-cache', signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (data) {
        clearTimeout(timer);
        serverData = data;
        return data;
      });
  }

  /**
   * Данные турниров: сервер → window[defaultGlobal] → null
   * @param {string} storageKey
   * @param {string} defaultGlobal
   */
  function loadTournamentData(storageKey, defaultGlobal) {
    var data = serverData && serverData[CATEGORY_BY_KEY[storageKey]];
    if (!data || !data.rows || !data.rows.length) data = global[defaultGlobal];
    return data && data.rows && data.rows.length ? data : null;
  }

  function hideWhileLoading(selector) {
    var els = Array.prototype.slice.call(document.querySelectorAll(selector));
    els.forEach(function (el) { el.style.visibility = 'hidden'; });
    return function () { els.forEach(function (el) { el.style.visibility = ''; }); };
  }

  function notifyRendered() {
    try { global.dispatchEvent(new CustomEvent('fdso:rating-rendered')); } catch (e) { /* ignore */ }
  }

  /** Топ / полный список по «Сумма 75%». */
  function rankPlayers(data, limit) {
    if (!data || !data.rows || !data.rows.length) return [];
    var dates = data.dates || [];
    var cellCount = (dates.length * 2) + 2;
    var items = data.rows.map(function (row) {
      var cells = (row.cells || []).slice();
      while (cells.length < cellCount) cells.push('');
      var points = [];
      for (var i = 1; i < cellCount - 2; i += 2) points.push(cells[i]);
      return { name: row.name || '', sum75: sumExcludingTwoSmallest(points) };
    });
    items.sort(function (a, b) { return b.sum75 - a.sum75; });
    if (typeof limit === 'number' && limit > 0) return items.slice(0, limit);
    return items;
  }

  function placeIconHtml(place) {
    if (place === 1) return '<i data-lucide="trophy" aria-hidden="true"></i> ';
    if (place === 2 || place === 3) return '<i data-lucide="medal" aria-hidden="true"></i> ';
    return '';
  }

  function placeClassName(place) {
    var cls = 'rating-place';
    if (place === 1) cls += ' rating-place-1';
    else if (place === 2) cls += ' rating-place-2';
    else if (place === 3) cls += ' rating-place-3';
    return cls;
  }

  /**
   * Сводная таблица рейтинга.
   * opts: { storageKey, defaultGlobal, panelSelector }
   */
  function renderSummary(opts) {
    var tbody = document.querySelector(opts.panelSelector + ' .rating-table tbody');
    if (!tbody) return false;
    var data = loadTournamentData(opts.storageKey, opts.defaultGlobal);
    if (!data) return false;

    var items = rankPlayers(data);
    tbody.innerHTML = items.map(function (item, idx) {
      var place = idx + 1;
      return (
        '<tr><td><span class="' + placeClassName(place) + '">' +
        placeIconHtml(place) + place + '</span></td><td>' +
        escapeHtml(item.name) + '</td><td>' + item.sum75 +
        '</td><td><span class="rating-change rating-change-none">—</span></td></tr>'
      );
    }).join('');
    return true;
  }

  /**
   * Детализация турниров.
   * opts: {
   *   storageKey, defaultGlobal,
   *   theadDatesId, tbodyId,
   *   nameHeader,
   *   theadMoId?  // опционально: строка М/О
   * }
   */
  function renderDetail(opts) {
    var data = loadTournamentData(opts.storageKey, opts.defaultGlobal);
    if (!data) return false;

    var theadDates = document.getElementById(opts.theadDatesId);
    var tbody = document.getElementById(opts.tbodyId);
    if (!theadDates || !tbody) return false;

    var dates = data.dates || [];
    var rows = data.rows || [];
    var nameHeader = opts.nameHeader || 'Фамилия Имя отчество';

    theadDates.innerHTML =
      '<th scope="col" class="col-rank">Рейтинг</th>' +
      '<th scope="col" class="col-name">' + escapeHtml(nameHeader) + '</th>' +
      dates.map(function (d) {
        var t = (data.tournaments || []).filter(function (x) { return x.date === d; })[0];
        var title = t && t.title ? ' title="' + escapeHtml(t.title).replace(/"/g, '&quot;') + '"' : '';
        return '<th scope="col" colspan="2"' + title + '>' + escapeHtml(d) + '</th>';
      }).join('') +
      '<th scope="col" class="col-sum">Сумма</th>' +
      '<th scope="col" class="col-sum col-sum75">Сумма<br>75%</th>';

    var theadMo = opts.theadMoId ? document.getElementById(opts.theadMoId) : null;
    if (!theadMo && theadDates.parentNode) {
      var headerRows = theadDates.parentNode.querySelectorAll('tr');
      if (headerRows.length > 1) theadMo = headerRows[1];
    }
    if (theadMo) {
      var moCells = dates.map(function () { return '<th>М</th><th>О</th>'; }).join('');
      theadMo.innerHTML =
        '<th class="col-rank"></th><th class="col-name"></th>' +
        moCells +
        '<th class="col-sum"></th><th class="col-sum col-sum75"></th>';
    }

    tbody.innerHTML = '';
    rows.forEach(function (row) {
      var cells = row.cells || [];
      var tr = document.createElement('tr');
      tr.innerHTML =
        '<td class="col-rank">' + escapeHtml(String(row.rank || '')) + '</td>' +
        '<td class="col-name">' + escapeHtml(row.name || '') + '</td>' +
        cells.map(function (c, idx) {
          var cls = '';
          if (idx === cells.length - 2) cls = ' class="col-sum"';
          else if (idx === cells.length - 1) cls = ' class="col-sum col-sum75"';
          return '<td' + cls + '>' + escapeHtml(String(c || '')) + '</td>';
        }).join('');
      tbody.appendChild(tr);
    });
    return true;
  }

  /** Горизонтальная прокрутка турниров: перетаскивание мышью и видимая полоса. */
  function enableDetailTablePan() {
    var wrappers = document.querySelectorAll('.detail-table-wrapper');
    Array.prototype.forEach.call(wrappers, function (wrapper) {
      if (wrapper.getAttribute('data-pan') === '1') return;
      wrapper.setAttribute('data-pan', '1');
      var dragging = false;
      var startX = 0;
      var startScroll = 0;

      wrapper.addEventListener('mousedown', function (e) {
        if (e.button !== 0) return;
        dragging = true;
        startX = e.pageX;
        startScroll = wrapper.scrollLeft;
        wrapper.classList.add('is-panning');
      });

      window.addEventListener('mousemove', function (e) {
        if (!dragging) return;
        wrapper.scrollLeft = startScroll - (e.pageX - startX);
      });

      window.addEventListener('mouseup', function () {
        if (!dragging) return;
        dragging = false;
        wrapper.classList.remove('is-panning');
      });

      wrapper.addEventListener('wheel', function (e) {
        if (!e.shiftKey || wrapper.scrollWidth <= wrapper.clientWidth) return;
        wrapper.scrollLeft += e.deltaY;
        e.preventDefault();
      }, { passive: false });
    });
  }

  function onReady(fn) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn);
    } else {
      fn();
    }
  }

  /**
   * Запуск сводных таблиц на rating.html
   * @param {Array} panels — массив opts для renderSummary
   */
  function initSummaryPage(panels) {
    var pending = fetchServerData();
    onReady(function () {
      var show = hideWhileLoading('.rating-table tbody');
      pending.then(function () {
        (panels || []).forEach(function (opts) {
          renderSummary(opts);
        });
        show();
        if (typeof lucide !== 'undefined' && typeof lucide.createIcons === 'function') {
          lucide.createIcons();
        }
        notifyRendered();
      });
    });
  }

  /** Запуск детализации на rating-*-detail.html */
  function initDetailPage(opts) {
    var pending = fetchServerData();
    onReady(function () {
      enableDetailTablePan();
      var show = hideWhileLoading('.detail-table');
      pending.then(function () {
        renderDetail(opts);
        show();
        notifyRendered();
      });
    });
  }

  global.FDSORating = {
    escapeHtml: escapeHtml,
    sumExcludingTwoSmallest: sumExcludingTwoSmallest,
    loadTournamentData: loadTournamentData,
    rankPlayers: rankPlayers,
    renderSummary: renderSummary,
    renderDetail: renderDetail,
    initSummaryPage: initSummaryPage,
    initDetailPage: initDetailPage
  };
})(typeof window !== 'undefined' ? window : this);
