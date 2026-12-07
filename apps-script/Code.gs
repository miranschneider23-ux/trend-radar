/**
 * TREND RADAR — free always-on trend + prediction-market alerts.
 * Runs on Google Apps Script every 10 minutes. Pushes to your phone via ntfy
 * and emails you a copy.
 *
 * SETUP: paste this whole file into script.google.com, then pick `setup`
 * in the function menu and press Run. Approve the permissions. Done.
 */

// ======================= SETTINGS (edit freely) =======================
var CONFIG = {
  ntfyTopic: 'trend-radar-c1891e672fe5',   // the channel you subscribed to in the ntfy app
  emailAlerts: true,                        // also email each batch of alerts to you

  watchlist: ['James Fishback', 'Nick Fuentes', 'Myron Gaines', 'Brandon Gill', 'Nick Shirley', 'Clavicular'],

  topics: {
    looksmaxxing: ['looksmaxxing', 'looksmax', 'mewing', 'mogging', 'mogged', 'bonesmashing',
                   'bone smashing', 'canthal tilt', 'hunter eyes', 'jawline surgery', 'maxxing'],
    creator_culture: ['streamer drama', 'youtuber drama', 'kick streamer', 'banned on twitch']
  },

  // Custom news searches for names that are ambiguous alone.
  newsQueries: {
    'Clavicular': '"Clavicular" (streamer OR looksmaxxing OR Kick OR Twitch)',
    'Brandon Gill': '"Brandon Gill" congressman'
  },

  subreddits: ['looksmaxxing', 'LooksmaxxingAdvice', 'LivestreamFail', 'youtubedrama',
               'popculturechat', 'InternetCulture'],

  rules: {
    spikeMultiplier: 3,      // mentions >= 3x the trailing 24h average...
    spikeMinMentions: 5,     // ...and at least this many in the last hour
    oddsMovePoints: 10,      // market move, percentage points
    oddsWindowMinutes: 60,
    fastPostScore: 500,      // reddit upvotes...
    fastPostMaxAgeHours: 6   // ...within this many hours
  },
  maxPushesPerRun: 5
};
// ======================================================================

var HOUR = 3600;

/* ------------------------- entry points ------------------------- */

function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runWatcher') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runWatcher').timeBased().everyMinutes(10).create();
  sendPush({ kind: 'test', title: '✅ Trend Radar is live',
             body: 'Checking every 10 minutes. First run just learns what normal looks like.', url: '' });
  runWatcher();
  Logger.log('Setup done. Trigger installed; test push sent.');
}

function runWatcher() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    var now = Date.now() / 1000;
    var state = loadState();
    var items = fetchAll(CONFIG);
    var res = detect(items, state, CONFIG, now);
    saveState(res.state);
    if (res.alerts.length) {
      sendAllPushes(res.alerts);
      if (CONFIG.emailAlerts) emailAlerts(res.alerts);
    }
    Logger.log(items.length + ' items, ' + res.alerts.length + ' alerts');
  } finally {
    lock.releaseLock();
  }
}

/* --------------------------- detection --------------------------- */
// Pure logic: no Google services, so it can be tested anywhere.

function newState() {
  return { initialized: false, mentions: {}, seen: {}, markets: {}, knownMarkets: {}, alerts: [] };
}

function allTerms(cfg) {
  var out = cfg.watchlist.slice();
  Object.keys(cfg.topics).forEach(function (k) { out = out.concat(cfg.topics[k]); });
  return out;
}

var _rxCache = {};
function termRx(term) {
  if (!_rxCache[term]) {
    var esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    _rxCache[term] = new RegExp('(^|[^\\w])' + esc + '($|[^\\w])', 'i');
  }
  return _rxCache[term];
}

function matchTerms(text, cfg) {
  var found = {};
  allTerms(cfg).forEach(function (t) { if (termRx(t).test(text || '')) found[t] = true; });
  return found;
}

function keys(o) { return Object.keys(o).sort(); }
function pct(p) { return Math.round(p * 100) + '%'; }

