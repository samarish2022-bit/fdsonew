/**
 * Главная: карточки рейтинга (топ-3 по каждому виду) + кнопка «Весь рейтинг».
 * Данные берутся с сервера (/api/rating/top); без сервера — FDSO_HOME_RATING_TOP.
 */
(function () {
  'use strict';

  var RATING_PAGE = 'rating.html';
  var TOP_N = 3;

  var CATEGORIES = [
    {
      id: 'men',
      title: 'Мужской рейтинг',
      topKey: 'men'
    },
    {
      id: 'women',
      title: 'Женский рейтинг',
      topKey: 'women'
    },
    {
      id: 'men-doubles',
      title: 'Мужской парный рейтинг',
      topKey: 'menDoubles'
    },
    {
      id: 'women-doubles',
      title: 'Женский парный рейтинг',
      topKey: 'womenDoubles'
    }
  ];

  function escapeHtml(s) {
    if (s == null || s === '') return '';
    var div = document.createElement('div');
    div.textContent = s;
    return div.innerHTML;
  }

  var serverTop = null;

  function fetchServerTop() {
    if (!/^https?:$/.test(location.protocol) || typeof fetch !== 'function') return Promise.resolve();
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 5000);
    return fetch('/api/rating/top', { cache: 'no-cache', signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (data) {
        clearTimeout(timer);
        serverTop = data;
      });
  }

  function loadTopPlayers(category) {
    var live = serverTop && serverTop[category.id];
    if (Array.isArray(live) && live.length) return live.slice(0, TOP_N);
    var defaults = (typeof window.FDSO_HOME_RATING_TOP !== 'undefined' && window.FDSO_HOME_RATING_TOP)
      ? window.FDSO_HOME_RATING_TOP
      : null;
    var list = defaults && defaults[category.topKey];
    return Array.isArray(list) ? list.slice(0, TOP_N) : [];
  }

  function placeIcon(place) {
    if (place === 1) return '<i data-lucide="trophy" aria-hidden="true"></i> ';
    if (place === 2 || place === 3) return '<i data-lucide="medal" aria-hidden="true"></i> ';
    return '';
  }

  function renderCard(category, top) {
    var listHtml;
    if (!top.length) {
      listHtml = '<p class="rating-home-card-empty text-muted mb-0">Пока нет данных рейтинга.</p>';
    } else {
      listHtml =
        '<ol class="rating-home-card-list">' +
        top.map(function (item, idx) {
          var place = idx + 1;
          var placeClass = 'rating-place';
          if (place === 1) placeClass += ' rating-place-1';
          else if (place === 2) placeClass += ' rating-place-2';
          else if (place === 3) placeClass += ' rating-place-3';
          var pts = item.points != null ? item.points : item.sum75;
          return (
            '<li class="rating-home-card-row">' +
            '<span class="' + placeClass + '">' + placeIcon(place) + place + '</span>' +
            '<span class="rating-home-card-name">' + escapeHtml(item.name) + '</span>' +
            '<span class="rating-home-card-points">' + pts + '</span>' +
            '</li>'
          );
        }).join('') +
        '</ol>';
    }

    return (
      '<article class="col-12 col-md-6 col-xl-3">' +
      '<div class="rating-home-card">' +
      '<h3 class="rating-home-card-title">' + escapeHtml(category.title) + '</h3>' +
      listHtml +
      '</div>' +
      '</article>'
    );
  }

  function markSectionReady() {
    var el = document.getElementById('rating');
    if (el) el.classList.add('is-ready');
    try {
      window.dispatchEvent(new CustomEvent('fdso:section-ready', { detail: { id: 'rating' } }));
      window.dispatchEvent(new CustomEvent('fdso:content-ready'));
    } catch (err) { /* ignore */ }
  }

  function render() {
    var row = document.getElementById('rating-row');
    var moreWrap = document.getElementById('rating-more-wrap');
    if (!row) return;

    row.innerHTML = CATEGORIES.map(function (cat) {
      return renderCard(cat, loadTopPlayers(cat));
    }).join('');

    if (moreWrap) {
      moreWrap.innerHTML =
        '<a href="' + RATING_PAGE + '" class="btn btn-outline-primary">Весь рейтинг</a>';
    }

    if (typeof lucide !== 'undefined' && typeof lucide.createIcons === 'function') {
      lucide.createIcons();
    }

    markSectionReady();
  }

  function init() {
    if (!document.getElementById('rating-row')) return;
    fetchServerTop().then(render);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
