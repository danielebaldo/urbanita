import {
  installDom, installFetch, tick, loadApp, installFakeLeaflet, installFakeMatchMedia,
  installFastClock
} from './harness.js';
import { makeWorld } from './world.js';

let pass = 0, fail = 0;
const group = n => console.log('\n' + n);
const check = (name, cond, extra) => {
  if (cond) { console.log('  PASS  ' + name); pass++; }
  else { console.log('  FAIL  ' + name + (extra ? '\n        ' + String(extra).slice(0, 300) : '')); fail++; }
};

const settle = () => tick(40);

/* js/wdqs.js is built out of deadlines (20s) and backoffs (500ms), and the
   behaviour worth testing — what it does when a request times out — would
   otherwise cost real seconds per assertion. installFastClock() collapses
   those to event-loop turns.

   It's installed per group rather than globally: collapsing every long
   timer at once changes the ordering other parts of the suite depend on
   (the theme and random-city groups both went red under it). Each group
   that needs it takes it, then hands the real clock back. */
async function withFastClock(run) {
  const restore = installFastClock();
  try { await run(); } finally { restore(); }
}

async function boot({ search = '', world = makeWorld() } = {}) {
  const dom = installDom({ search });
  const calls = installFetch(world);
  const app = await loadApp();
  return { ...dom, calls, app, world };
}
const submit = (els, value) => {
  els['city-input'].value = value;
  els['search-form'].dispatch('submit', { preventDefault() {} });
};

/* ========================================================================== */

group('1. Pure helpers (wiki.js)');
{
  const { stripTags, claimIds, claimId, claimQuantity } = await import('../js/wiki.js');

  check('stripTags removes markup',
    stripTags('<span class="searchmatch">Lisbon</span> is') === 'Lisbon is');
  check('stripTags decodes entities',
    stripTags('caf&amp;eacute; &quot;X&quot;').includes('"X"'));

  const claims = { P31: [
    { rank: 'normal',     mainsnak: { snaktype: 'value',   datavalue: { value: { id: 'Q515' } } } },
    { rank: 'deprecated', mainsnak: { snaktype: 'value',   datavalue: { value: { id: 'Q999' } } } },
    { rank: 'normal',     mainsnak: { snaktype: 'novalue' } },
    { rank: 'normal' },
    null
  ]};
  const ids = claimIds(claims, 'P31');
  check('claimIds keeps normal-rank values', ids.includes('Q515'));
  check('claimIds drops deprecated', !ids.includes('Q999'));
  check('claimIds survives novalue / missing snaks', ids.length === 1, JSON.stringify(ids));
  check('claimIds on missing property returns []', claimIds({}, 'P31').length === 0);
  check('claimIds on undefined claims returns []', claimIds(undefined, 'P31').length === 0);

  const claimsP17 = { P17: [
    { rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: { id: 'Q45' } } } }
  ]};
  check('claimId returns the entity id', claimId(claimsP17, 'P17') === 'Q45');
  check('claimId on missing property returns null', claimId({}, 'P17') === null);

  const claimsQty = { P1082: [
    { rank: 'deprecated', mainsnak: { snaktype: 'value', datavalue: { value: { amount: '+999', unit: '1' } } } },
    { rank: 'normal',     mainsnak: { snaktype: 'value', datavalue: { value: { amount: '+506654', unit: '1' } } } },
    { rank: 'preferred',  mainsnak: { snaktype: 'value', datavalue: { value: { amount: '+520000', unit: '1' } } },
      qualifiers: { P585: [{ snaktype: 'value', datavalue: { value: { time: '+2021-00-00T00:00:00Z' } } }] } }
  ]};
  const qty = claimQuantity(claimsQty, 'P1082');
  check('claimQuantity prefers the preferred-rank statement', qty.amount === 520000, qty.amount);
  check('claimQuantity ignores deprecated statements over normal/preferred ones', qty.amount !== 999);
  check('claimQuantity treats unit "1" as dimensionless', qty.unitQid === null);
  check('claimQuantity reads the point-in-time qualifier as a year', qty.year === 2021, qty.year);
  check('claimQuantity on missing property returns null', claimQuantity({}, 'P1082') === null);

  const claimsQtyNoYear = { P1082: [
    { rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: { amount: '+254436', unit: '1' } } } }
  ]};
  check('claimQuantity year is null when there is no qualifier',
    claimQuantity(claimsQtyNoYear, 'P1082').year === null);

  const claimsArea = { P2046: [
    { rank: 'normal', mainsnak: { snaktype: 'value', datavalue: {
      value: { amount: '+100.05', unit: 'http://www.wikidata.org/entity/Q712226' } } } }
  ]};
  const area = claimQuantity(claimsArea, 'P2046');
  check('claimQuantity extracts the unit Q-ID off the entity URI', area.unitQid === 'Q712226', area.unitQid);
  check('claimQuantity parses the amount as a number', area.amount === 100.05, area.amount);
}

/* ========================================================================== */

group('2. Settlement classification');
{
  const world = makeWorld();
  installDom(); const calls = installFetch(world);
  const wiki = await import('../js/wiki.js');
  wiki._resetCaches();

  const direct = await wiki.classifySettlements(['Q597']);
  check('city matches at depth 0 (Lisbon)', direct.get('Q597') === true);
  check('depth-0 match costs one request', calls.length === 1, 'calls=' + calls.length);

  wiki._resetCaches();
  const hop = await wiki.classifySettlements(['Q1479']);
  check('commune of France resolves via subclass walk (Bordeaux)', hop.get('Q1479') === true);

  wiki._resetCaches();
  const cityState = await wiki.classifySettlements(['Q334']);
  check('city-state counts as a city (Singapore)', cityState.get('Q334') === true);

  wiki._resetCaches();
  const mixed = await wiki.classifySettlements(['Q251', 'Q3757', 'Q39231']);
  check('programming language rejected', mixed.get('Q251') === false);
  check('island rejected', mixed.get('Q3757') === false);
  check('mountain rejected', mixed.get('Q39231') === false);

  wiki._resetCaches();
  const before = calls.length;
  await wiki.classifySettlements(['Q597', 'Q36433', 'Q3630']);
  const batched = calls.length - before;
  check('three cities resolve in one batched request', batched === 1, 'requests=' + batched);

  const after = calls.length;
  await wiki.classifySettlements(['Q597', 'Q36433']);
  check('repeat classification hits cache (no network)', calls.length === after);
}

/* ========================================================================== */

group('3. Title -> Q-ID mapping');
{
  const world = makeWorld();
  installDom(); installFetch(world);
  const wiki = await import('../js/wiki.js');
  wiki._resetCaches();

  const map = await wiki.fetchQids(['Lisbon', 'Porto']);
  check('maps plain titles', map.get('Lisbon') === 'Q597' && map.get('Porto') === 'Q36433');

  const norm = await wiki.fetchQids(['lisbon']);
  check('follows normalisation (lisbon -> Lisbon)', norm.get('lisbon') === 'Q597');

  const missing = await wiki.fetchQids(['Nonexistent Place']);
  check('unknown title yields no entry', !missing.has('Nonexistent Place'));
}

/* ========================================================================== */