function detect(items, state, cfg, now) {
  var r = cfg.rules, firstRun = !state.initialized, alerts = [];

  function fire(key, kind, title, body, url, cooldown) {
    var last = state.seen[key];
    if (last !== undefined && (cooldown === undefined || now - last < cooldown)) return;
    state.seen[key] = now;
    if (!firstRun) alerts.push({ ts: now, kind: kind, title: title, body: body, url: url });
  }

  // 1. mention spikes (non-market items from the last hour)
  var counts = {}, example = {};
  items.forEach(function (it) {
    if (it.kind === 'market' || now - it.ts > HOUR) return;
    var terms = matchTerms(it.title, cfg);
    if (it.tag) terms[it.tag] = true;
    Object.keys(terms).forEach(function (t) {
      counts[t] = (counts[t] || 0) + 1;
      if (!example[t]) example[t] = it;
    });
  });
  var spikeTerms = {};
  Object.keys(counts).concat(Object.keys(state.mentions)).forEach(function (t) { spikeTerms[t] = true; });
  Object.keys(spikeTerms).forEach(function (term) {
    var hist = (state.mentions[term] || []).filter(function (h) { return now - h[0] <= 24 * HOUR; });
    var c = counts[term] || 0;
    if (hist.length >= 3 && c >= r.spikeMinMentions) {
      var avg = hist.reduce(function (s, h) { return s + h[1]; }, 0) / hist.length;
      if (c >= r.spikeMultiplier * Math.max(avg, 1)) {
        var ex = example[term];
        fire('spike:' + term, 'spike', '🔥 ' + term + ' is spiking',
             c + ' mentions in the last hour (normal ≈' + avg.toFixed(1) + '). e.g. "' + ex.title.slice(0, 120) + '"',
             ex.url, 6 * HOUR);
      }
    }
    hist.push([now, c]);
    // keep one sample per ~10 min for 24h
    state.mentions[term] = hist.slice(-150);
  });

  // 2. markets: new matching markets + odds moves
  var win = r.oddsWindowMinutes * 60;
  items.forEach(function (it) {
    if (it.kind !== 'market') return;
    var terms = matchTerms(it.title, cfg);
    if (!Object.keys(terms).length) return;
    if (!state.knownMarkets[it.id]) {
      fire('market:' + it.id, 'new_market', '📈 New market: ' + it.title.slice(0, 90),
           'Matches ' + keys(terms).join(', ') + (it.price != null ? ' — now ' + pct(it.price) + ' YES' : ''), it.url);
      state.knownMarkets[it.id] = now;
    }
    if (it.price == null) return;
    var hist = (state.markets[it.id] || []).filter(function (h) { return now - h[0] <= win; });
    if (hist.length) {
      var old = hist[0][1];
      if (Math.abs(it.price - old) * 100 >= r.oddsMovePoints) {
        fire('odds:' + it.id, 'odds_move', (it.price > old ? '⬆️' : '⬇️') + ' Odds moving: ' + it.title.slice(0, 90),
             pct(old) + ' → ' + pct(it.price) + ' in under ' + r.oddsWindowMinutes + ' min', it.url, 2 * HOUR);
      }
    }
    hist.push([now, it.price]);
    state.markets[it.id] = hist;
  });

  // 3. fast-rising posts
  items.forEach(function (it) {
    if (it.kind === 'market' || it.score < r.fastPostScore) return;
    if (now - it.ts > r.fastPostMaxAgeHours * HOUR) return;
    var terms = matchTerms(it.title, cfg);
    if (it.tag) terms[it.tag] = true;
    if (!Object.keys(terms).length) return;
    fire('post:' + it.id, 'fast_post', '🚀 Taking off: ' + it.title.slice(0, 90),
         it.score.toLocaleString('en-US') + ' upvotes in ' + Math.round((now - it.ts) / HOUR) + 'h · ' + keys(terms).join(', '),
         it.url);
  });

  // 4. housekeeping
  Object.keys(state.seen).forEach(function (k) { if (now - state.seen[k] > 7 * 86400) delete state.seen[k]; });
  Object.keys(state.markets).forEach(function (k) {
    var h = state.markets[k];
    if (!h.length || now - h[h.length - 1][0] > 2 * 86400) delete state.markets[k];
  });
  Object.keys(state.knownMarkets).forEach(function (k) { if (now - state.knownMarkets[k] > 60 * 86400) delete state.knownMarkets[k]; });
  state.alerts = state.alerts.filter(function (a) { return now - a.ts <= 30 * 86400; }).concat(alerts);
  state.initialized = true;
  return { alerts: alerts, state: state };
}

