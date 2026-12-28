/**
 * Админка: ввод результатов соревнования из ДартсБазы и публикация рейтинга.
 */
(function () {
  'use strict';

  var Scales = window.FDSORatingScales;
  var DRAFT_KEY = 'fdso_rating_results_draft';
  var rating = null;
  var draft = null;
  var bound = false;
  var el = {};

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fullKey(s) {
    return String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
  }

  function toIso(ru) {
    var m = String(ru || '').match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
    return m ? m[3] + '-' + m[2] + '-' + m[1] : '';
  }

  function toRu(iso) {
    var m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? m[3] + '.' + m[2] + '.' + m[1] : '';
  }

  function status(node, kind, html) {
    if (!html) { node.hidden = true; node.innerHTML = ''; return; }
    node.className = (node.id === 'rr-status' ? 'mt-3' : 'mb-3') + ' alert alert-' + kind;
    node.innerHTML = html;
    node.hidden = false;
  }

  function post(url, body) {
    var admin = window.FDSOAdmin;
    return admin.apiFetch(admin.getApiOrigin() + url, { method: 'POST', body: JSON.stringify(body) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (data) {
          if (!r.ok) {
            var e = new Error(data.error || 'Ошибка сервера (' + r.status + ')');
            e.code = data.code;
            throw e;
          }
          return data;
        });
      });
  }

  function table() {
    return (rating && rating[el.category.value]) || { dates: [], rows: [], tournaments: [] };
  }

  function scale() {
    return Scales.getScale(el.category.value, el.scale.value);
  }

  function fillScales(selected) {
    var groups = {};
    var order = [];
    Scales.scalesFor(el.category.value).forEach(function (s) {
      if (!groups[s.group]) { groups[s.group] = []; order.push(s.group); }
      groups[s.group].push(s);
    });
    el.scale.innerHTML = '<option value="">Выберите категорию</option>' + order.map(function (g) {
      return '<optgroup label="' + esc(g) + '">' + groups[g].map(function (s) {
        return '<option value="' + s.id + '">' + esc(s.label) + '</option>';
      }).join('') + '</optgroup>';
    }).join('');
    el.scale.value = selected && Scales.getScale(el.category.value, selected) ? selected : '';
  }

  function persist() {
    try {
      if (draft) localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
      else localStorage.removeItem(DRAFT_KEY);
    } catch (e) { /* ignore */ }
  }

  function applyPoints(row) {
    var hit = Scales.lookup(scale(), row.place);
    row.points = hit ? String(hit.points) : '';
    row.manual = false;
  }

  function knownNames() {
    var set = {};
    table().rows.forEach(function (r) { set[fullKey(r.name)] = r.name; });
    return set;
  }

  function rowNotes(row, known) {
    var notes = [];
    var name = String(row.name || '').trim();
    if (row.match === 'ambiguous' && !known[fullKey(name)]) notes.push('В рейтинге несколько игроков с таким именем, выберите нужного');
    else if (name && !known[fullKey(name)]) notes.push('Новый участник рейтинга');
    if (row.derived) notes.push('Место вне сетки');
    var sc = scale();
    if (sc && row.place && !row.manual) {
      var hit = Scales.lookup(sc, row.place);
      if (!hit) notes.push('Этого места нет в шкале, укажите очки');
      else if (!hit.exact) notes.push('Очки взяты как за ' + hit.from + '-е место');
    }
    if (row.manual) notes.push('Очки изменены вручную');
    return notes;
  }

  function refreshRow(tr, row, known) {
    var notes = rowNotes(row, known);
    tr.querySelector('.rr-note').textContent = notes.join('. ');
    var attention = notes.some(function (n) { return n !== 'Очки изменены вручную' && n !== 'Место вне сетки'; });
    tr.classList.toggle('rr-attention', attention);
  }

  function renderRows() {
    var known = knownNames();
    el.rows.innerHTML = draft.rows.map(function (row, i) {
      var info = row.dbName ? 'ДартсБаза: ' + row.dbName + (row.info ? ' (' + row.info + ')' : '') : '';
      return '<tr data-i="' + i + '">' +
        '<td>' + (i + 1) + '</td>' +
        '<td class="rr-name"><input type="text" class="form-control form-control-sm" list="rr-names" data-f="name" value="' + esc(row.name) + '" aria-label="Участник">' +
        (info ? '<div class="rr-info">' + esc(info) + '</div>' : '') +
        '<div class="rr-note"></div></td>' +
        '<td data-label="Место"><input type="number" min="1" class="form-control form-control-sm rr-num" data-f="place" value="' + esc(row.place) + '" aria-label="Место"></td>' +
        '<td data-label="Очки"><input type="number" min="0" class="form-control form-control-sm rr-num" data-f="points" value="' + esc(row.points) + '" aria-label="Очки"></td>' +
        '<td><button type="button" class="btn btn-outline-danger btn-sm" data-del="1" aria-label="Удалить участника">×</button></td>' +
        '</tr>';
    }).join('');
    Array.prototype.forEach.call(el.rows.children, function (tr, i) { refreshRow(tr, draft.rows[i], known); });
  }

  function renderWarnings() {
    var list = (draft.warnings || []).slice();
    if (draft.date && draft.editing !== draft.date && table().dates.indexOf(draft.date) >= 0) {
      list.push('В рейтинге уже есть соревнование за ' + draft.date + '. При сохранении его результаты будут заменены после подтверждения.');
    }
    el.warnings.innerHTML = list.length
      ? '<div class="alert alert-warning"><ul class="mb-0 ps-3">' + list.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('') + '</ul></div>'
      : '';
  }

  function renderDraft() {
    el.draft.hidden = !draft;
    if (!draft) return;
    el.title.value = draft.title || '';
    el.date.value = toIso(draft.date);
    renderWarnings();
    el.names.innerHTML = table().rows.map(function (r) { return '<option value="' + esc(r.name) + '"></option>'; }).join('');
    renderRows();
  }

  function renderHistory() {
    var t = table();
    var meta = {};
    (t.tournaments || []).forEach(function (m) { meta[m.date] = m; });
    var items = t.dates.map(function (d, i) { return { date: d, i: i }; }).reverse();
    if (!items.length) { el.history.innerHTML = '<p class="text-muted mb-0">Соревнований пока нет.</p>'; return; }
    el.history.innerHTML = '<table class="table table-sm align-middle mb-0"><thead><tr><th>Дата</th><th>Соревнование</th><th>Категория</th><th>Участников</th><th></th></tr></thead><tbody>' +
      items.map(function (it) {
        var m = meta[it.date] || {};
        var sc = Scales.getScale(el.category.value, m.scale);
        var count = t.rows.filter(function (r) { return r.cells[it.i * 2] !== '' && r.cells[it.i * 2] != null; }).length;
        var links = (m.sources || []).map(function (id) {
          return '<a href="https://dartsbase.ru/tournaments/' + esc(id) + '" target="_blank" rel="noopener">№' + esc(id) + '</a>';
        }).join(' ');
        return '<tr><td>' + esc(it.date) + '</td><td>' + esc(m.title || '—') + (links ? ' <span class="small">' + links + '</span>' : '') + '</td>' +
          '<td>' + (sc ? esc(sc.label + ', ' + sc.group.toLowerCase()) : '—') + '</td><td>' + count + '</td>' +
          '<td class="text-end"><button type="button" class="btn btn-outline-secondary btn-sm" data-edit="' + it.i + '">Изменить</button></td></tr>';
      }).join('') + '</tbody></table>';
  }

  function confirmReplaceDraft() {
    return !draft || !draft.rows.length || window.confirm('Заменить текущую несохранённую таблицу результатов?');
  }

  function openDraft(d) {
    draft = d;
    status(el.saveStatus);
    persist();
    renderDraft();
    el.draft.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function load(e) {
    e.preventDefault();
    var links = el.links.value.trim();
    if (!links) { status(el.status, 'danger', 'Вставьте ссылку на соревнование в ДартсБазе.'); el.links.focus(); return; }
    if (!scale()) { status(el.status, 'danger', 'Выберите категорию соревнования.'); el.scale.focus(); return; }
    if (!confirmReplaceDraft()) return;
    var category = el.category.value;
    el.load.disabled = true;
    status(el.status, 'info', 'Загружаем данные из ДартсБазы…');
    post('/api/rating/dartsbase', { category: category, links: links })
      .then(function (data) {
        status(el.status);
        if (el.category.value !== category) return;
        var rows = data.results.map(function (r) {
          var row = { dbId: r.dbId, dbName: r.dbName, info: r.info, name: r.name, match: r.match, place: String(r.place || ''), points: '', derived: r.derived };
          applyPoints(row);
          return row;
        });
        openDraft({ category: category, scale: el.scale.value, links: links, title: data.title, date: data.date, sources: data.sources, warnings: data.warnings, rows: rows });
      })
      .catch(function (err) { status(el.status, 'danger', esc(err.message)); })
      .then(function () { el.load.disabled = false; });
  }

  function manual() {
    if (!scale()) { status(el.status, 'danger', 'Выберите категорию соревнования.'); el.scale.focus(); return; }
    if (!confirmReplaceDraft()) return;
    status(el.status);
    var now = new Date();
    var iso = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    openDraft({ category: el.category.value, scale: el.scale.value, links: '', title: '', date: toRu(iso), sources: [], warnings: [], rows: [{ name: '', place: '', points: '' }] });
  }

  function edit(i) {
    if (!confirmReplaceDraft()) return;
    var t = table();
    var date = t.dates[i];
    var m = (t.tournaments || []).filter(function (x) { return x.date === date; })[0] || {};
    fillScales(m.scale || '');
    var sc = scale();
    var rows = t.rows.filter(function (r) { return r.cells[i * 2] !== '' && r.cells[i * 2] != null; }).map(function (r) {
      var place = String(r.cells[i * 2]);
      var points = String(r.cells[i * 2 + 1] == null ? '' : r.cells[i * 2 + 1]);
      var hit = Scales.lookup(sc, place);
      return { name: r.name, place: place, points: points, manual: !!sc && (!hit || String(hit.points) !== points) };
    });
    sortRows(rows);
    var links = (m.sources || []).map(function (id) { return 'https://dartsbase.ru/tournaments/' + id; }).join('\n');
    el.links.value = links;
    status(el.status);
    openDraft({ category: el.category.value, scale: el.scale.value, links: links, title: m.title || '', date: date, sources: m.sources || [], warnings: [], rows: rows, editing: date });
  }

  function sortRows(rows) {
    rows.sort(function (a, b) { return (parseInt(a.place, 10) || 1e9) - (parseInt(b.place, 10) || 1e9); });
  }

  function recalcAll() {
    draft.rows.forEach(applyPoints);
    persist();
    renderRows();
  }

  function validate() {
    if (!scale()) return 'Выберите категорию соревнования.';
    if (!draft.date) return 'Укажите дату соревнования.';
    if (!draft.rows.length) return 'Добавьте хотя бы одного участника.';
    var seen = {};
    for (var i = 0; i < draft.rows.length; i++) {
      var r = draft.rows[i];
      var name = String(r.name || '').trim();
      if (!name) return 'Строка ' + (i + 1) + ': не указан участник.';
      if (seen[fullKey(name)]) return 'Участник указан дважды: ' + name + '.';
      seen[fullKey(name)] = true;
      if (!/^\d+$/.test(String(r.place)) || +r.place < 1) return name + ': укажите место.';
      if (!/^\d+$/.test(String(r.points))) return name + ': укажите очки.';
    }
    return '';
  }

  function save(replace) {
    var problem = validate();
    if (problem) { status(el.saveStatus, 'danger', esc(problem)); return; }
    var d = draft;
    el.save.disabled = true;
    status(el.saveStatus, 'info', 'Сохраняем…');
    post('/api/rating/tournament', {
      category: d.category,
      scale: el.scale.value,
      title: d.title,
      date: d.date,
      sources: d.sources,
      replace: replace === true || d.editing === d.date,
      results: d.rows.map(function (r) { return { name: r.name, place: r.place, points: r.points, dbId: r.dbId || '' }; })
    })
      .then(function (res) {
        rating[d.category] = res.data;
        window.FDSOAdmin.applyServerRating(d.category, res.data);
        draft = null;
        persist();
        renderDraft();
        renderHistory();
        el.links.value = '';
        var cat = Scales.getCategory(d.category);
        status(el.status, 'success', 'Результаты за ' + esc(d.date) + ' сохранены. Рейтинг пересчитан и опубликован на сайте. ' +
          '<a href="' + cat.detail + '" target="_blank">Открыть рейтинг</a>');
        el.status.scrollIntoView({ behavior: 'smooth', block: 'center' });
      })
      .catch(function (err) {
        if (err.code === 'exists') {
          status(el.saveStatus);
          if (window.confirm(err.message + '. Заменить его результаты новыми?')) save(true);
          return;
        }
        status(el.saveStatus, 'danger', esc(err.message));
      })
      .then(function () { el.save.disabled = false; });
  }

  function bind() {
    ['form', 'category', 'scale', 'links', 'load', 'manual', 'status', 'draft', 'warnings', 'title', 'date', 'names', 'rows', 'add', 'sort', 'recalc', 'save', 'cancel', 'history'].forEach(function (k) {
      el[k] = document.getElementById('rr-' + k);
    });
    el.saveStatus = document.getElementById('rr-save-status');
    el.category.innerHTML = Scales.CATEGORIES.map(function (c) { return '<option value="' + c.id + '">' + esc(c.title) + '</option>'; }).join('');
    fillScales('');

    el.category.addEventListener('change', function () {
      if (draft && draft.category !== el.category.value) {
        if (!confirmReplaceDraft()) { el.category.value = draft.category; return; }
        draft = null;
        persist();
        renderDraft();
      }
      fillScales(el.scale.value);
      status(el.status);
      renderHistory();
    });
    el.scale.addEventListener('change', function () {
      if (!draft) return;
      draft.scale = el.scale.value;
      if (scale()) recalcAll(); else persist();
    });
    el.form.addEventListener('submit', load);
    el.manual.addEventListener('click', manual);
    el.title.addEventListener('input', function () { draft.title = el.title.value; persist(); });
    el.date.addEventListener('change', function () { draft.date = toRu(el.date.value); persist(); renderWarnings(); });

    el.rows.addEventListener('input', function (e) {
      var f = e.target.getAttribute('data-f');
      if (!f) return;
      var tr = e.target.closest('tr');
      var row = draft.rows[+tr.getAttribute('data-i')];
      row[f] = e.target.value;
      if (f === 'place') {
        row.derived = false;
        if (scale()) {
          applyPoints(row);
          tr.querySelector('[data-f="points"]').value = row.points;
        }
      } else if (f === 'points') {
        var hit = Scales.lookup(scale(), row.place);
        row.manual = !!scale() && (!hit || String(hit.points) !== String(row.points));
      }
      refreshRow(tr, row, knownNames());
      persist();
    });
    el.rows.addEventListener('click', function (e) {
      if (!e.target.hasAttribute('data-del')) return;
      draft.rows.splice(+e.target.closest('tr').getAttribute('data-i'), 1);
      persist();
      renderRows();
    });
    el.add.addEventListener('click', function () {
      draft.rows.push({ name: '', place: '', points: '' });
      persist();
      renderRows();
      el.rows.lastElementChild.querySelector('input').focus();
    });
    el.sort.addEventListener('click', function () { sortRows(draft.rows); persist(); renderRows(); });
    el.recalc.addEventListener('click', function () {
      if (!scale()) { status(el.saveStatus, 'danger', 'Выберите категорию соревнования.'); return; }
      recalcAll();
    });
    el.save.addEventListener('click', function () { save(false); });
    el.cancel.addEventListener('click', function () {
      if (!window.confirm('Отменить ввод результатов? Несохранённая таблица будет удалена.')) return;
      draft = null;
      persist();
      renderDraft();
    });
    el.history.addEventListener('click', function (e) {
      var i = e.target.getAttribute('data-edit');
      if (i != null) edit(+i);
    });

    try {
      var saved = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      if (saved && Scales.getCategory(saved.category) && Array.isArray(saved.rows)) {
        draft = saved;
        el.category.value = saved.category;
        fillScales(saved.scale);
        el.links.value = saved.links || '';
      }
    } catch (e) { /* ignore */ }
  }

  window.addEventListener('fdso:admin-ready', function (e) {
    if (!document.getElementById('rr-form')) return;
    rating = e.detail.rating;
    if (!bound) { bind(); bound = true; }
    if (!rating) {
      status(el.status, 'danger', 'Не удалось загрузить рейтинг с сервера. Обновите страницу.');
      el.load.disabled = true;
      el.manual.disabled = true;
      return;
    }
    el.load.disabled = false;
    el.manual.disabled = false;
    renderDraft();
    renderHistory();
  });

  window.addEventListener('fdso:rating-saved', function (e) {
    if (!rating || !bound) return;
    rating[e.detail.category] = e.detail.data;
    renderHistory();
  });
})();