group('4. Key facts (wiki.js)');
{
  const world = makeWorld();
  installDom(); const calls = installFetch(world);
  const wiki = await import('../js/wiki.js');
  wiki._resetCaches();

  const lisbon = await wiki.fetchFacts('Q597');
  check('population extracted', lisbon.population === 506654, lisbon.population);
  check('population year extracted', lisbon.populationYear === 2021, lisbon.populationYear);
  check('country label resolved', lisbon.country === 'Portugal', lisbon.country);
  check('area value + unit resolved',
    lisbon.area && lisbon.area.value === 100.05 && lisbon.area.unit === 'km²',
    JSON.stringify(lisbon.area));
  check('elevation value + unit resolved',
    lisbon.elevation && lisbon.elevation.value === 2 && lisbon.elevation.unit === 'm',
    JSON.stringify(lisbon.elevation));
  check('timezone label resolved', lisbon.timezone === 'Western European Time', lisbon.timezone);

  wiki._resetCaches();
  const porto = await wiki.fetchFacts('Q36433');
  check('city with no Wikidata facts returns all fields null',
    porto.population === null && porto.populationYear === null && porto.country === null &&
    porto.area === null && porto.elevation === null && porto.timezone === null,
    JSON.stringify(porto));

  wiki._resetCaches();
  const bordeaux = await wiki.fetchFacts('Q1479');
  check('partial facts: population present', bordeaux.population === 254436, bordeaux.population);
  check('partial facts: population year absent stays null (no qualifier in fixture)',
    bordeaux.populationYear === null, bordeaux.populationYear);
  check('partial facts: country present', bordeaux.country === 'France', bordeaux.country);
  check('partial facts: timezone absent stays null', bordeaux.timezone === null, bordeaux.timezone);

  wiki._resetCaches();
  const unrecognized = await wiki.fetchFacts('Q999999');
  check('unrecognized unit is omitted rather than shown as a bare number',
    unrecognized.area === null, JSON.stringify(unrecognized));

  wiki._resetCaches();
  await wiki.classifySettlements(['Q597']);
  const before = calls.length;
  await wiki.fetchFacts('Q597');
  const extra = calls.length - before;
  check('facts reuse the entity-claims cache from classification (only a labels request)',
    extra === 1, 'extra requests=' + extra);
}

/* ========================================================================== */

group('5. A real city renders');
{
  const { els } = await boot();
  submit(els, 'Lisbon');
  await settle();

  const out = els['results'].textContent;
  check('title shown', out.includes('Lisbon'));
  check('extract shown', out.includes('largest city of Portugal'));
  check('coords formatted', out.includes('38.722') && out.includes('W'), out);
  check('source link present',
    els['results'].findAll('a').some(a => a.getAttribute('href')?.includes('/wiki/Lisbon')));
  check('no "doesn\u2019t look like a city" warning', !out.includes('look like a city'));
}

/* ========================================================================== */

group('6. Non-city is rejected and alternatives offered');
{
  const { els } = await boot();
  submit(els, 'Java');
  await settle();

  const out = els['results'].textContent;
  check('rejects the programming language', out.includes('look like a city'), out);

  const options = els['results'].byClass('option-link').map(b => b.textContent);
  check('offers Jakarta', options.includes('Jakarta'), JSON.stringify(options));
  check('does not offer the language', !options.includes('Java (programming language)'),
    JSON.stringify(options));
  check('does not offer the island', !options.includes('Java'), JSON.stringify(options));
  check('no override to view the rejected article', els['results'].byClass('override').length === 0);
}

/* ========================================================================== */

group('7. Coordinates alone would have been wrong (Mount Fuji)');
{
  const { els } = await boot();
  submit(els, 'Mount Fuji');
  await settle();
  const out = els['results'].textContent;
  check('mountain rejected despite having coordinates', out.includes('look like a city'), out);
  check('nearby city offered instead',
    els['results'].byClass('option-link').some(b => b.textContent === 'Fujinomiya'));
}

/* ========================================================================== */

group('8. Disambiguation pages');
{
  const { els } = await boot();
  submit(els, 'Springfield');
  await settle();
  const out = els['results'].textContent;
  check('disambiguation detected', out.includes('Several places share that name'), out);
  const options = els['results'].byClass('option-link').map(b => b.textContent);
  check('lists the real Springfields', options.includes('Springfield, Massachusetts') &&
    options.includes('Springfield, Illinois'), JSON.stringify(options));
  check('filters out the fictional one',
    !options.includes('Springfield (The Simpsons)'), JSON.stringify(options));
}

/* ========================================================================== */

group('9. 404 with no city matches');
{
  const { els } = await boot();
  submit(els, 'Zzzqqq');
  await settle();
  const out = els['results'].textContent;
  check('shows "No article found"', out.includes('No article found'), out);
  check('explains the miss', out.includes('Nothing matched') || out.includes('No towns or cities'), out);
}

/* ========================================================================== */

group('10. Shareable ?city= URLs');
{
  const { els, loc, historyLog, doc } = await boot();
  submit(els, 'Lisbon');
  await settle();

  check('URL updated', loc.search === '?city=Lisbon', loc.search);
  check('history entry pushed, not replaced', historyLog.at(-1).type === 'push');
  check('document title updated', doc.title.startsWith('Lisbon \u2014 Urban\u00ecta'), doc.title);

  submit(els, 'Porto');
  await settle();
  check('second search pushes again', historyLog.filter(h => h.type === 'push').length === 2);
  check('URL now Porto', loc.search === '?city=Porto', loc.search);
}

group('11. Deep link on first load');
{
  const { els, calls } = await boot({ search: '?city=Kyoto' });
  await tick(3);
  check('lookup fired from URL', calls.some(u => u.includes('summary/Kyoto')), calls[0]);
  check('input prefilled', els['city-input'].value === 'Kyoto', els['city-input'].value);
}

group('12. Back button');
{
  const { els, win, historyLog } = await boot();
  submit(els, 'Lisbon');
  await settle();
  submit(els, 'Porto');
  await settle();

  const pushesBefore = historyLog.filter(h => h.type === 'push').length;
  win.dispatch('popstate', { state: { city: 'Lisbon' } });
  await settle();

  check('renders the previous city', els['results'].textContent.includes('Lisbon'));
  check('popstate does not push a new entry',
    historyLog.filter(h => h.type === 'push').length === pushesBefore);
}

/* ========================================================================== */

group('13. Picking an alternative loads it');
{
  const { els, loc } = await boot();
  submit(els, 'Java');
  await settle();
  els['results'].byClass('option-link').find(b => b.textContent === 'Jakarta').click();
  await settle();
  check('Jakarta rendered', els['results'].textContent.includes('capital of Indonesia'),
    els['results'].textContent);
  check('URL follows the pick', loc.search === '?city=Jakarta', loc.search);
}

/* ========================================================================== */

group('14. Race condition');
{
  const world = makeWorld(); world.delay = 20;
  const { els } = await boot({ world });
  submit(els, 'Lisbon');
  await tick(1);
  submit(els, 'Porto');
  await new Promise(r => setTimeout(r, 120));
  await settle();
  const out = els['results'].textContent;
  check('shows Porto', out.includes('Porto is a city'), out);
  check('stale Lisbon response discarded', !out.includes('largest city of Portugal'), out);
}

/* ========================================================================== */

group('15. Wikidata unreachable: degrade, do not block');
{
  const world = makeWorld();
  world.down = /wikidata\.org/;
  const { els } = await boot({ world });
  submit(els, 'Lisbon');
  await settle();
  const out = els['results'].textContent;
  check('city still shown via coordinate fallback', out.includes('largest city of Portugal'), out);
  check('no error state', !out.includes('Something went wrong'));
}

/* ========================================================================== */

group('16. Hostile payload is never parsed as HTML');
{
  const world = makeWorld();
  world.articles['Evil'] = {
    type: 'standard', title: '<img src=x onerror=alert(1)>',
    description: '<script>alert(2)</script>', extract: 'benign',
    coordinates: { lat: 0, lon: 0 },
    content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Evil' } }
  };
  world.qids['<img src=x onerror=alert(1)>'] = 'Q597';
  const { els } = await boot({ world });
  submit(els, 'Evil');
  await settle();
  check('no <img> from payload', els['results'].findAll('img').length === 0);
  check('no <script> from payload', els['results'].findAll('script').length === 0);
  check('rendered as literal text',
    els['results'].textContent.includes('<img src=x onerror=alert(1)>'));
}

/* ========================================================================== */