/* ---------------------------- parsers ---------------------------- */
// Also pure, so they're testable.

function parseReddit(json, tag) {
  return ((json && json.data && json.data.children) || []).map(function (c) {
    var d = c.data;
    return { source: 'reddit', id: 'reddit:' + d.id, title: d.title || '',
             url: 'https://www.reddit.com' + (d.permalink || ''), ts: Number(d.created_utc || 0),
             score: Number(d.score || 0), kind: 'post', price: null, tag: tag || '' };
  });
}

function parsePolymarket(list) {
  return (list || []).map(function (m) {
    var price = null;
    try { price = parseFloat(JSON.parse(m.outcomePrices || '[]')[0]); } catch (e) {}
    if (isNaN(price)) price = null;
    return { source: 'polymarket', id: 'pm:' + m.id, title: m.question || '',
             url: 'https://polymarket.com/market/' + (m.slug || ''), ts: Date.now() / 1000,
             score: 0, kind: 'market', price: price, tag: '' };
  });
}

function parseKalshi(json) {
  return ((json && json.markets) || []).map(function (m) {
    var price = null;
    if (m.yes_bid_dollars != null || m.last_price_dollars != null) {
      price = parseFloat(m.yes_bid_dollars != null ? m.yes_bid_dollars : m.last_price_dollars);
    } else if (typeof m.yes_bid === 'number' || typeof m.last_price === 'number') {
      price = (m.yes_bid || m.last_price) / 100;
    }
    if (isNaN(price)) price = null;
    var title = [m.title, m.subtitle || m.yes_sub_title].filter(Boolean).join(' ');
    return { source: 'kalshi', id: 'k:' + m.ticker, title: title,
             url: 'https://kalshi.com/markets/' + String(m.event_ticker || m.ticker).toLowerCase(),
             ts: Date.now() / 1000, score: 0, kind: 'market', price: price, tag: '' };
  });
}

function parseRssItems(xmlText) {
  // Light regex parser so it works without XmlService (and in tests).
  var out = [], re = /<item>([\s\S]*?)<\/item>/g, m;
  function tag(block, name) {
    var mm = new RegExp('<' + name + '[^>]*>([\\s\\S]*?)</' + name + '>').exec(block);
    return mm ? mm[1].replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
                     .replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim() : '';
  }
  while ((m = re.exec(xmlText))) {
    var b = m[1], link = tag(b, 'link'), d = Date.parse(tag(b, 'pubDate'));
    out.push({ source: 'news', id: 'gn:' + (tag(b, 'guid') || link), title: tag(b, 'title'), url: link,
               ts: isNaN(d) ? Date.now() / 1000 : d / 1000, score: 0, kind: 'news', price: null, tag: '' });
  }
  return out;
}

/* ---------------------------- fetching ---------------------------- */

