const test = require('node:test'), assert = require('node:assert');
const T = require('./code.cjs');
const NOW = 1_800_000_000;
const CFG = { watchlist: ['Brandon Gill', 'Nick Fuentes', 'Clavicular'], topics: { looksmaxxing: ['looksmaxxing', 'mogging'] },
  newsQueries: {}, subreddits: [],
  rules: { spikeMultiplier: 3, spikeMinMentions: 5, oddsMovePoints: 10, oddsWindowMinutes: 60, fastPostScore: 500, fastPostMaxAgeHours: 6 } };
const post = (i, title, ts = NOW - 60, score = 10) => ({ source: 'reddit', id: 'p' + i, title, url: 'https://x/' + i, ts, score, kind: 'post', price: null, tag: '' });
const market = (id, title, price) => ({ source: 'polymarket', id, title, url: 'https://pm/' + id, ts: NOW, score: 0, kind: 'market', price, tag: '' });
const init = () => Object.assign(T.newState(), { initialized: true });
const kinds = a => a.map(x => x.kind);

test('full name matching', () => {
  assert.deepStrictEqual(Object.keys(T.matchTerms('Rep. Brandon Gill says', CFG)), ['Brandon Gill']);
  assert.deepStrictEqual(Object.keys(T.matchTerms('Vince Gill concert', CFG)), []);
  assert.deepStrictEqual(Object.keys(T.matchTerms('Clavicular mogging again', CFG)).sort(), ['Clavicular', 'mogging']);
});
test('first run: baseline, no alerts', () => {
  const items = Array.from({ length: 20 }, (_, i) => post(i, 'Nick Fuentes clip', NOW - 60, 9999)).concat([market('m1', 'Will Nick Fuentes be banned?', 0.4)]);
  const r = T.detect(items, T.newState(), CFG, NOW);
  assert.deepStrictEqual(r.alerts, []); assert.ok(r.state.initialized && r.state.knownMarkets.m1);
});
test('spike 3x', () => {
  const s = init(); s.mentions['Nick Fuentes'] = [1, 2, 3, 4, 5].map(h => [NOW - 3600 * h, 1]);
  const r = T.detect(Array.from({ length: 6 }, (_, i) => post(i, 'Nick Fuentes news ' + i)), s, CFG, NOW);
  assert.deepStrictEqual(kinds(r.alerts), ['spike']); assert.match(r.alerts[0].title, /Nick Fuentes/);
});
test('no spike below minimum', () => {
  const s = init(); s.mentions['Nick Fuentes'] = [1, 2, 3, 4, 5].map(h => [NOW - 3600 * h, 0]);
  assert.deepStrictEqual(T.detect([0, 1, 2, 3].map(i => post(i, 'Nick Fuentes')), s, CFG, NOW).alerts, []);
});
test('new matching market only', () => {
  const r = T.detect([market('m2', 'Will Clavicular hit 1M followers?', 0.3), market('m3', 'Fed rate cut?', 0.5)], init(), CFG, NOW);
  assert.deepStrictEqual(kinds(r.alerts), ['new_market']); assert.strictEqual(r.alerts[0].url, 'https://pm/m2');
});
test('odds move 10pts within window', () => {
  const s = init(); s.knownMarkets.m4 = NOW - 9999; s.markets.m4 = [[NOW - 1800, 0.20]];
  const r = T.detect([market('m4', 'Brandon Gill reelected?', 0.35)], s, CFG, NOW);
  assert.deepStrictEqual(kinds(r.alerts), ['odds_move']); assert.match(r.alerts[0].body, /20% → 35%/);
});
test('odds move ignores old prices', () => {
  const s = init(); s.knownMarkets.m4 = NOW - 9999; s.markets.m4 = [[NOW - 7200, 0.20]];
  assert.deepStrictEqual(T.detect([market('m4', 'Brandon Gill reelected?', 0.35)], s, CFG, NOW).alerts, []);
});
test('fast post + dedupe', () => {
  let s = init(); const items = [post(1, 'new mogging trend', NOW - 3600, 800)];
  const a = T.detect(items, s, CFG, NOW); const b = T.detect(items, a.state, CFG, NOW + 600);
  assert.deepStrictEqual(kinds(a.alerts), ['fast_post']); assert.deepStrictEqual(b.alerts, []);
});
test('alert log trimmed to 30 days', () => {
  const s = init(); s.alerts = [{ ts: NOW - 31 * 86400, kind: 'x', title: 'old', body: '', url: '' }];
  assert.deepStrictEqual(T.detect([], s, CFG, NOW).state.alerts, []);
});
test('parsers', () => {
  const [r] = T.parseReddit({ data: { children: [{ data: { id: 'a1', title: 'Mewing?', permalink: '/r/x/a1', created_utc: 1, score: 42 } }] } }, 'looksmaxxing');
  assert.deepStrictEqual([r.id, r.score, r.tag, r.url], ['reddit:a1', 42, 'looksmaxxing', 'https://www.reddit.com/r/x/a1']);
  const [p] = T.parsePolymarket([{ id: '9', question: 'Q?', slug: 'q', outcomePrices: '["0.37","0.63"]' }]);
  assert.deepStrictEqual([p.id, p.price, p.url], ['pm:9', 0.37, 'https://polymarket.com/market/q']);
  const [k1, k2] = T.parseKalshi({ markets: [{ ticker: 'KXBANCLAV', event_ticker: 'KXBANCLAV', title: 'Clavicular banned?', yes_bid: 23 },
                                             { ticker: 'B', title: 'b', yes_bid_dollars: '0.4100' }] });
  assert.strictEqual(k1.price, 0.23); assert.strictEqual(k2.price, 0.41);
  const [n] = T.parseRssItems('<rss><channel><item><title>Nick Shirley &amp; co</title><link>https://n/1</link><guid>g1</guid><pubDate>Mon, 07 Dec 2026 12:00:00 GMT</pubDate></item></channel></rss>');
  assert.deepStrictEqual([n.title, n.url, n.id, n.ts], ['Nick Shirley & co', 'https://n/1', 'gn:g1', Date.parse('2026-12-07T12:00:00Z') / 1000]);
  assert.deepStrictEqual(T.parsePolymarket([{ id: '1', question: 'x', outcomePrices: 'garbage' }])[0].price, null);
});
test('push plan caps and summarizes', () => {
  const al = Array.from({ length: 9 }, (_, i) => ({ title: 'a' + i, body: '', url: '' }));
  const plan = T.planPushes(al, 5);
  assert.strictEqual(plan.length, 5); assert.strictEqual(plan[4].title, '…and 5 more alerts');
  assert.strictEqual(T.planPushes(al.slice(0, 5), 5).length, 5);
});