group('17. Full app boot — facts render');
{
  const { els } = await boot();
  submit(els, 'Lisbon');
  await settle();

  const factsBoxes = els['results'].byClass('facts');
  check('facts box renders for Lisbon', factsBoxes.length === 1);
  const factsText = factsBoxes[0].textContent;
  check('shows population formatted with thousands separator', factsText.includes('506,654'), factsText);
  check('shows the population’s source year in parentheses',
    factsText.includes('506,654 (2021)'), factsText);
  check('shows country', factsText.includes('Portugal'), factsText);
  check('shows area with unit', factsText.includes('100.05') && factsText.includes('km²'), factsText);
  check('shows elevation with unit', factsText.includes('2 m'), factsText);
  check('shows timezone', factsText.includes('Western European Time'), factsText);

  submit(els, 'Porto');
  await settle();
  check('no facts box when Wikidata has no claims for the city',
    els['results'].byClass('facts').length === 0);
  check('map container still renders (coordinates are independent of facts)',
    els['results'].byClass('map-container').length === 1);

  submit(els, 'Bordeaux');
  await settle();
  const bordeauxBox = els['results'].byClass('facts');
  check('facts box renders with only the populated rows', bordeauxBox.length === 1);
  const dts = bordeauxBox[0].findAll('dt').map(d => d.textContent);
  check('shows Population row', dts.includes('Population'), JSON.stringify(dts));
  check('shows Country row', dts.includes('Country'), JSON.stringify(dts));
  check('omits Timezone row (no claim in fixture)', !dts.includes('Timezone'), JSON.stringify(dts));
  check('omits Area row (no claim in fixture)', !dts.includes('Area'), JSON.stringify(dts));
}

/* ========================================================================== */

group('18. Map lifecycle');
{
  /* No Leaflet loaded: container renders, nothing throws. */
  const { els } = await boot();
  submit(els, 'Lisbon');
  await settle();
  check('map container renders even without Leaflet loaded',
    els['results'].byClass('map-container').length === 1);

  /* With a fake Leaflet: instances are created and torn down across renders. */
  const world = makeWorld();
  const dom = installDom();
  const leafletInstances = installFakeLeaflet();
  const media = installFakeMatchMedia(false);
  installFetch(world);
  await loadApp();
  const els2 = dom.els;

  submit(els2, 'Lisbon');
  await settle();
  check('first search creates a map instance', leafletInstances.length === 1);
  check('first instance is not removed', leafletInstances[0].removed === false);

  submit(els2, 'Porto');
  await settle();
  check('second search creates a second instance', leafletInstances.length === 2);
  check('first instance is torn down when replaced', leafletInstances[0].removed === true);
  check('second instance is left alive', leafletInstances[1].removed === false);

  submit(els2, 'Lisbon');   // cache hit
  await settle();
  check('cache-hit re-render creates a fresh map instance without a new claims fetch',
    leafletInstances.length === 3 && leafletInstances[1].removed === true);

  dom.win.dispatch('popstate', { state: { city: 'Porto' } });
  await settle();
  check('back button reattaches a map for the restored city',
    leafletInstances.length === 4 && leafletInstances[2].removed === true);

  check('a theme-change listener was registered for the live map', media.listenerCount() === 1);
  media.setDark(true);
  check('flipping the OS theme does not throw or remove the live map',
    leafletInstances[3].removed === false);
}

/* ========================================================================== */

group('19. Light/dark switch');
{
  const world = makeWorld();
  const dom = installDom();
  const leafletInstances = installFakeLeaflet();
  installFakeMatchMedia(false);   // OS prefers light
  installFetch(world);
  await loadApp();
  const els = dom.els;
  const toggle = els['theme-toggle'];

  check('starts unpressed, offers to switch to dark',
    toggle.getAttribute('aria-pressed') === 'false' && toggle.textContent.includes('Dark'),
    toggle.textContent);

  submit(els, 'Lisbon');
  await settle();
  check('map attaches with light tiles, matching the OS',
    leafletInstances[0].tileUrl.includes('Light_Gray'), leafletInstances[0].tileUrl);
  /* Esri keeps place names in a layer of their own, so each theme is a base
     plus a transparent label layer — two tile layers, and the marker. */
  const layerCount = leafletInstances[0].layers.length;
  check('both the base and its labels are added', layerCount === 3, layerCount);

  toggle.click();
  check('data-theme set to dark', dom.doc.documentElement.dataset.theme === 'dark');
  check('persisted to localStorage', dom.localStorage.getItem('urbanita-theme') === 'dark');
  check('button flips: pressed, now offers light',
    toggle.getAttribute('aria-pressed') === 'true' && toggle.textContent.includes('Light'),
    toggle.textContent);
  check('the live map swaps to dark tiles immediately',
    leafletInstances[0].tileUrl.includes('Dark_Gray'), leafletInstances[0].tileUrl);
  /* Every layer of the old scheme has to come off, not just the base: a
     light base left underneath would show through the new dark one, and a
     stale label layer would print the names twice. */
  check('swapping replaces both layers rather than stacking them',
    leafletInstances[0].layers.length === 3, leafletInstances[0].layers.length);
  check('no light tiles left anywhere on the map',
    leafletInstances[0].layers.every(l => !(l.url || '').includes('Light_Gray')),
    leafletInstances[0].layers.map(l => l.url).join(' '));

  /* Both theme-color metas take the chosen colour, not just the one whose
     media query happens to match: a manual choice is exactly the case those
     queries can't see, so whichever the browser picks has to agree with the
     page. */
  check('both theme-color metas follow the manual choice to dark',
    dom.metas.every(m => m.getAttribute('content') === '#27161e'),
    dom.metas.map(m => m.getAttribute('content')).join(' '));

  toggle.click();
  check('toggling back sets light', dom.doc.documentElement.dataset.theme === 'light');
  check('persisted', dom.localStorage.getItem('urbanita-theme') === 'light');
  check('the live map swaps back to light tiles',
    leafletInstances[0].tileUrl.includes('Light_Gray'), leafletInstances[0].tileUrl);
  check('and the metas follow it back',
    dom.metas.every(m => m.getAttribute('content') === '#fdeeed'),
    dom.metas.map(m => m.getAttribute('content')).join(' '));
}

/* ========================================================================== */

group('19b. A remembered choice reaches the theme-color metas on load');
{
  /* The inline <head> script applies a saved choice before first paint, but
     deliberately touches nothing except the attribute — so on a page loaded
     under an OS that disagrees, the metas start on the OS's colour and
     js/theme.js has to catch them up without anyone clicking anything. */
  const dom = installDom();
  installFakeLeaflet();
  installFakeMatchMedia(false);               // OS prefers light
  installFetch(makeWorld());
  dom.doc.documentElement.setAttribute('data-theme', 'dark');   // what the inline script did
  await loadApp();

  check('the saved dark choice is pushed to both metas at startup',
    dom.metas.every(m => m.getAttribute('content') === '#27161e'),
    dom.metas.map(m => m.getAttribute('content')).join(' '));
}

/* ========================================================================== */

group('19c. Left alone when there is no manual choice');
{
  /* No saved choice means the metas' own media queries are already right,
     and pinning them to today's OS setting would stop them tracking it. */
  const dom = installDom();
  installFakeLeaflet();
  installFakeMatchMedia(true);                // OS prefers dark
  installFetch(makeWorld());
  await loadApp();

  check('the metas keep their media-scoped defaults',
    dom.metas.map(m => m.getAttribute('content')).join(' ') === '#fdeeed #27161e',
    dom.metas.map(m => m.getAttribute('content')).join(' '));
}

/* ========================================================================== */