function fetchAll(cfg) {
  var UA = { 'User-Agent': 'trend-radar/0.1 (personal alert bot)' };
  var reqs = [], handlers = [];
  function add(url, handler) {
    reqs.push({ url: url, headers: UA, muteHttpExceptions: true });
    handlers.push(handler);
  }

  cfg.subreddits.forEach(function (sub) {
    var tag = /looksmax/i.test(sub) ? 'looksmaxxing' : '';
    ['new', 'hot'].forEach(function (listing) {
      add('https://www.reddit.com/r/' + sub + '/' + listing + '.json?limit=50',
          function (txt) { return parseReddit(JSON.parse(txt), tag); });
    });
  });

  var queries = cfg.watchlist.concat(cfg.topics.looksmaxxing.slice(0, 6));
  queries.forEach(function (q) {
    var query = cfg.newsQueries[q] || ('"' + q + '"');
    add('https://news.google.com/rss/search?q=' + encodeURIComponent(query + ' when:1d') + '&hl=en-US&gl=US&ceid=US:en',
        parseRssItems);
  });

  [0, 500].forEach(function (offset) {
    add('https://gamma-api.polymarket.com/markets?active=true&closed=false&limit=500&order=volume24hr&ascending=false&offset=' + offset,
        function (txt) { return parsePolymarket(JSON.parse(txt)); });
  });

  var items = [], seen = {};
  var responses = UrlFetchApp.fetchAll(reqs);
  responses.forEach(function (resp, i) {
    var code = resp.getResponseCode();
    if (code !== 200) { Logger.log('skip ' + reqs[i].url + ' → HTTP ' + code); return; }
    try {
      handlers[i](resp.getContentText()).forEach(function (it) {
        if (!seen[it.id]) { seen[it.id] = true; items.push(it); }
      });
    } catch (e) { Logger.log('parse fail ' + reqs[i].url + ': ' + e); }
  });

  // Kalshi pages are cursor-based, so fetch them in sequence.
  try {
    var cursor = '';
    for (var p = 0; p < 5; p++) {
      var url = 'https://api.elections.kalshi.com/trade-api/v2/markets?limit=1000&status=open' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
      var resp = UrlFetchApp.fetch(url, { headers: UA, muteHttpExceptions: true });
      if (resp.getResponseCode() !== 200) { Logger.log('kalshi HTTP ' + resp.getResponseCode()); break; }
      var data = JSON.parse(resp.getContentText());
      items = items.concat(parseKalshi(data));
      cursor = data.cursor;
      if (!cursor) break;
    }
  } catch (e) { Logger.log('kalshi failed: ' + e); }

  return items;
}

/* -------------------------- state + alerts -------------------------- */

var STATE_FILE = 'trend-radar-state.json';

function stateFile_() {
  var it = DriveApp.getFilesByName(STATE_FILE);
  return it.hasNext() ? it.next() : null;
}

function loadState() {
  try {
    var f = stateFile_();
    if (f) return JSON.parse(f.getBlob().getDataAsString());
  } catch (e) { Logger.log('state unreadable, starting fresh: ' + e); }
  return newState();
}

function saveState(state) {
  var txt = JSON.stringify(state), f = stateFile_();
  if (f) f.setContent(txt); else DriveApp.createFile(STATE_FILE, txt, 'application/json');
}

function sendPush(a) {
  var body = { topic: CONFIG.ntfyTopic, title: a.title, message: a.body || a.title, tags: [a.kind || 'alert'], priority: 4 };
  if (a.url) body.click = a.url;
  try {
    UrlFetchApp.fetch('https://ntfy.sh/', { method: 'post', contentType: 'application/json',
                                            payload: JSON.stringify(body), muteHttpExceptions: true });
  } catch (e) { Logger.log('push failed: ' + e); }
}

function planPushes(alerts, max) {
  if (alerts.length <= max) return alerts;
  var head = alerts.slice(0, max - 1), rest = alerts.slice(max - 1);
  return head.concat([{ kind: 'summary', title: '…and ' + rest.length + ' more alerts',
                        body: rest.map(function (a) { return a.title; }).join('; ').slice(0, 900), url: '' }]);
}

function sendAllPushes(alerts) { planPushes(alerts, CONFIG.maxPushesPerRun).forEach(sendPush); }

function emailAlerts(alerts) {
  var html = alerts.map(function (a) {
    return '<p><b>' + a.title + '</b><br>' + a.body + (a.url ? '<br><a href="' + a.url + '">' + a.url + '</a>' : '') + '</p>';
  }).join('');
  MailApp.sendEmail({ to: Session.getEffectiveUser().getEmail(),
                      subject: 'Trend Radar alert: ' + alerts[0].title + (alerts.length > 1 ? ' (+' + (alerts.length - 1) + ' more)' : ''),
                      htmlBody: html });
}

// Node test hook (ignored by Google).
if (typeof module !== 'undefined') {
  module.exports = { detect: detect, newState: newState, matchTerms: matchTerms, parseReddit: parseReddit,
                     parsePolymarket: parsePolymarket, parseKalshi: parseKalshi, parseRssItems: parseRssItems,
                     planPushes: planPushes, CONFIG: CONFIG };
}
