/*
 * TimeSync — синхронизация тайм-кодов Lampa между устройствами без CUB Premium.
 *
 * Lampa хранит отметки просмотра в localStorage под именем Lampa.Timeline.filename()
 * ('file_view' или 'file_view_<id профиля CUB>'), запись: {percent, time, duration, profile, updated}.
 * Без Premium Lampa их никуда не отправляет (src/interaction/timeline.js: Socket.send только при hasPremium).
 *
 * Плагин:
 *  - ловит свои изменения через Lampa.Timeline.listener 'update' и отправляет на свой сервер
 *    (Cloudflare Worker, см. timesync-worker/) пачкой: раз в 90 с и сразу при выходе из плеера;
 *  - забирает отметки при запуске, при открытии карточки и раз в 10 минут;
 *  - чужие отметки применяет через Lampa.Timeline.update({..., received: true}) — так же, как сам CUB;
 *  - для каждой серии побеждает запись с бо́льшим updated.
 *
 * На сервер уходят только: хеш серии, процент, минута, длительность, время изменения, имя хранилища (профиль).
 * Настройки: Lampa → Настройки → «Синхронизация тайм-кодов».
 */
(function () {
  'use strict';

  if (window.timesync_plugin_loaded) return;
  window.timesync_plugin_loaded = true;

  var VERSION = '0.1.1';
  var PUSH_DELAY = 90 * 1000;     // пачка изменений во время просмотра
  var PULL_EVERY = 10 * 60 * 1000;
  var PULL_MIN_GAP = 60 * 1000;   // при открытии карточек не чаще раза в минуту
  var BULK_LIMIT = 30;            // больше записей — пишем хранилище одним разом, без перерисовки каждой

  var applying = false;   // сейчас применяем чужие записи — их не отправлять обратно
  var pushTimer = null;
  var pushing = false;
  var pulling = false;
  var lastPull = 0;

  /* ------------------------------------------------------------ настройки */

  function enabled() {
    var v = Lampa.Storage.get('timesync_enabled', true);
    return v !== false && v !== 'false' && !!serverUrl() && !!token();
  }

  function serverUrl() {
    return (Lampa.Storage.get('timesync_url', '') + '').trim().replace(/\/+$/, '');
  }

  function token() {
    return (Lampa.Storage.get('timesync_token', '') + '').trim();
  }

  function fileName() {
    try {
      return Lampa.Timeline.filename ? Lampa.Timeline.filename() : 'file_view';
    } catch (e) {
      return 'file_view';
    }
  }

  function log() {
    var args = ['TimeSync'].concat([].slice.call(arguments));
    console.log.apply(console, args);
  }

  /* ------------------------------------------------- очередь на отправку */
  // {"<file>|<hash>": <штамп, когда изменилось>} — переживает перезапуск Lampa

  function dirtyGet() {
    var d = Lampa.Storage.get('timesync_dirty', '{}');
    if (typeof d === 'string') {
      try { d = JSON.parse(d); } catch (e) { d = {}; }
    }
    return d && typeof d === 'object' ? d : {};
  }

  function dirtySet(d) {
    Lampa.Storage.set('timesync_dirty', d, true);
  }

  function markDirty(file, hash, stamp) {
    var d = dirtyGet();
    d[file + '|' + hash] = stamp || Date.now();
    dirtySet(d);
  }

  /* --------------------------------------------------------------- сеть */

  function request(method, path, body, done) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, serverUrl() + path, true);
    xhr.timeout = 20000;
    xhr.setRequestHeader('Authorization', 'Bearer ' + token());
    if (body) xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.onload = function () {
      var data = null;
      try { data = JSON.parse(xhr.responseText); } catch (e) {}
      if (xhr.status === 200 && data && data.ok) done(null, data);
      else done((data && data.error) || ('HTTP ' + xhr.status));
    };
    xhr.onerror = function () { done('нет связи'); };
    xhr.ontimeout = function () { done('таймаут'); };
    xhr.send(body ? JSON.stringify(body) : null);
  }

  /* ------------------------------------------------------- чтение/запись */

  function localAll() {
    var v = Lampa.Storage.get(fileName(), {});
    if (typeof v === 'string') {
      try { v = JSON.parse(v); } catch (e) { v = {}; }
    }
    return v && typeof v === 'object' ? v : {};
  }

  function norm(rec) {
    if (typeof rec === 'number') return {percent: rec, time: 0, duration: 0, updated: 0};
    if (!rec || typeof rec !== 'object') return null;
    return {
      percent: rec.percent || 0,
      time: rec.time || 0,
      duration: rec.duration || 0,
      updated: rec.updated || 0
    };
  }

  // Применить записи с сервера, которые новее локальных. Возвращает число применённых.
  function applyRemote(items) {
    var file = fileName();
    var local = localAll();
    var dirty = dirtyGet();
    var newer = [];
    var hash, r, l;

    for (hash in items) {
      r = items[hash];
      l = norm(local[hash]);
      if (!r || typeof r.updated !== 'number') continue;
      var ldirty = dirty[file + '|' + hash] || 0;
      var lstamp = Math.max(l ? l.updated : 0, ldirty);
      if (r.updated > lstamp) newer.push(hash);
    }

    // свои записи, которых нет на сервере или там они старее, — отправить
    var added = false;
    for (hash in local) {
      l = norm(local[hash]);
      if (!l || !l.percent && !l.time) continue;
      r = items[hash];
      var stamp = l.updated || 1;
      if (!r || stamp > (r.updated || 0)) {
        if (!dirty[file + '|' + hash]) {
          dirty[file + '|' + hash] = stamp;
          added = true;
        }
      }
    }
    if (added) {
      dirtySet(dirty);
      schedulePush(3000);
    }

    if (!newer.length) return 0;

    applying = true;
    try {
      if (newer.length > BULK_LIMIT && Lampa.Timeline.read) {
        // много записей (первая синхронизация): одна запись в хранилище и перечитать
        newer.forEach(function (h) {
          var it = items[h];
          var old = local[h] && typeof local[h] === 'object' ? local[h] : {};
          local[h] = Object.assign({}, old, {
            percent: it.percent, time: it.time, duration: it.duration,
            profile: old.profile || 0, updated: it.updated
          });
        });
        Lampa.Storage.set(file, local);
        Lampa.Timeline.read();
      } else {
        newer.forEach(function (h) {
          var it = items[h];
          var old = local[h] && typeof local[h] === 'object' ? local[h] : {};
          Lampa.Timeline.update({
            hash: h,
            percent: it.percent,
            time: it.time,
            duration: it.duration,
            profile: old.profile || 0,
            updated: it.updated,
            received: true
          });
        });
      }
    } catch (e) {
      log('apply error', e && e.message);
    }
    applying = false;

    log('получено', newer.length);
    return newer.length;
  }

  function pull(force, done) {
    done = done || function () {};
    if (!enabled() || pulling) return done('выключено или уже идёт');
    if (!force && Date.now() - lastPull < PULL_MIN_GAP) return done(null, 0);

    pulling = true;
    lastPull = Date.now();
    var file = fileName();

    request('GET', '/v1/timeline?profile=' + encodeURIComponent(file), null, function (err, data) {
      pulling = false;
      if (err) {
        log('pull error', err);
        return done(err);
      }
      if (file !== fileName()) return done(null, 0); // профиль сменился за время запроса
      done(null, applyRemote(data.items || {}));
    });
  }

  function schedulePush(delay) {
    if (!enabled()) return;
    if (pushTimer) {
      if (delay >= PUSH_DELAY) return; // уже запланирована
      clearTimeout(pushTimer);
    }
    pushTimer = setTimeout(function () {
      pushTimer = null;
      push();
    }, delay);
  }

  function push(done) {
    done = done || function () {};
    if (!enabled()) return done('выключено');
    if (pushing) {
      schedulePush(5000);
      return done(null, 0);
    }

    var file = fileName();
    var dirty = dirtyGet();
    var local = localAll();
    var items = {};
    var sent = {};
    var count = 0;

    for (var key in dirty) {
      var sep = key.lastIndexOf('|');
      if (key.slice(0, sep) !== file) continue;
      var hash = key.slice(sep + 1);
      var l = norm(local[hash]);
      sent[key] = dirty[key];
      if (!l) continue;
      // у старых версий Lampa нет updated — берём время, когда заметили изменение
      items[hash] = {percent: l.percent, time: l.time, duration: l.duration, updated: l.updated || dirty[key]};
      count++;
    }

    if (!Object.keys(sent).length) return done(null, 0);

    pushing = true;
    request('POST', '/v1/timeline?profile=' + encodeURIComponent(file), {items: items}, function (err, data) {
      pushing = false;
      if (err) {
        log('push error', err);
        schedulePush(PUSH_DELAY);
        return done(err);
      }
      // убрать из очереди то, что не менялось за время запроса
      var now = dirtyGet();
      for (var k in sent) if (now[k] === sent[k]) delete now[k];
      dirtySet(now);
      log('отправлено', count, 'изменено на сервере', data.changed);
      if (file === fileName() && data.items) applyRemote(data.items);
      done(null, count);
    });
  }

  /* ------------------------------------------------------------ события */

  function onTimelineUpdate(e) {
    if (applying || !e || !e.data || !e.data.hash) return;
    var road = e.data.road || {};
    markDirty(fileName(), e.data.hash, road.updated || Date.now());
    schedulePush(PUSH_DELAY);
  }

  function syncNow(silent) {
    if (!enabled()) {
      if (!silent) Lampa.Noty.show('TimeSync: укажите адрес сервера и пароль');
      return;
    }
    push(function (perr, sent) {
      pull(true, function (err, got) {
        if (silent) return;
        var e = perr || err;
        Lampa.Noty.show(e ? 'TimeSync: ошибка — ' + e : 'TimeSync: отправлено ' + (sent || 0) + ', получено ' + (got || 0));
      });
    });
  }

  // пароль не показываем открытым текстом в настройках
  function maskToken(item) {
    var el = item ? $(item) : $('.settings-param[data-name="timesync_token"]');
    var t = token();
    el.find('.settings-param__value').text(t ? '••••••••' : 'не задан');
  }

  function addSettings() {
    if (!Lampa.SettingsApi) return;

    Lampa.SettingsApi.addComponent({
      component: 'timesync',
      name: 'Синхронизация тайм-кодов',
      icon: '<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2"/><path d="M12 7v5l3 2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
    });

    Lampa.SettingsApi.addParam({
      component: 'timesync',
      param: {name: 'timesync_enabled', type: 'trigger', 'default': true},
      field: {name: 'Синхронизировать', description: 'Отметки «Просмотрено» и «Осталось N мин» общие для всех ТВ с этим паролем.'}
    });

    Lampa.SettingsApi.addParam({
      component: 'timesync',
      param: {name: 'timesync_url', type: 'input', values: '', 'default': '', placeholder: 'https://lampa-timesync.<имя>.workers.dev'},
      field: {name: 'Адрес сервера', description: 'Адрес своего Cloudflare Worker.'}
    });

    Lampa.SettingsApi.addParam({
      component: 'timesync',
      param: {name: 'timesync_token', type: 'input', values: '', 'default': '', placeholder: 'пароль'},
      field: {name: 'Пароль', description: 'Тот же, что TOKEN на сервере.'},
      onRender: function (item) { setTimeout(function () { maskToken(item); }, 0); },
      onChange: function () { setTimeout(function () { maskToken(); }, 0); }
    });

    Lampa.SettingsApi.addParam({
      component: 'timesync',
      param: {name: 'timesync_now', type: 'button'},
      field: {name: 'Синхронизировать сейчас', description: 'Версия плагина ' + VERSION},
      onChange: function () { syncNow(false); }
    });
  }

  function start() {
    if (!Lampa.Timeline || !Lampa.Timeline.listener) {
      log('нет Lampa.Timeline, плагин не работает');
      return;
    }

    addSettings();
    Lampa.Timeline.listener.follow('update', onTimelineUpdate);

    if (Lampa.Player && Lampa.Player.listener) {
      Lampa.Player.listener.follow('destroy', function () { schedulePush(2000); });
    }

    Lampa.Listener.follow('full', function (e) {
      if (e.type === 'complite') pull(false);
    });

    // сменился аккаунт/профиль — тянем отметки нового профиля
    Lampa.Storage.listener.follow('change', function (e) {
      if (e.name === 'account' || e.name === 'account_use') setTimeout(function () { pull(true); }, 3000);
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) push(); // Lampa уходит в фон — отправить сразу, таймер может не успеть
      else pull(false);
    });

    setInterval(function () { pull(true); }, PULL_EVERY);
    setTimeout(function () { syncNow(true); }, 3000);

    log('loaded', VERSION);
  }

  if (window.appready) start();
  else {
    Lampa.Listener.follow('app', function (e) {
      if (e.type === 'ready') start();
    });
  }
})();