group('20. A manual theme choice overrides the OS, in both directions');
{
  const world = makeWorld();
  const dom = installDom();
  const leafletInstances = installFakeLeaflet();
  const media = installFakeMatchMedia(true);   // OS prefers dark
  installFetch(world);
  await loadApp();
  const els = dom.els;

  submit(els, 'Lisbon');
  await settle();
  check('OS dark: map defaults to dark tiles',
    leafletInstances[0].tileUrl.includes('Dark_Gray'), leafletInstances[0].tileUrl);

  els['theme-toggle'].click();   // force light despite the OS being dark
  check('forcing light overrides an OS set to dark',
    leafletInstances[0].tileUrl.includes('Light_Gray'), leafletInstances[0].tileUrl);

  media.setDark(false);
  check('OS flipping to light while already forced light: stays light',
    leafletInstances[0].tileUrl.includes('Light_Gray'), leafletInstances[0].tileUrl);

  media.setDark(true);
  check('OS flipping back to dark does not override the manual light choice',
    leafletInstances[0].tileUrl.includes('Light_Gray'), leafletInstances[0].tileUrl);
}

/* ========================================================================== */

group('21. Random city button');
{
  const { els, loc } = await boot();
  els['random-btn'].click();
  await settle();
  check('renders a city (default fixture: Lisbon)',
    els['results'].textContent.includes('largest city of Portugal'), els['results'].textContent);
  check('URL follows the random pick', loc.search === '?city=Lisbon', loc.search);
  check('search box is cleared, not left showing a title', els['city-input'].value === '');
}

group('22. Random city retries past bad picks');
{
  const world = makeWorld();
  // empty binding, WDQS hiccup, a non-city (rejected by resolveCity), then a hit.
  world.randomQueue = [null, 'ERROR', 'Java', 'Lisbon'];
  const { els } = await boot({ world });
  els['random-btn'].click();
  await settle();
  check('eventually renders the first valid city',
    els['results'].textContent.includes('largest city of Portugal'), els['results'].textContent);
  check('does not surface the intermediate failures as an error',
    !els['results'].textContent.includes('Something went wrong'));
}

group('23. Random city gives up after exhausting attempts');
{
  const world = makeWorld();
  world.randomQueue = [null, null, null, null, null];   // RANDOM_ATTEMPTS = 5
  const { els } = await boot({ world });
  els['random-btn'].click();
  await settle();
  check('shows a dedicated error state',
    els['results'].textContent.includes('Couldn’t find a random city'), els['results'].textContent);
}

group('24. Random city aborts an in-flight manual search');
{
  const world = makeWorld(); world.delay = 20;
  const { els } = await boot({ world });
  submit(els, 'Porto');
  await tick(1);
  els['random-btn'].click();
  // The winning pick (Lisbon, via the random-queue fallback) resolves through
  // more sequential legs than most fixtures — title, classify, facts labels,
  // and now news — so needs more real-time headroom than a bare city lookup.
  await new Promise(r => setTimeout(r, 220));
  await settle();
  const out = els['results'].textContent;
  check('shows the random pick', out.includes('largest city of Portugal'), out);
  check('stale Porto response discarded', !out.includes('Porto is a city'), out);
}

/* ========================================================================== */

group('25. City news (proxy)');
{
  const world = makeWorld();
  installDom(); const calls = installFetch(world);
  const { fetchCityNews } = await import('../js/news.js');

  const lisbon = await fetchCityNews('Lisbon', 'Portugal');
  check('passes through the proxy’s articles unchanged',
    lisbon.length === 2 && lisbon[0].title === 'Lisbon hosts a design festival',
    JSON.stringify(lisbon));
  check('calls the proxy with the city as a query param',
    calls.some(u => u.includes('city=Lisbon')), JSON.stringify(calls));
  check('calls the proxy with the country as a query param',
    calls.some(u => u.includes('country=Portugal')), JSON.stringify(calls));

  const bordeaux = await fetchCityNews('Bordeaux', 'France');
  check('a fixture with zero articles yields an empty array, not an error',
    Array.isArray(bordeaux) && bordeaux.length === 0);

  const noFixture = await fetchCityNews('Nowhereville', null);
  check('a city with no fixture entry also yields an empty array', noFixture.length === 0);
}

/* ========================================================================== */

group('26. Full app boot — news renders');
{
  const { els } = await boot();
  submit(els, 'Lisbon');
  await settle();

  const newsBoxes = els['results'].byClass('news');
  check('news section renders for Lisbon', newsBoxes.length === 1);
  const links = newsBoxes[0].findAll('a');
  check('shows both fixture headlines', links.length === 2, links.length);
  check('each headline links out to its own source article',
    links.every(a => (a.getAttribute('href') || '').startsWith('http')),
    JSON.stringify(links.map(a => a.getAttribute('href'))));
  check('shows the source domain', newsBoxes[0].textContent.includes('example.com'),
    newsBoxes[0].textContent);

  submit(els, 'Bordeaux');
  await settle();
  check('no news section when there is no recent coverage (no empty box)',
    els['results'].byClass('news').length === 0);
}

/* ========================================================================== */

group('27. News proxy unreachable: degrade, do not block');
{
  const world = makeWorld();
  world.newsProxyDown = true;
  const { els } = await boot({ world });
  submit(els, 'Lisbon');
  await settle();
  const out = els['results'].textContent;
  check('city still shown when the news proxy is down', out.includes('largest city of Portugal'), out);
  check('facts still shown when the news proxy is down', out.includes('506,654'), out);
  check('no error state', !out.includes('Something went wrong'));
  check('no news section rendered', els['results'].byClass('news').length === 0);
}

/* ========================================================================== */

group('28. Films (films.js)');
{
  const { fetchCityFilms } = await import('../js/films.js');
  const world = makeWorld();
  installDom();
  installFetch(world);

  check('no QID means no query at all', (await fetchCityFilms(null)).length === 0);

  const films = await fetchCityFilms('Q597');
  check('returns the fixture films', films.length === 3, films.length);
  check('strips the "(film)" disambiguator',
    films[0].title === 'Night Train to Lisbon', films[0].title);
  check('strips the "(2009 film)" disambiguator',
    films[2].title === 'Alive', films[2].title);
  check('keeps the year', films[0].year === 2013, films[0].year);
  check('a missing year stays null', films[2].year === null, films[2].year);
  check('links to the English Wikipedia article',
    films[0].url === 'https://en.wikipedia.org/wiki/Night_Train_to_Lisbon_(film)', films[0].url);

  check('a city with no films yields an empty array',
    (await fetchCityFilms('Q36433')).length === 0);

  world.films = { Q597: 'ERROR' };
  check('an unreachable endpoint yields [], not a throw',
    (await fetchCityFilms('Q597')).length === 0);
}

/* ========================================================================== */

group('29. Full app boot — films render');
{
  const { els, world } = await boot();
  submit(els, 'Lisbon');
  await settle();

  const panels = els['results'].byClass('panel--films');
  check('films panel renders for Lisbon', panels.length === 1);
  const links = panels[0].findAll('A');
  check('one link per film', links.length === 3, links.length);
  check('shows the cleaned title',
    panels[0].textContent.includes('Night Train to Lisbon'), panels[0].textContent);
  check('shows the year', panels[0].textContent.includes('2013'));
  check('the skeleton is gone once the list lands',
    panels[0].byClass('panel-skeleton').length === 0);

  const before = world.filmCalls;
  submit(els, 'Porto');
  await settle();
  check('no films panel at all when the city has none (no empty box)',
    els['results'].byClass('panel--films').length === 0);
  check('a city with no films still queried once', world.filmCalls === before + 1);

  submit(els, 'Lisbon');          // cache hit
  await settle();
  check('cache hit re-renders the films without querying again',
    world.filmCalls === before + 1, world.filmCalls);
  check('films still on screen after the cache hit',
    els['results'].byClass('panel--films').length === 1);
}

/* ========================================================================== */

