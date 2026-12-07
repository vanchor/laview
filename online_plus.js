/*
 * Online+ — надстройка над Online Mod для Lampa.
 *
 *  1. «Смотреть» на карточке сразу открывает Online Mod (без окна выбора источника).
 *     Долгое нажатие на «Смотреть» — старое окно выбора. Работает и из меню серии
 *     («Смотреть» на эпизоде) — сразу открывается нужный сезон.
 *  2. Сезоны и озвучки — строками «плиток» над списком, переключаются одним нажатием.
 *  3. Серии — карточки с кадром, названием и описанием из TMDB и полоской прогресса.
 *  4. Для фильмов — аккуратные строки озвучек с плашками качества.
 *
 * Сам поиск видео остаётся за Online Mod: этот плагин только меняет вид и навигацию.
 * Все функции выключаются в Настройки → Online+.
 */
(function () {
  'use strict';

  if (window.online_plus_loaded) return;
  window.online_plus_loaded = true;

  var VERSION = '0.2.0';
  var TMDB_KEY = '4ef0d7355d9ffb5151e987764708ce96';

  var pending = null; // {season, time} — сезон, который надо открыть после «Смотреть» из меню серии
  var tmdbCache = {}; // key -> {state: 'load'|'ok'|'fail', data}

  function opt(name) {
    return Lampa.Storage.get('oplus_' + name, true) !== false && Lampa.Storage.get('oplus_' + name, true) !== 'false';
  }

  function activeObject() {
    var a = Lampa.Activity.active();
    return a || {};
  }

  function inOnlineMod() {
    return activeObject().component === 'online_mod';
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* ---------------------------------------------------------------- стили */

  function addStyles() {
    var css = '' +
      '.oplus-bar{padding:0 1.5em .4em 1.5em}' +
      '.oplus-row{display:flex;align-items:center;margin-top:.6em}' +
      '.oplus-row__label{flex-shrink:0;width:6.5em;font-size:.95em;opacity:.55;text-transform:uppercase;letter-spacing:.05em}' +
      '.oplus-row__scroll{flex-grow:1;overflow:hidden;padding:.35em .2em}' +
      '.oplus-row__body{position:relative;white-space:nowrap}' +
      '.oplus-chip{display:inline-block;vertical-align:middle;padding:.45em 1.1em;margin-right:.55em;border-radius:2em;' +
        'background:rgba(255,255,255,.08);font-size:1.1em;line-height:1.3;border:.12em solid transparent;transition:background .15s,transform .15s}' +
      '.oplus-chip.active{border-color:rgba(255,255,255,.75);background:rgba(255,255,255,.16)}' +
      '.oplus-chip.active:before{content:"";display:inline-block;width:.45em;height:.45em;border-radius:50%;background:#4cd964;margin-right:.5em;vertical-align:middle}' +
      '.oplus-chip.focus{background:#fff;color:#000;transform:scale(1.06)}' +

      '.online.oplus-ep{display:inline-block;vertical-align:top;position:relative;width:32%;margin:0 1.3% 1.6em 0;padding:0;background:none;border-radius:0;min-height:0}' +
      '.oplus-ep__img{position:relative;width:100%;padding-top:56.25%;border-radius:.9em;overflow:hidden;background:rgba(255,255,255,.07);transition:box-shadow .15s,transform .15s}' +
      '.oplus-ep__img img{position:absolute;left:0;top:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .3s}' +
      '.oplus-ep__img img.loaded{opacity:1}' +
      '.oplus-ep__num{position:absolute;left:0;top:0;right:0;bottom:0;display:flex;align-items:center;justify-content:center;font-size:2.6em;font-weight:700;opacity:.3}' +
      '.oplus-ep__img.has-img .oplus-ep__num{display:none}' +
      '.oplus-ep__check{display:none;position:absolute;right:.5em;top:.5em;width:1.9em;height:1.9em;border-radius:50%;background:#2ecc71;color:#fff;padding:.35em;box-sizing:border-box}' +
      '.oplus-ep__check svg{width:100%;height:100%;display:block}' +
      '.oplus-ep__badge{display:none;position:absolute;left:.5em;top:.5em;padding:.25em .7em;border-radius:.5em;background:#fff;color:#000;font-size:.85em;font-weight:700}' +
      '.oplus-ep__bar{display:none;position:absolute;left:0;right:0;bottom:0;height:.32em;background:rgba(0,0,0,.45)}' +
      '.oplus-ep__bar > div{height:100%;width:0;background:#fff}' +
      '.oplus-ep .oplus-ep__title{font-size:1.15em;font-weight:600;padding:0;margin-top:.6em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.oplus-ep__sub{font-size:.9em;opacity:.5;margin-top:.2em;min-height:1.2em}' +
      '.oplus-ep > .time-line,.oplus-ep > .torrent-item__viewed,.oplus-hidden{display:none !important}' +

      '.oplus-ep.is-watched .oplus-ep__img img.loaded{opacity:.35}' +
      '.oplus-ep.is-watched .oplus-ep__num{opacity:.12}' +
      '.oplus-ep.is-watched .oplus-ep__check{display:block}' +
      '.oplus-ep.is-watched .oplus-ep__title{opacity:.45}' +
      '.oplus-ep.is-watched .oplus-ep__sub{color:#2ecc71;opacity:.8}' +
      '.oplus-ep.is-started .oplus-ep__bar{display:block}' +
      '.oplus-ep.is-started .oplus-ep__sub{opacity:.8}' +
      '.oplus-ep.is-next .oplus-ep__badge{display:block}' +
      '.oplus-ep.is-next .oplus-ep__img{box-shadow:0 0 0 .18em rgba(255,255,255,.45)}' +
      '.oplus-ep.focus .oplus-ep__img{box-shadow:0 0 0 .25em #fff;transform:scale(1.03)}' +
      '.oplus-ep.focus .oplus-ep__title{opacity:1}' +
      '.oplus-ep.is-watched.focus .oplus-ep__img img.loaded{opacity:.8}' +
      '.online.oplus-ep:before,.online.oplus-ep:after{display:none !important}' +
      '.online.oplus-ep.focus{box-shadow:none;background:none;outline:none}' +

      '.online.oplus-mv{display:flex;align-items:center;position:relative;padding:1em 1.2em;margin:0 0 .8em 0;border-radius:1em;background:rgba(255,255,255,.05);min-height:0}' +
      '.online.oplus-mv.focus{background:#fff;color:#000}' +
      '.oplus-mv__play{flex-shrink:0;width:2.6em;height:2.6em;margin-right:1.1em}' +
      '.oplus-mv__play svg{width:100%;height:100%}' +
      '.oplus-mv__body{flex-grow:1;min-width:0}' +
      '.oplus-mv .oplus-mv__title{font-size:1.35em;font-weight:600;padding:0}' +
      '.oplus-mv .oplus-mv__meta{font-size:.95em;opacity:.65;margin-top:.3em;padding:0}' +
      '.oplus-mv > .time-line{position:absolute;left:4.9em;right:3em;bottom:.45em;margin:0}' +
      '.oplus-mv > .torrent-item__viewed{position:absolute;right:1em;top:50%;margin-top:-.6em}';

    $('<style id="oplus-style"></style>').text(css).appendTo('head');
  }

  /* ---------------------------------------------------- 1. «Смотреть» сразу */

  function hookFull(e) {
    if (e.type !== 'complite') return;

    var object = e.object;
    var tries = 0;

    (function hook() {
      var activity = object && object.activity;
      var comp = activity && activity.component;
      var start = comp && comp.items && comp.items[0];

      if (!start || typeof start.emit !== 'function') {
        if (tries++ < 30) setTimeout(hook, 100);
        return;
      }

      if (start.oplus_hooked) return;
      start.oplus_hooked = true;

      var origEmit = start.emit;
      var html = activity.render();

      start.emit = function (name, data) {
        if (name === 'watch' && opt('direct') && !(data && data.oplus_skip)) {
          var btn = html.find('.view--online_mod').first();

          if (btn.length && !html.find('.button--kinopoisk').length) {
            var season = data && typeof data.season === 'number' ? data.season : null;
            pending = season !== null ? {season: season, time: Date.now()} : null;
            btn.trigger('hover:enter');
            return;
          }
        }

        return origEmit.apply(this, arguments);
      };

      // долгое нажатие на «Смотреть» — привычное окно выбора источника
      html.find('.button--play').on('hover:long', function () {
        origEmit.call(start, 'watch', {oplus_skip: true});
      });
    })();
  }

  /* ------------------------------------------------ 2. сезоны и озвучки */

  function wrapFilter() {
    var Orig = Lampa.Filter;

    var Wrapped = function (params) {
      var inst = new Orig(params);

      try {
        if (params && params.component === 'online_mod' && opt('chips')) attachBar(inst);
      } catch (err) {
        console.log('Online+', 'filter error', err);
      }

      return inst;
    };

    Wrapped.prototype = Orig.prototype;
    Lampa.Filter = Wrapped;
  }

  function chipText(stype, title) {
    title = String(title || '');
    if (stype === 'season') {
      var m = title.match(/\d+/);
      return m ? m[0] : title;
    }
    return title;
  }

  function seasonNumber(title) {
    var m = String(title || '').match(/\d+/);
    return m ? parseInt(m[0], 10) : null;
  }

  function centerChip(chip) {
    var scroll = chip.closest('.oplus-row__scroll')[0];
    if (!scroll) return;
    var el = chip[0];
    var left = el.offsetLeft - scroll.clientWidth / 2 + el.offsetWidth / 2;
    scroll.scrollLeft = Math.max(0, left);
  }

  function focusChip(chip) {
    if (Lampa.Controller.enabled().name !== 'content') return;
    var root = chip.closest('.explorer');
    // заново собрать список фокусируемых элементов: старые плитки могли быть пересозданы
    Lampa.Controller.collectionSet(root);
    Lampa.Controller.collectionFocus(chip[0], root);
  }

  function nearestByX(list, x) {
    var best = null, dist = Infinity;
    list.each(function () {
      var r = this.getBoundingClientRect();
      var d = Math.abs(r.left + r.width / 2 - x);
      if (d < dist) { dist = d; best = $(this); }
    });
    return best;
  }

  // Пульт внутри плиток: перемещаемся сами, иначе Lampa может «прыгнуть»
  // на серию, которая прокручена вверх и спряталась за плитками.
  function onKey(e) {
    var code = e.keyCode;
    if (code !== 37 && code !== 38 && code !== 39 && code !== 40) return;
    if (!inOnlineMod() || Lampa.Controller.enabled().name !== 'content') return;

    var chip = $('.oplus-chip.focus').first();
    if (!chip.length || !chip.is(':visible')) return;

    var row = chip.closest('.oplus-row');
    var bar = chip.closest('.oplus-bar');
    var target = null;

    if (code === 37) target = chip.prev('.oplus-chip');
    else if (code === 39) target = chip.next('.oplus-chip');
    else {
      var rect = chip[0].getBoundingClientRect();
      var x = rect.left + rect.width / 2;
      var otherRow = code === 38 ? row.prev('.oplus-row') : row.next('.oplus-row');

      if (otherRow.length) {
        target = otherRow.find('.oplus-chip.active');
        if (!target.length) target = nearestByX(otherRow.find('.oplus-chip'), x);
      } else if (code === 38) {
        // вверх из первой строки — кнопки «Поиск / Балансер / Фильтр»
        target = nearestByX(bar.prevAll().find('.selector').addBack('.selector').filter(':visible'), x);
      } else {
        // вниз из последней строки — первая видимая серия
        var barBottom = bar[0].getBoundingClientRect().bottom;
        chip.closest('.explorer').find('.explorer__files-body .selector').each(function () {
          if (!target && this.getBoundingClientRect().top >= barBottom - 5) target = $(this);
        });
      }
    }

    e.preventDefault();
    e.stopImmediatePropagation();

    if (target && target.length) {
      if (target.hasClass('oplus-chip')) focusChip(target);
      else Lampa.Controller.collectionFocus(target[0], chip.closest('.explorer'));
    }
  }

  function attachBar(inst) {
    var bar = $('<div class="oplus-bar"></div>');
    var origSet = inst.set;
    var focusAfter = null; // {stype, index}

    inst.set = function (type, items) {
      var result = origSet.apply(this, arguments);
      if (type === 'filter') {
        try { render(); } catch (err) { console.log('Online+', 'bar error', err); }
      }
      return result;
    };

    var current = {};     // stype -> группа фильтра из последнего set()
    var signature = '';   // чтобы не пересоздавать плитки, когда менять нечего

    function render() {
      var head = inst.render();

      if (!bar.parent().length) {
        if (!head.parent().length) return;
        head.after(bar);
      }

      var groups = (inst.get('filter') || []).filter(function (g) {
        // озвучку выбирают один раз (через «Фильтр»), в плитках только сезоны
        return g.stype === 'season' && g.items && g.items.length > 1;
      });

      groups.sort(function (a, b) {
        return (a.stype === 'season' ? 0 : 1) - (b.stype === 'season' ? 0 : 1);
      });

      current = {};
      groups.forEach(function (g) { current[g.stype] = g; });

      var sig = groups.map(function (g) {
        return g.stype + ':' + g.items.map(function (it) { return it.title; }).join('|');
      }).join('#');

      if (sig === signature) {
        // те же плитки: только отметить выбранные, фокус остаётся на месте
        groups.forEach(function (g) {
          g.items.forEach(function (it, i) {
            bar.find('.oplus-chip[data-stype="' + g.stype + '"][data-index="' + i + '"]').toggleClass('active', !!it.selected);
          });
        });
      } else {
        var focused = bar.find('.oplus-chip.focus');
        var refocus = focused.length ? {stype: focused.attr('data-stype'), index: +focused.attr('data-index')} : null;

        signature = sig;
        bar.empty();

        groups.forEach(function (group) {
          var label = group.stype === 'season' ? 'Сезон' : 'Озвучка';
          var row = $('<div class="oplus-row"><div class="oplus-row__label"></div><div class="oplus-row__scroll"><div class="oplus-row__body"></div></div></div>');
          var body = row.find('.oplus-row__body');

          row.attr('data-stype', group.stype);
          row.find('.oplus-row__label').text(label);

          group.items.forEach(function (item, i) {
            var chip = $('<div class="oplus-chip selector"></div>');
            chip.text(chipText(group.stype, item.title));
            chip.toggleClass('active', !!item.selected);
            chip.attr('data-stype', group.stype).attr('data-index', i);

            chip.on('hover:focus', function () {
              centerChip(chip);
            });

            chip.on('hover:enter', function () {
              var g = current[group.stype];
              var it = g && g.items[i];
              if (!it || it.selected) return;
              focusAfter = {stype: group.stype, index: i};
              choose(g, it);
            });

            body.append(chip);
          });

          bar.append(row);
        });

        if (refocus && !focusAfter) focusAfter = refocus;
      }

      setTimeout(function () {
        bar.find('.oplus-chip.active').each(function () { centerChip($(this)); });
      }, 0);

      applyPending(groups);

      // список серий должен начинаться под плитками: пересчитать высоту прокрутки
      setTimeout(function () {
        var root = bar.closest('.explorer')[0];
        if (Lampa.Layer && Lampa.Layer.update) Lampa.Layer.update(root || undefined);
      }, 0);
    }

    function choose(group, item) {
      group.items.forEach(function (it) { it.selected = false; });
      item.selected = true;

      inst.onSelect('filter', group, item);

      // вернуть фокус на выбранную плитку (Online Mod после выбора уводит фокус в список)
      setTimeout(restoreFocus, 30);
    }

    function restoreFocus() {
      if (!focusAfter) return;
      var f = focusAfter;
      focusAfter = null;

      var chip = bar.find('.oplus-chip[data-stype="' + f.stype + '"][data-index="' + f.index + '"]');
      if (!chip.length) chip = bar.find('.oplus-row[data-stype="' + f.stype + '"] .oplus-chip.active');
      if (chip.length) focusChip(chip);
    }

    function applyPending(groups) {
      if (!pending) return;
      if (Date.now() - pending.time > 60000) { pending = null; return; }

      var group = groups.filter(function (g) { return g.stype === 'season'; })[0];
      if (!group) return;

      var want = pending.season;
      pending = null;

      var target = null;
      group.items.forEach(function (item) {
        if (target === null && seasonNumber(item.title) === want) target = item;
      });

      if (target && !target.selected) {
        setTimeout(function () { choose(group, target); }, 0);
      }
    }
  }

  /* ------------------------------------------- 3. карточки серий и фильмов */

  function tmdbUrl(path) {
    var lang = Lampa.Storage.get('language', 'ru');
    var full = path + (path.indexOf('?') === -1 ? '?' : '&') + 'api_key=' + (Lampa.TMDB && Lampa.TMDB.key ? Lampa.TMDB.key() : TMDB_KEY) + '&language=' + lang;
    if (Lampa.TMDB && Lampa.TMDB.api) return Lampa.TMDB.api(full);
    return 'https://api.themoviedb.org/3/' + full;
  }

  function tmdbImage(path) {
    var url = 't/p/w300' + path;
    if (Lampa.TMDB && Lampa.TMDB.image) return Lampa.TMDB.image(url);
    return 'https://image.tmdb.org/' + url;
  }

  function seasonKey(movie, season) {
    return movie.id + '_' + season;
  }

  function canUseTmdb(movie) {
    return movie && movie.id && movie.name && (!movie.source || movie.source === 'tmdb' || movie.source === 'cub');
  }

  function loadSeason(movie, season) {
    var key = seasonKey(movie, season);
    if (tmdbCache[key]) return;

    tmdbCache[key] = {state: 'load'};

    $.ajax({
      url: tmdbUrl('tv/' + movie.id + '/season/' + season),
      dataType: 'json',
      timeout: 10000,
      success: function (json) {
        tmdbCache[key] = {state: 'ok', data: json};
        fillAll(key);
      },
      error: function () {
        tmdbCache[key] = {state: 'fail'};
      }
    });
  }

  function findEpisode(key, episode) {
    var c = tmdbCache[key];
    if (!c || c.state !== 'ok' || !c.data || !c.data.episodes) return null;
    for (var i = 0; i < c.data.episodes.length; i++) {
      if (c.data.episodes[i].episode_number == episode) return c.data.episodes[i];
    }
    return null;
  }

  function formatDate(str) {
    if (!str) return '';
    var months = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
    var p = str.split('-');
    if (p.length !== 3) return str;
    return parseInt(p[2], 10) + ' ' + months[parseInt(p[1], 10) - 1] + ' ' + p[0];
  }

  var CHECK_ICON = '<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  // ---- состояние просмотра (тот же ключ, что у Online Mod)

  function episodeHash(movie, season, episode) {
    return Lampa.Utils.hash([season, season > 10 ? ':' : '', episode, movie.original_title].join(''));
  }

  function readView(hash) {
    try {
      var v = Lampa.Timeline.view(hash) || {};
      return {percent: v.percent || 0, time: v.time || 0, duration: v.duration || 0};
    } catch (err) {
      return {percent: 0, time: 0, duration: 0};
    }
  }

  function applyState(card, road) {
    var percent = road.percent || 0;
    var watched = percent >= 90;
    var started = !watched && percent > 0;

    card.toggleClass('is-watched', watched).toggleClass('is-started', started);
    card.attr('data-state', watched ? 'watched' : started ? 'started' : 'new');
    card.find('.oplus-ep__bar > div').css('width', (started ? percent : 0) + '%');

    var sub;
    if (watched) sub = 'Просмотрено';
    else if (started && road.duration) sub = 'Осталось ' + Math.max(1, Math.round((road.duration - road.time) / 60)) + ' мин';
    else if (started) sub = 'Начато';
    else sub = card.attr('data-info') || '';

    card.find('.oplus-ep__sub').text(sub);
  }

  // метка «Далее» / «Продолжить» на серии, с которой продолжать
  var nextTimer;
  function markNext() {
    clearTimeout(nextTimer);
    nextTimer = setTimeout(function () {
      var cards = $('.oplus-ep', activeRender());
      cards.removeClass('is-next').find('.oplus-ep__badge').text('');

      var last = -1;
      cards.each(function (i) {
        if ($(this).attr('data-state') !== 'new') last = i;
      });
      if (last === -1) return;

      var target = cards.eq(last);
      var label = 'Продолжить';
      if (target.attr('data-state') === 'watched') {
        target = cards.eq(last + 1);
        label = 'Далее';
      }
      if (!target.length) return;
      target.addClass('is-next').find('.oplus-ep__badge').text(label);

      // при открытии списка поставить курсор на серию «Далее» (если курсор сейчас в списке серий)
      var first = cards[0];
      if (first && !first.oplus_focused) {
        first.oplus_focused = true;
        var focused = $('.oplus-ep.focus', activeRender());
        if (focused.length && focused[0] !== target[0] && Lampa.Controller.enabled().name === 'content') {
          Lampa.Controller.collectionFocus(target[0], target.closest('.explorer'));
        }
      }
    }, 50);
  }

  function activeRender() {
    var a = activeObject().activity;
    return a && a.render ? a.render() : document.body;
  }

  // ---- данные TMDB

  function fill(card, ep) {
    if (!ep) return;

    if (ep.name && !/^(Эпизод|Episode|Серия)\s*\d+$/i.test(ep.name)) {
      card.find('.oplus-ep__title').text(ep.episode_number + '. ' + ep.name);
    }

    var info = [];
    if (ep.runtime) info.push(ep.runtime + ' мин');
    else if (ep.air_date) info.push(formatDate(ep.air_date));
    card.attr('data-info', info.join(''));
    if (card.attr('data-state') === 'new') card.find('.oplus-ep__sub').text(card.attr('data-info'));

    if (ep.still_path) {
      var box = card.find('.oplus-ep__img');
      var img = box.find('img')[0];
      img.onload = function () {
        img.className = 'loaded';
        box.addClass('has-img');
      };
      img.src = tmdbImage(ep.still_path);
    }
  }

  function fillAll(key) {
    $('.oplus-ep[data-key="' + key + '"]').each(function () {
      var card = $(this);
      fill(card, findEpisode(key, card.attr('data-episode')));
    });
  }

  function episodeCard(vars) {
    var movie = activeObject().movie || {};
    var season = parseInt(vars.season, 10);
    var episode = parseInt(vars.episode, 10);
    var key = seasonKey(movie, season);

    var title = String(vars.title || '').replace(/^Серия\s+\d+\s*-\s*/i, function () {
      return episode + '. ';
    });
    if (/^Серия\s+\d+$/i.test(title)) title = 'Серия ' + episode;

    var card = $(
      '<div class="online selector oplus-ep">' +
        '<div class="oplus-ep__img">' +
          '<img>' +
          '<div class="oplus-ep__num">' + esc(isNaN(episode) ? '' : episode) + '</div>' +
          '<div class="oplus-ep__check">' + CHECK_ICON + '</div>' +
          '<div class="oplus-ep__badge"></div>' +
          '<div class="oplus-ep__bar"><div></div></div>' +
        '</div>' +
        '<div class="oplus-ep__title online__title"></div>' +
        '<div class="oplus-ep__sub"></div>' +
        '<div class="online__quality oplus-hidden">' + (vars.quality || '') + (vars.info || '') + '</div>' +
      '</div>'
    );

    card.find('.oplus-ep__title').text(title);
    card.attr('data-key', key).attr('data-episode', episode);

    if (!isNaN(season) && !isNaN(episode)) {
      var hash = episodeHash(movie, season, episode);
      card.attr('data-hash', hash);
      applyState(card, readView(hash));
    }

    if (!isNaN(season) && !isNaN(episode) && canUseTmdb(movie)) {
      var ep = findEpisode(key, episode);
      if (ep) fill(card, ep);
      else loadSeason(movie, season);
    }

    markNext();

    return card;
  }

  function listenTimeline() {
    if (!Lampa.Timeline || !Lampa.Timeline.listener) return;
    Lampa.Timeline.listener.follow('update', function (e) {
      var data = e && e.data;
      if (!data || !data.hash) return;
      var cards = $('.oplus-ep[data-hash="' + data.hash + '"]');
      if (!cards.length) return;
      cards.each(function () { applyState($(this), data.road || {}); });
      markNext();
    });
  }

  var PLAY_ICON = '<svg viewBox="0 0 128 128" fill="none" xmlns="http://www.w3.org/2000/svg">' +
    '<circle cx="64" cy="64" r="56" stroke="currentColor" stroke-width="12"/>' +
    '<path d="M90.5 64.3827L50 87.7654L50 41L90.5 64.3827Z" fill="currentColor"/></svg>';

  function movieRow(vars) {
    var row = $(
      '<div class="online selector oplus-mv">' +
        '<div class="oplus-mv__play">' + PLAY_ICON + '</div>' +
        '<div class="oplus-mv__body">' +
          '<div class="oplus-mv__title online__title"></div>' +
          '<div class="oplus-mv__meta online__quality">' + (vars.quality || '') + (vars.info || '') + '</div>' +
        '</div>' +
      '</div>'
    );
    row.find('.oplus-mv__title').text(vars.title || '');
    return row;
  }

  function wrapTemplate() {
    var origGet = Lampa.Template.get;

    Lampa.Template.get = function (name, vars, like_static) {
      if (name === 'online_mod' && !like_static && vars && opt('cards') && inOnlineMod()) {
        try {
          if (typeof vars.season !== 'undefined' && typeof vars.episode !== 'undefined') return episodeCard(vars);
          return movieRow(vars);
        } catch (err) {
          console.log('Online+', 'template error', err);
        }
      }

      return origGet.apply(this, arguments);
    };
  }

  /* ------------------------------------------------------------ настройки */

  function addSettings() {
    if (!Lampa.SettingsApi) return;

    Lampa.SettingsApi.addComponent({
      component: 'online_plus',
      name: 'Online+',
      icon: '<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="4" width="20" height="14" rx="3" stroke="currentColor" stroke-width="2"/><path d="M10 8.5v5l4.5-2.5L10 8.5Z" fill="currentColor"/><path d="M7 21h10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
    });

    var params = [
      ['direct', 'Сразу открывать Online Mod', '«Смотреть» открывает серии без окна выбора источника. Долгое нажатие — окно выбора.'],
      ['chips', 'Сезоны плитками', 'Переключение сезона над списком серий. Озвучка — в «Фильтр».'],
      ['cards', 'Серии плиткой', 'Кадры серий, просмотренные отмечены галочкой, следующая — меткой «Далее».']
    ];

    params.forEach(function (p) {
      Lampa.SettingsApi.addParam({
        component: 'online_plus',
        param: {name: 'oplus_' + p[0], type: 'trigger', 'default': true},
        field: {name: p[1], description: p[2]}
      });
    });
  }

  /* ---------------------------------------------------------------- запуск */

  function start() {
    addStyles();
    wrapFilter();
    wrapTemplate();
    listenTimeline();
    addSettings();
    Lampa.Listener.follow('full', hookFull);
    window.addEventListener('keydown', onKey, true);
    console.log('Online+', 'loaded', VERSION);
  }

  if (window.appready) start();
  else {
    Lampa.Listener.follow('app', function (e) {
      if (e.type === 'ready') start();
    });
  }
})();