group('30. Films degrade without blocking the card');
{
await withFastClock(async () => {
    const world = makeWorld();
    world.films = { Q597: 'ERROR' };
    const { els } = await boot({ world });
    submit(els, 'Lisbon');
    await settle();

    const out = els['results'].textContent;
    check('city still shown when Wikidata is unreachable',
      out.includes('largest city of Portugal'), out);
    check('no error state', !out.includes('Something went wrong'));
    check('no films panel left behind', els['results'].byClass('panel--films').length === 0);
    check('the map still renders', els['results'].byClass('map-container').length === 1);
});
}

/* ========================================================================== */

group('31. Collage structure');
{
  const { els } = await boot();
  submit(els, 'Lisbon');
  await settle();

  const city = els['results'].byClass('city')[0];
  check('both rails render', els['results'].byClass('city-rail').length === 2);

  const card = els['results'].byClass('city-card')[0];
  check('key facts are their own card, not inside the city card',
    card.byClass('facts').length === 0 && els['results'].byClass('facts').length === 1);
  const left  = els['results'].byClass('city-rail--left')[0];
  const right = els['results'].byClass('city-rail--right')[0];
  check('the facts are the left rail\'s one card',
    left.byClass('city-facts').length === 1 && left.childNodes.length === 1);
  check('the map is the right rail\'s one card',
    right.byClass('panel--map').length === 1 && right.childNodes.length === 1);
  /* The four curiosities moved out of the rails and into one group at the
     foot of the result, closed until asked for — which is what takes the
     collage back to the handful of surfaces it was drawn for. */
  const more = els['results'].byClass('city-more')[0];
  check('the four extras sit in the group, not in a rail',
    ['panel--words', 'panel--trivia', 'panel--figures', 'panel--films']
      .every(c => more?.byClass(c).length === 1));
  check('no extra is left in either rail',
    ['panel--words', 'panel--trivia', 'panel--figures', 'panel--films']
      .every(c => left.byClass(c).length === 0 && right.byClass(c).length === 0));
  /* The news is the one section that isn't about the city as a standing
     fact, so it sits outside both rails as a direct child of .city — that's
     what lets the collage give it a full-width row underneath everything.
     In neither rail, and not nested in the card either. */
  check('the news sits in neither rail',
    left.byClass('panel--news').length === 0 && right.byClass('panel--news').length === 0);
  check('the news is a direct child of .city, like the card',
    city.childNodes.filter(n => (n.className || '').includes('panel--news')).length === 1);
  // The point of the split: news and films are often absent, facts and the
  // map almost never are, so each side keeps one dependable card.
  check('each rail holds one near-always-present card',
    left.byClass('city-facts').length === 1 && right.byClass('panel--map').length === 1);
  check('the source link stays in the city card (CC BY-SA attribution)',
    card.byClass('card-meta').length === 1);
  check('the city card is a direct child of .city, beside the rails',
    city.childNodes.filter(n => (n.className || '').includes('city-card')).length === 1);

  /* A city with no facts and no coordinates should not leave an empty rail
     behind for the grid to reserve a column for. */
  const world = makeWorld();
  world.articles['Nowhere'] = {
    type: 'standard', title: 'Nowhere', extract: 'A place with almost nothing recorded.',
    content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Nowhere' } }
  };
  // Q36433 (Porto's) classifies as a city but carries no facts at all in the
  // fixture world — so this article yields neither a facts box nor a map.
  world.qids['Nowhere'] = 'Q36433';
  const bare = await boot({ world });
  submit(bare.els, 'Nowhere');
  await settle();
  /* The rails hold nothing but the facts and the map now, so a city with
     neither leaves no rail behind for the grid to reserve a column for. The
     deferred panels are not in a rail to keep one alive. */
  check('neither rail is rendered when there are no facts and no map',
    bare.els['results'].byClass('city-rail').length === 0);
  check('neither deferred panel is left behind once both come back empty',
    bare.els['results'].byClass('panel--figures').length === 0 &&
    bare.els['results'].byClass('panel--films').length === 0);
  check('nor is a facts box or a map invented for it',
    bare.els['results'].byClass('city-facts').length === 0 &&
    bare.els['results'].byClass('map-container').length === 0);
}

/* ========================================================================== */

group('32. Map interaction follows the tilt');
{
  /* Wide enough to tilt: the pointer-driven handlers must be off, because
     Leaflet has no rotation support and its screen-point maths would skew. */
  const dom = installDom();
  const maps = installFakeLeaflet();
  const media = installFakeMatchMedia(false);
  installFetch(makeWorld());
  await loadApp();
  media.setMatches('(min-width: 1200px)', true);

  submit(dom.els, 'Lisbon');
  await settle();
  const map = maps[maps.length - 1];
  check('dragging is off while the card is tilted', map.dragging.enabled === false);
  check('double-click zoom is off too (it resolves a point to a latlng)',
    map.doubleClickZoom.enabled === false);
  check('a tilt listener was registered', media.listenerCount('(min-width: 1200px)') === 1);
  check('the theme listener is still separate', media.listenerCount() === 1);

  /* Narrowing below the breakpoint straightens the card, so it comes back. */
  media.setMatches('(min-width: 1200px)', false);
  check('dragging returns once the card is straight', map.dragging.enabled === true);

  /* And on a narrow screen it is never taken away in the first place. */
  const narrow = installDom();
  const narrowMaps = installFakeLeaflet();
  installFakeMatchMedia(false);
  installFetch(makeWorld());
  await loadApp();
  submit(narrow.els, 'Lisbon');
  await settle();
  check('dragging is left alone when stacked',
    narrowMaps[narrowMaps.length - 1].dragging.enabled === true);
}

/* ========================================================================== */

group('33. On touch the map gives the page its swipe back');
{
  /* A stacked map is a full-width band mid-page. With one-finger dragging on,
     a swipe that lands on the tiles pans the map instead of scrolling past
     it, and the reader is stuck. Two fingers still zoom and pan, via the
     touch-zoom handler, and the +/- buttons never depended on any of this. */
  const dom = installDom();
  const maps = installFakeLeaflet();
  const media = installFakeMatchMedia(false);
  installFetch(makeWorld());
  await loadApp();
  media.setMatches('(pointer: coarse)', true);

  submit(dom.els, 'Lisbon');
  await settle();
  const map = maps[maps.length - 1];
  check('one-finger dragging is off on a touch screen', map.dragging.enabled === false);
  check('pinch zoom still works', map.touchZoom.enabled === true);
  check('a pointer listener was registered', media.listenerCount('(pointer: coarse)') === 1);

  /* The tilt rule and the touch rule both speak for `dragging`, and the
     tilted one is stricter. Crossing the breakpoint has to leave the touch
     rule standing rather than handing dragging back on the way out. */
  media.setMatches('(min-width: 1200px)', true);
  check('tilting takes the rest away too', map.touchZoom.enabled === false);
  media.setMatches('(min-width: 1200px)', false);
  check('straightening restores pinch', map.touchZoom.enabled === true);
  check('but dragging stays off — it is still a touch screen',
    map.dragging.enabled === false);

  /* And a pointer that gains precision gets the full map back. */
  media.setMatches('(pointer: coarse)', false);
  check('dragging returns on a fine pointer', map.dragging.enabled === true);
}

/* ========================================================================== */

group('34. Figures (figures.js)');
{
  const { fetchCityFigures, OCCUPATIONS } = await import('../js/figures.js');
  const world = makeWorld();
  installDom();
  installFetch(world);

  check('no QID means no query at all', (await fetchCityFigures(null)).length === 0);

  const figures = await fetchCityFigures('Q597');
  check('returns the fixture figures', figures.length === 3, figures.length);
  check('keeps a plain name as it is',
    figures[0].name === 'Marquis of Pombal', figures[0].name);
  check('strips the "(architect)" disambiguator',
    figures[1].name === 'Maria Silva', figures[1].name);
  /* Pombal is tagged sociologist *and* urban planner, in that order. The
     label has to be the one ranking higher in OCCUPATIONS, not whichever
     came back first — otherwise the same person reads differently between
     loads, which is what SAMPLE(?job) used to do. */
  check('ranks the occupation by the table, not by response order',
    figures[0].occupation === 'urban planner', figures[0].occupation);
  check('an occupation outside the table stays null',
    figures[2].occupation === null, figures[2].occupation);
  check('keeps the birth year', figures[0].year === 1699, figures[0].year);
  check('a missing year stays null', figures[1].year === null, figures[1].year);
  check('links to the English Wikipedia article',
    figures[1].url === 'https://en.wikipedia.org/wiki/Maria_Silva_(architect)', figures[1].url);

  check('a city with nobody yields an empty array',
    (await fetchCityFigures('Q36433')).length === 0);

  /* The query is only ever as good as the occupation list, and the labels
     come from that same table — an entry without one would render a name
     with no line under it. */
  check('every occupation in the table has a label',
    Object.values(OCCUPATIONS).every(label => typeof label === 'string' && label.length));

  /* The ranking is the table's own order, so the families have to stay in
     it: the built environment first, the social sciences last. This is the
     property that makes Jane Jacobs an urban planner rather than a
     sociologist, and it breaks silently if the table is ever resorted. */
  const order = Object.keys(OCCUPATIONS);
  check('urban planner outranks sociologist',
    order.indexOf('Q131062') < order.indexOf('Q2306091'));
  check('architect outranks sociologist',
    order.indexOf('Q42973') < order.indexOf('Q2306091'));
  check('design outranks the social sciences',
    order.indexOf('Q5322166') < order.indexOf('Q4773904'));

  world.figures = { Q597: 'ERROR' };
  check('an unreachable endpoint yields [], not a throw',
    (await fetchCityFigures('Q597')).length === 0);
}

/* ========================================================================== */

group('35. Full app boot — figures render');
{
  const { els, world } = await boot();
  submit(els, 'Lisbon');
  await settle();

  const panels = els['results'].byClass('panel--figures');
  check('figures panel renders for Lisbon', panels.length === 1);
  const links = panels[0].findAll('A');
  check('one link per figure', links.length === 3, links.length);
  check('shows the cleaned name',
    panels[0].textContent.includes('Maria Silva'), panels[0].textContent);
  check('shows the occupation', panels[0].textContent.includes('urban planner'));
  check('shows the birth year', panels[0].textContent.includes('b. 1699'));
  check('the skeleton is gone once the list lands',
    panels[0].byClass('panel-skeleton').length === 0);

  const before = world.figureCalls;
  submit(els, 'Porto');
  await settle();
  check('no figures panel at all when the city has nobody (no empty box)',
    els['results'].byClass('panel--figures').length === 0);
  check('a city with nobody still queried once', world.figureCalls === before + 1);

  submit(els, 'Lisbon');          // cache hit
  await settle();
  check('cache hit re-renders the figures without querying again',
    world.figureCalls === before + 1, world.figureCalls);
  check('figures still on screen after the cache hit',
    els['results'].byClass('panel--figures').length === 1);

  /* Both deferred sections run off the same lifecycle now — the films must
     not have been cancelled by the figures starting, or vice versa. */
  check('films rendered alongside the figures',
    els['results'].byClass('panel--films').length === 1);
}

/* ========================================================================== */

group('36. Figures degrade without blocking the card');
{
await withFastClock(async () => {
    const world = makeWorld();
    world.figures = { Q597: 'ERROR' };
    const { els } = await boot({ world });
    submit(els, 'Lisbon');
    await settle();

    const out = els['results'].textContent;
    check('city still shown when Wikidata is unreachable',
      out.includes('largest city of Portugal'), out);
    check('no error state', !out.includes('Something went wrong'));
    check('no figures panel left behind',
      els['results'].byClass('panel--figures').length === 0);
    check('the films are unaffected by the figures failing',
      els['results'].byClass('panel--films').length === 1);
    check('the map still renders', els['results'].byClass('map-container').length === 1);
});
}

/* ========================================================================== */

group('37. A flaky WDQS is retried, not surrendered to');
{
await withFastClock(async () => {
    /* The failure this exists for: WDQS answering the same query in 0.5s once
       and timing out the next time. Without a retry the section silently
       renders as "this city has nobody", which is indistinguishable from the
       truthful empty case — the worst way to be wrong. */
    const world = makeWorld();
    world.figureFailures = 1;
    world.filmFailures = 1;
    const { els } = await boot({ world });
    submit(els, 'Lisbon');
    await settle();

    check('the figures still render after one failed attempt',
      els['results'].byClass('panel--figures').length === 1);
    check('and so do the films',
      els['results'].byClass('panel--films').length === 1);
    check('the figures query really was made twice',
      world.figureCalls === 2, world.figureCalls);
    check('the films query really was made twice',
      world.filmCalls === 2, world.filmCalls);
    check('the retried list has every name, not a partial one',
      els['results'].byClass('panel--figures')[0].findAll('A').length === 3);

    /* Two attempts, not endless ones: an endpoint that is genuinely down
       should cost one extra round trip and then be let go. */
    const down = makeWorld();
    down.figures = { Q597: 'ERROR' };
    const second = await boot({ world: down });
    submit(second.els, 'Lisbon');
    await settle();
    /* One ask of the proxy, which fails fast because the endpoint behind it
       is refusing, then the two direct attempts it falls back to. Bounded,
       which is the point — it doesn't keep going. */
    check('a truly unreachable endpoint stops after proxy-then-retry',
      down.figureCalls === 3, down.figureCalls);
    check('and leaves no panel behind',
      second.els['results'].byClass('panel--figures').length === 0);

    /* An empty answer is a real answer — retrying it would double every
       query for the many small towns that genuinely have nobody. */
    const empty = makeWorld();
    const third = await boot({ world: empty });
    submit(third.els, 'Porto');          // classifies as a city, has no figures
    await settle();
    check('an empty result is not retried', empty.figureCalls === 1, empty.figureCalls);
});
}

/* ========================================================================== */

group('38. Wikidata goes through the Worker, and survives it not being there');
{
  /* The whole point of the proxy: the slow query runs server-side and is
     cached per city, so the browser stops paying for WDQS's mood. */
  const world = makeWorld();
  const { els } = await boot({ world });
  submit(els, 'Lisbon');
  await settle();

  check('both sections render through the proxy',
    els['results'].byClass('panel--figures').length === 1 &&
    els['results'].byClass('panel--films').length === 1);
  check('the proxy was asked once per section', world.proxyCalls === 2, world.proxyCalls);
  check('and WDQS was never called directly',
    (world.directCalls || 0) === 0, world.directCalls);
  check('the proxied data is the real data, not a placeholder',
    els['results'].byClass('panel--figures')[0].textContent.includes('urban planner'));

  /* Not deployed yet — a 404 is a fast failure, so the site should behave
     exactly as it did before the Worker existed. */
  const undeployed = makeWorld();
  undeployed.wdqsProxy = 'MISSING';
  const second = await boot({ world: undeployed });
  submit(second.els, 'Lisbon');
  await settle();
  check('a 404 from the proxy falls back to WDQS directly',
    (undeployed.directCalls || 0) === 2, undeployed.directCalls);
  check('and the sections still render',
    second.els['results'].byClass('panel--figures').length === 1 &&
    second.els['results'].byClass('panel--films').length === 1);

  /* Same for a Worker that refuses the connection outright. */
  const down = makeWorld();
  down.wdqsProxy = 'DOWN';
  const third = await boot({ world: down });
  submit(third.els, 'Lisbon');
  await settle();
  check('a refused connection also falls back',
    (down.directCalls || 0) === 2, down.directCalls);
  check('and still renders', third.els['results'].byClass('panel--figures').length === 1);
}

/* ========================================================================== */

group('39. A slow proxy is not worth a slow retry direct');
{
await withFastClock(async () => {
    /* A proxy that times out was waiting on the very same WDQS. Going direct
       afterwards would just be a second long wait for the same answer, so the
       client gives up instead — this is what keeps the worst case at roughly
       one ceiling rather than four. */
    const slow = makeWorld();
    slow.wdqsProxy = 'SLOW';
    const { els } = await boot({ world: slow });
    submit(els, 'Lisbon');
    await settle();

    check('the card still renders while the proxy hangs',
      els['results'].byClass('city-card').length === 1);
    check('no error state', !els['results'].textContent.includes('Something went wrong'));
    check('the proxy was retried once, then let go',
      slow.proxyCalls === 4, slow.proxyCalls);      // 2 attempts x 2 sections
    check('WDQS was NOT called directly after a slow proxy',
      (slow.directCalls || 0) === 0, slow.directCalls);
    check('and neither deferred panel is left behind',
      els['results'].byClass('panel--figures').length === 0 &&
      els['results'].byClass('panel--films').length === 0);
});
}

/* ========================================================================== */

group('40. The word search pairs with a city (word.js scoring)');
{
  const { pickWords, searchTerm, WORD_COUNT } = await import('../js/word.js');

  const berlin = pickWords([
    ['berlin wall', 'berlin weather', 'berlin marathon 2026', 'berlin marathon 2027',
     'berlin to paris', 'berlin germany', 'berlin time'],
    ['berlin wall', 'berlin airport', 'berlin marathon lottery', 'berlin hotels']
  ], { city: 'Berlin', country: 'Germany' });
  const words = berlin.map(w => w.word);

  check('two engines agreeing beat one engine repeating itself',
    words[0] === 'wall', JSON.stringify(berlin));
  check('repetition still counts for something', words[1] === 'marathon', JSON.stringify(words));
  check('utility searches are set aside',
    !words.some(w => ['weather', 'airport', 'hotels', 'time'].includes(w)), JSON.stringify(words));
  check('route searches go entirely — the other city with them',
    !words.includes('paris'), JSON.stringify(words));
  check('the city and its country are not their own association',
    !words.includes('berlin') && !words.includes('germany'), JSON.stringify(words));
  check('years are not words', !words.some(w => /\d/.test(w)), JSON.stringify(words));
  check('scores come best first',
    berlin.every((w, i) => i === 0 || berlin[i - 1].score >= w.score), JSON.stringify(berlin));

  const reykjavik = pickWords([['reykjavik iceland', 'reykjavik northern lights']],
    { city: 'Reykjavík', country: 'Iceland' });
  check('the city’s own name is recognised without its accent',
    !reykjavik.some(w => w.word === 'reykjavik'), JSON.stringify(reykjavik));
  check('…while other words keep theirs',
    pickWords([['zürich müesli']], { city: 'Zürich' })[0]?.word === 'müesli');

  check('"New York City" is searched as "new york"', searchTerm('New York City') === 'new york');
  check('"Washington, D.C." is searched as "washington"',
    searchTerm('Washington, D.C.') === 'washington');
  check('the city words are dropped from the multi-word title too',
    !pickWords([['new york times', 'new york city']], { city: 'New York City' })
      .some(w => ['new', 'york', 'city'].includes(w.word)));

  const many = pickWords([['x alpha', 'x bravo', 'x charlie', 'x delta', 'x echo', 'x foxtrot']], { city: 'X' });
  check(`at most ${WORD_COUNT} words`, many.length === WORD_COUNT, many.length);
  check('nothing to go on yields an empty list, not an error',
    pickWords([[], null, ['bosco weather']], { city: 'Bosco' }).length === 0 &&
    pickWords(undefined).length === 0);
}

/* ========================================================================== */

group('41. The word, through the Worker (word.js client)');
{
  const world = makeWorld();
  installDom(); const calls = installFetch(world);
  const { fetchCityWords } = await import('../js/word.js');

  const lisbon = await fetchCityWords('Lisbon', 'Portugal');
  check('passes through the Worker’s words', lisbon[0]?.word === 'marathon', JSON.stringify(lisbon));
  check('asks the /word route with the city and the country',
    calls.some(u => u.includes('/word?') && u.includes('city=Lisbon') && u.includes('country=Portugal')),
    JSON.stringify(calls));
  check('a city nobody searches for yields []', (await fetchCityWords('Porto', 'Portugal')).length === 0);

  world.wordProxyDown = true;
  check('an unreachable Worker yields [], not an error',
    (await fetchCityWords('Lisbon', 'Portugal')).length === 0);
}

/* ========================================================================== */

group('42. Full app boot — the word renders');
{
  const { els, world } = await boot();
  submit(els, 'Lisbon');
  await settle();

  const panels = els['results'].byClass('panel--words');
  check('words panel renders for Lisbon', panels.length === 1);
  check('the best word is the headline',
    panels[0]?.byClass('words-lead')[0]?.textContent === 'marathon', panels[0]?.textContent);
  check('the runners-up follow it',
    panels[0]?.byClass('words-rest')[0]?.textContent.includes('tram'), panels[0]?.textContent);
  check('it sits in the group, not in a rail',
    els['results'].byClass('city-more')[0]?.byClass('panel--words').length === 1);

  submit(els, 'Porto');
  await settle();
  check('no words panel when there are no words (no empty box)',
    els['results'].byClass('panel--words').length === 0);

  const before = world.wordCalls;
  submit(els, 'Lisbon');
  await settle();
  check('cache hit re-renders the word without asking again', world.wordCalls === before,
    `${before} -> ${world.wordCalls}`);
  check('and the word is back on screen', els['results'].byClass('panel--words').length === 1);

  const down = makeWorld();
  down.wordProxyDown = true;
  const second = await boot({ world: down });
  submit(second.els, 'Lisbon');
  await settle();
  check('Worker down: the card still renders',
    second.els['results'].byClass('city-card').length === 1);
  check('…with no words panel and no error',
    second.els['results'].byClass('panel--words').length === 0 &&
    !second.els['results'].textContent.includes('Something went wrong'));
  check('…and the films and figures are unaffected',
    second.els['results'].byClass('panel--films').length === 1 &&
    second.els['results'].byClass('panel--figures').length === 1);
}

/* ========================================================================== */

group('43. Trivia (trivia.js selection)');
{
  const { pickTrivia, isTrivia, splitSentences } = await import('../js/trivia.js');
  const { makeWorld } = await import('./world.js');
  const picked = pickTrivia(makeWorld().extracts.Lisbon);
  const texts = picked.map(t => t.text);

  check('finds the two lines that qualify', picked.length === 2, JSON.stringify(texts));
  check('a superlative under History qualifies',
    texts.some(t => t.includes('oldest bookshop')), JSON.stringify(texts));
  check('subsections count, filed under their top-level section',
    picked.find(t => t.text.includes('suspension bridge'))?.section === 'History',
    JSON.stringify(picked));
  check('the lead is skipped — the card already shows it',
    !texts.some(t => t.includes('western Europe')));
  check('References is skipped', !texts.some(t => t.includes('ever written')));
  check('a sentence leaning on the one before is skipped',
    !texts.some(t => t.startsWith('This')));
  check('a sentence with no hook is skipped', !texts.some(t => t.includes('many rulers')));

  check('"only" as a plain word is not a hook',
    !isTrivia('By 2004 there were only 72 inhabitants left in the village, from a peak of 382.'));
  check('"the only" is',
    isTrivia('Bosco Gurin is the only municipality in Ticino where German is an official language.'));
  check('"the first" as chronology is not',
    !isTrivia('In the first years of the 19th century, the region was invaded by Napoleonic troops.'));
  check('"the first … to" is',
    isTrivia('Tokyo hosted the 1964 Summer Olympics, becoming the first Asian city to host the Games.'));
  check('a census sentence full of figures is not',
    !isTrivia('The Mexican population was 35,273, over 75% of Latinos, the largest group, then 5,887 and 1,200.'));
  check('"one of them" points at something the reader can’t see',
    !isTrivia('Reykjavík was one of them and the only one to hold on to its trading charter permanently.'));
  check('"Nearby is…" is placed relative to something the reader can’t see',
    !isTrivia('Nearby is the Teatro di San Carlo, which is the oldest opera house in Italy.'));
  check('sentences are not split after "St." or "c."',
    splitSentences('It was built by St. Anthony c. 1200 on the hill. Then it fell.').length === 2);
  check('nothing at all yields []', pickTrivia('').length === 0 && pickTrivia(undefined).length === 0);
}

/* ========================================================================== */

group('44. Trivia (trivia.js fetch)');
{
  const world = makeWorld();
  installDom(); installFetch(world);
  const { fetchCityTrivia } = await import('../js/trivia.js');

  const lisbon = await fetchCityTrivia('Lisbon');
  check('returns the qualifying lines', lisbon.length === 2, JSON.stringify(lisbon));
  check('each links to its own section of the article',
    lisbon[0].url === 'https://en.wikipedia.org/wiki/Lisbon#History', lisbon[0].url);
  check('an article with nothing that qualifies yields []',
    (await fetchCityTrivia('Porto')).length === 0);
  check('a missing article yields []', (await fetchCityTrivia('Nowhereville')).length === 0);
  world.triviaDown = true;
  check('Wikipedia unreachable yields [], not an error', (await fetchCityTrivia('Lisbon')).length === 0);
}

/* ========================================================================== */

group('45. Full app boot — trivia renders');
{
  const { els, world } = await boot();
  submit(els, 'Lisbon');
  await settle();

  const panel = els['results'].byClass('panel--trivia')[0];
  check('trivia panel renders for Lisbon', Boolean(panel));
  check('it sits in the group, not in a rail',
    els['results'].byClass('city-more')[0]?.byClass('panel--trivia').length === 1);
  const text = () => panel.byClass('trivia-text')[0].textContent;
  const first = text();
  check('shows one of the article’s lines',
    first.includes('oldest bookshop') || first.includes('suspension bridge'), first);
  check('credits the section it came from',
    panel.byClass('trivia-source')[0].getAttribute('href') === 'https://en.wikipedia.org/wiki/Lisbon#History');

  const next = panel.byClass('trivia-next')[0];
  next.click();
  check('"Another one" draws a different line', text() !== first, text());
  next.click();
  check('…and comes back round once the deck is through', text() === first, text());

  submit(els, 'Porto');
  await settle();
  check('no trivia panel when nothing qualifies (no empty box)',
    els['results'].byClass('panel--trivia').length === 0);

  const before = world.extractCalls;
  submit(els, 'Lisbon');
  await settle();
  check('cache hit re-renders without fetching the article again',
    world.extractCalls === before, `${before} -> ${world.extractCalls}`);

  const down = makeWorld();
  down.triviaDown = true;
  const second = await boot({ world: down });
  submit(second.els, 'Lisbon');
  await settle();
  check('Wikipedia extracts down: card renders, no trivia panel, no error',
    second.els['results'].byClass('city-card').length === 1 &&
    second.els['results'].byClass('panel--trivia').length === 0 &&
    !second.els['results'].textContent.includes('Something went wrong'));
}

/* ========================================================================== */

group('48. The extras open and close');
{
  const { els } = await boot();
  submit(els, 'Lisbon');
  await settle();

  const results = els['results'];
  const group  = results.byClass('city-more')[0];
  const toggle = results.byClass('more-toggle')[0];

  check('a control is rendered', Boolean(toggle));
  check('it closes the group by default',
    group.className === 'city-more', group.className);
  check('and says so', toggle.getAttribute('aria-expanded') === 'false');
  check('it names the city, so it reads as an offer about this place',
    toggle.textContent === 'More about Lisbon', toggle.textContent);
  check('it points at the group it opens',
    toggle.getAttribute('aria-controls') === 'city-more' &&
    group.getAttribute('id') === 'city-more');

  /* Closed is display:none in the stylesheet, so the panels are still in the
     DOM — the test for "the reader isn't shown them" is the class and the
     aria state, not their absence. */
  check('the panels are built either way, ready to show',
    group.byClass('panel--films').length === 1);

  toggle.click();
  check('clicking opens it',
    group.className === 'city-more city-more--open', group.className);
  check('the control follows', toggle.getAttribute('aria-expanded') === 'true' &&
    toggle.textContent === 'Show less', toggle.textContent);

  toggle.click();
  check('clicking again closes it', group.className === 'city-more');
  check('and the control goes back',
    toggle.getAttribute('aria-expanded') === 'false' &&
    toggle.textContent === 'More about Lisbon');
}

/* ========================================================================== */

group('48b. The nudge introduces the control once, then never again');
{
  const { els, localStorage } = await boot();
  submit(els, 'Lisbon');
  await settle();

  const toggle = () => els['results'].byClass('more-toggle')[0];
  check('a reader who has never answered it gets the nudge',
    toggle().className === 'more-toggle more-toggle--invite', toggle().className);

  toggle().click();
  check('answering it stops the nudge there and then, not on the next render',
    toggle().className === 'more-toggle', toggle().className);

  /* Closing it counts as having met the control just as much as opening it:
     the nudge is an introduction, and re-introducing yourself to someone who
     said no is nagging. */
  toggle().click();
  check('and closing it again does not bring the nudge back',
    toggle().className === 'more-toggle', toggle().className);

  submit(els, 'Porto');
  await settle();
  submit(els, 'Lisbon');
  await settle();
  check('a later result does not nudge either',
    toggle().className === 'more-toggle', toggle().className);
  check('because the answer is on the record',
    localStorage.getItem('urbanita-more') === 'closed');
}

/* ========================================================================== */

group('49. The choice is remembered, like the theme');
{
  const { els, localStorage } = await boot();
  submit(els, 'Lisbon');
  await settle();

  els['results'].byClass('more-toggle')[0].click();
  check('opening it is written down', localStorage.getItem('urbanita-more') === 'open');

  /* A later result should not make someone who wants all of it ask again.
     Porto in between, so this is a fresh render and not the same DOM left
     standing — Lisbon is the only fixture city with extras to show. */
  submit(els, 'Porto');
  await settle();
  submit(els, 'Lisbon');
  await settle();

  const group = els['results'].byClass('city-more')[0];
  check('a later result opens already expanded',
    group.className === 'city-more city-more--open', group.className);
  check('and its control says so',
    els['results'].byClass('more-toggle')[0].getAttribute('aria-expanded') === 'true');

  els['results'].byClass('more-toggle')[0].click();
  check('closing it is written down too', localStorage.getItem('urbanita-more') === 'closed');
}

/* ========================================================================== */

group('50. A control that would open onto nothing removes itself');
{
  /* Porto's fixture has no films, figures, words or trivia — so every one of
     the four resolves empty and takes its own slot away. What is left is a
     control with nothing behind it, which is worse than no control. */
  const { els } = await boot();
  submit(els, 'Porto');
  await settle();

  check('the four extras all came back empty',
    ['panel--words', 'panel--trivia', 'panel--figures', 'panel--films']
      .every(c => els['results'].byClass(c).length === 0));
  check('so the group is gone', els['results'].byClass('city-more').length === 0);
  check('and so is the control', els['results'].byClass('more-toggle').length === 0);
  check('the rest of the result is untouched',
    els['results'].byClass('city-card').length === 1);
}

/* ========================================================================== */

console.log('\n' + '-'.repeat(48));
console.log(`  ${pass} passed, ${fail} failed`);
console.log('-'.repeat(48));
process.exit(fail ? 1 : 0);
