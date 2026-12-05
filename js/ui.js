/* ==========================================================================
   Urbanita — rendering
   Every string from Wikipedia goes in via textContent. No innerHTML, ever.
   ========================================================================== */

export function el(tag, attrs, children) {
  const node = document.createElement(tag);

  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else node.setAttribute(key, value);
    }
  }
  (children || []).forEach(child => { if (child) node.appendChild(child); });
  return node;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

export function formatCoords({ lat, lon }) {
  return `${Math.abs(lat).toFixed(3)}\u00B0 ${lat >= 0 ? 'N' : 'S'}, ` +
         `${Math.abs(lon).toFixed(3)}\u00B0 ${lon >= 0 ? 'E' : 'W'}`;
}

/* --------------------------------------------------------------------------
   Hero photograph

   The summary endpoint hands us a ~330px thumbnail, which is far too small
   to run across the top of the card. Wikimedia's thumbnailer will render
   other sizes from the same source, but only at widths on its allow-list
   (960/1280/1920 are on it; 640/800/1024 are not — those 400), and never
   larger than the original. So: rewrite the width in the thumb URL, offer
   the valid sizes as a srcset, and fall back to what the API gave us if
   the URL isn't the shape we expect.
   -------------------------------------------------------------------------- */

const HERO_WIDTHS = [960, 1280, 1920];
const THUMB_WIDTH = /\/(\d+)px-/;

function heroImage(data) {
  const thumb = data.thumbnail?.source || null;
  const original = data.originalimage || null;
  if (!thumb) return original?.source ? { src: original.source } : null;

  const [path, query] = thumb.split('?');
  const widths = THUMB_WIDTH.test(path)
    ? HERO_WIDTHS.filter(w => !original?.width || w <= original.width)
    : [];

  // Original smaller than our smallest hero size, or an unfamiliar URL:
  // use the biggest thing we were actually handed.
  if (!widths.length) return { src: original?.source || thumb };

  const at = w => path.replace(THUMB_WIDTH, `/${w}px-`) + (query ? '?' + query : '');
  return {
    src: at(widths[0]),
    srcset: widths.map(w => `${at(w)} ${w}w`).join(', '),
    fallback: thumb
  };
}

const numberFormat = new Intl.NumberFormat('en-US');
const newsDateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * Population / country / area / elevation / timezone, as a definition-list
 * grid. Any field that's missing is left out of the list entirely; if
 * nothing is present at all, no box is rendered (returns null).
 */
function renderFacts(facts) {
  if (!facts) return null;

  const population = facts.population != null
    ? numberFormat.format(facts.population) + (facts.populationYear ? ` (${facts.populationYear})` : '')
    : null;

  const rows = [
    ['Population', population],
    ['Country', facts.country || null],
    ['Area', facts.area ? `${numberFormat.format(facts.area.value)} ${facts.area.unit}` : null],
    ['Elevation', facts.elevation ? `${numberFormat.format(facts.elevation.value)} ${facts.elevation.unit}` : null],
    ['Timezone', facts.timezone || null]
  ].filter(([, value]) => value);

  if (!rows.length) return null;

  const dl = el('dl', { class: 'facts' });
  rows.forEach(([label, value]) => {
    dl.appendChild(el('div', { class: 'fact' }, [
      el('dt', { text: label }),
      el('dd', { text: value })
    ]));
  });
  return dl;
}

/**
 * The shared shell for a titled result section — a surface with its own
 * header (serif title, a small right-aligned eyebrow, and an optional note
 * of small print) so news and map read as separate things rather than as
 * tail-ends of the city card. The note lives in the header, above its rule,
 * so it reads as part of the heading rather than as the first item of the
 * content. `flush` drops the padded body, for content that should meet the
 * edges.
 */
function panelHead({ title, eyebrow = null, note = null, hint = null }) {
  const head = el('div', { class: 'panel-head' }, [
    el('h3', { class: 'panel-title', text: title })
  ]);
  if (eyebrow) head.appendChild(el('span', { class: 'panel-eyebrow', text: eyebrow }));
  if (note) head.appendChild(el('p', { class: 'panel-note', text: note }));
  // A note that only applies to one kind of screen. It's always in the
  // markup and hidden by `.panel-hint` (see the stylesheet) everywhere it
  // isn't true — the condition is the pointer, which CSS can see and this
  // code shouldn't have to guess at render time.
  if (hint) head.appendChild(el('p', { class: 'panel-note panel-hint', text: hint }));
  return head;
}

function panel(modifier, { title, eyebrow = null, note = null, hint = null, flush = false }, children) {
  return el('section', { class: 'panel panel--' + modifier }, [
    panelHead({ title, eyebrow, note, hint }),
    flush ? children[0] : el('div', { class: 'panel-body' }, children)
  ]);
}

/**
 * A panel whose contents arrive after the card is already on screen — the
 * Wikidata queries behind films and figures can take a few seconds on a big
 * city, and nothing else should wait on them. Reserves the space with a
 * shimmer; fillSlot() below either fills it in or takes it away.
 */
function deferredSlot(modifier) {
  return el('section', { class: 'panel panel--' + modifier }, [
    el('div', { class: 'panel-skeleton', 'aria-hidden': 'true' },
       [el('span'), el('span'), el('span')])
  ]);
}

/**
 * Resolve a deferred slot. An empty list removes it outright — the same
 * "no empty box" rule the news section follows. Built straight into the
 * slot, which is already in place in the grid: panel() would give us a
 * second <section> to unwrap.
 */
function fillSlot(slot, items, head, body) {
  if (!slot) return;
  clear(slot);

  if (!items || !items.length) {
    if (slot.parentNode) slot.parentNode.removeChild(slot);
    refreshMore();
    return;
  }

  slot.appendChild(panelHead(head));
  slot.appendChild(el('div', { class: 'panel-body' }, [body]));
}

/* --------------------------------------------------------------------------
   The extras

   Four of the surfaces a result can show are curiosities rather than facts
   about the place: the word that searches pair with it, a line out of its
   article, who was born there, what was filmed there. All four are small,
   all four arrive late, and all four at once turned a collage drawn for a
   card and two short rails into a three-column page — eight surfaces where
   there was room for five.

   So they sit together behind one control, closed until the reader asks.
   The answer is remembered the way the theme is: someone who wants all of
   it shouldn't have to ask again on the next city.
   -------------------------------------------------------------------------- */

const MORE_KEY = 'urbanita-more';
const MORE_OPEN = 'city-more city-more--open';
const MORE_SHUT = 'city-more';

const MORE_BTN = 'more-toggle';
const MORE_BTN_INVITE = 'more-toggle more-toggle--invite';

function moreWanted() {
  try { return localStorage.getItem(MORE_KEY) === 'open'; } catch { return false; }
}

/**
 * Whether the reader has ever answered this control, either way.
 *
 * The nudge is an introduction, not a nag: it runs for someone who has not
 * yet met the control, and never again once they have — opening it and
 * deliberately closing it both count as having met it. A control that keeps
 * waving after you have told it no is worse than one that never waved.
 */
function moreIntroduced() {
  try { return localStorage.getItem(MORE_KEY) !== null; } catch { return true; }
}

function rememberMore(open) {
  try { localStorage.setItem(MORE_KEY, open ? 'open' : 'closed'); } catch { /* storage unavailable */ }
}

/* The group and its control for whatever result is on screen. Module-level
   because the thing that may need to remove them — a deferred panel coming
   back empty — is reached through fillSlot, which knows only its own slot. */
let more = null;

function setMoreOpen(open) {
  if (!more) return;
  // A class rather than the `hidden` attribute: closed is `display: none`,
  // which keeps the panels out of the tab order and out of the accessibility
  // tree, which is what a closed disclosure should be.
  more.group.className = open ? MORE_OPEN : MORE_SHUT;
  more.toggle.setAttribute('aria-expanded', String(open));
  // The chevron and its nudge are drawn by the stylesheet off this attribute
  // and the class below, so the label can stay plain text.
  more.toggle.textContent = open ? 'Show less' : more.label;
}

/** The nudge stops the moment it is answered, not on the next render. */
function stopInviting() {
  if (more) more.toggle.className = MORE_BTN;
}

/**
 * Called whenever a deferred panel resolves to nothing. A city with no films,
 * no notable births, no stray fact and no search word leaves the group empty,
 * and a control that opens onto nothing is worse than no control: both go.
 */
function refreshMore() {
  if (!more || more.group.childNodes.length) return;
  [more.group, more.toggle].forEach(node => {
    if (node.parentNode) node.parentNode.removeChild(node);
  });
  more = null;
}

/**
 * A handful of recent headlines mentioning the city, newest first. Empty
 * or missing news is expected (most small towns won't have any recent
 * English coverage) — no section is rendered rather than an empty one.
 */
function renderNews(news) {
  if (!news || !news.length) return null;

  const list = el('ul', { class: 'news-list' });
  news.forEach(item => {
    const link = el('a', {
      href: item.url, target: '_blank', rel: 'noopener', text: item.title
    });
    const metaParts = [item.domain];
    if (item.publishedAt) {
      const date = new Date(item.publishedAt);
      if (!Number.isNaN(date.getTime())) metaParts.push(newsDateFormat.format(date));
    }
    list.appendChild(el('li', null, [
      link,
      el('span', { class: 'news-meta', text: metaParts.join(' · ') })
    ]));
  });

  // Sets expectations before the headlines: this is a narrow, curated feed,
  // not general news about the city. It goes in the panel header, keeping
  // the headline links the only <a>s inside `.news` — that count is what
  // the news tests assert on.
  return panel('news', {
    title: 'In the news',
    eyebrow: news.length === 1 ? '1 recent story' : `${news.length} recent stories`,
    note: 'Mostly recent pieces from a small set of selected sources \u2014 ' +
          'chiefly urbanism, architecture and travel, sometimes culture or sport'
  }, [el('div', { class: 'news' }, [list])]);
}

/* -------------------------------------------------------------------------- */

export function showSkeleton(container) {
  clear(container);
  container.setAttribute('aria-busy', 'true');
  container.appendChild(
    el('div', { class: 'skeleton', 'aria-hidden': 'true' },
       [el('span'), el('span'), el('span'), el('span')])
  );
}

export function showState(container, { heading, message, isError }) {
  clear(container);
  container.setAttribute('aria-busy', 'false');
  container.appendChild(
    el('div', { class: isError ? 'state error' : 'state' }, [
      el('h2', { text: heading }),
      el('p', { text: message })
    ])
  );
}

/* -------------------------------------------------------------------------- */

/**
 * A city renders as separate surfaces rather than one long card: the city
 * itself (hero photograph and summary), its key facts, what's in the news,
 * who was born there, where it is, and what's been filmed there. Each is
 * omitted when there's nothing to put in it.
 *
 * Stacked in one column on narrow screens; on wide ones the two rails and
 * the card become a tilted, lightly overlapping collage (see `.city` in
 * css/style.css). The rails exist only to make that collage reflow when a
 * card is missing — they're `display: contents` while stacked.
 */
export function renderCity(container, data, { facts = null, news = [] } = {}) {
  clear(container);
  container.setAttribute('aria-busy', 'false');
  more = null;          // whatever was on screen has just been cleared away

  const sections = el('div', { class: 'city' });

  /* --- 1. The city itself ------------------------------------------ */

  const card = el('article', { class: 'card city-card' });

  /* Masthead: the article photograph running the full width of the card,
     with the name and description set into a scrim over it. Cities without
     a photograph get the same masthead over a plain gradient, so the card
     keeps its shape either way. */
  const photo = heroImage(data);
  const hero = el('div', { class: photo ? 'city-hero' : 'city-hero city-hero--plain' });

  if (photo) {
    const img = el('img', {
      class: 'city-hero-img',
      src: photo.src,
      srcset: photo.srcset ?? null,
      sizes: '(max-width: 800px) 100vw, 760px',
      // Decorative: the heading sitting on top of it says the same thing,
      // and empty alt keeps stray text off the scrim if the photo 404s.
      alt: '',
      decoding: 'async'
    });
    // If a rewritten width is refused after all, drop back to the exact
    // URL the API gave us rather than showing a broken hero.
    if (photo.fallback) {
      img.addEventListener('error', function once() {
        img.removeEventListener('error', once);
        img.removeAttribute('srcset');
        img.setAttribute('src', photo.fallback);
      });
    }
    hero.appendChild(img);
  }

  const heroText = el('div', { class: 'city-hero-text' }, [el('h2', { text: data.title })]);
  if (data.description) {
    heroText.appendChild(el('p', { class: 'description', text: data.description }));
  }
  hero.appendChild(heroText);
  card.appendChild(hero);

  card.appendChild(el('p', {
    class: 'extract',
    text: data.extract || 'Wikipedia has no summary for this entry yet.'
  }));

  // Coordinates head up the map section now, so the card's footer is just
  // the credit. It stays in the card rather than being clipped away: every
  // result linking back to its article is the CC BY-SA obligation.
  const url = data.content_urls?.desktop?.page;
  if (url) {
    card.appendChild(el('div', { class: 'card-meta' }, [
      el('span', null, [
        document.createTextNode('Source: '),
        el('a', { href: url, target: '_blank', rel: 'noopener', text: 'Wikipedia' })
      ])
    ]));
  }

  sections.appendChild(card);

  /* --- The rails ---------------------------------------------------- */

  // Two wrappers, so that a card with nothing to show simply isn't there and
  // the rest of its rail closes up. The alternative — one flat grid — needs
  // a rule for every combination of what's missing. Below the collage
  // breakpoint the rails are `display: contents`, so this nesting costs the
  // stacked layout nothing.
  const leftRail  = el('div', { class: 'city-rail city-rail--left' });
  const rightRail = el('div', { class: 'city-rail city-rail--right' });

  /* --- 2. Key facts, on their own --------------------------------- */

  const factsBox = renderFacts(facts);
  if (factsBox) leftRail.appendChild(el('div', { class: 'city-facts' }, [factsBox]));

  /* The four deferred panels are built here but belong to the group at the
     foot of the result, not to a rail — see "The extras" above. */
  const wordsSlot   = deferredSlot('words');
  const figuresSlot = deferredSlot('figures');

  /* --- 3. Where it is ---------------------------------------------- */

  let mapContainer = null;
  if (data.coordinates) {
    mapContainer = el('div', {
      class: 'map-container',
      'aria-label': 'Map showing ' + data.title
    });
    rightRail.appendChild(panel('map', {
      title: 'On the map',
      eyebrow: formatCoords(data.coordinates),
      // Only true on a touch screen, and only while the card is stacked —
      // js/map.js gives up one-finger dragging there so a swipe scrolls the
      // page instead of being eaten by the tiles.
      hint: 'Two fingers to move the map',
      flush: true
    }, [mapContainer]));
  }

  const triviaSlot = deferredSlot('trivia');
  const filmsSlot  = deferredSlot('films');

  // One card each side now: the facts on the left, the map on the right. That
  // is the shape the collage was drawn for, and what the rails still do — let
  // a side close up entirely when its card has nothing to show.
  if (leftRail.childNodes.length) sections.appendChild(leftRail);
  if (rightRail.childNodes.length) sections.appendChild(rightRail);

  /* --- 6. What's in the news --------------------------------------- */

  // Not in a rail: the news is the one section that isn't about the city as
  // a standing fact, so on the collage it runs the full width underneath
  // everything else rather than sitting alongside the facts. A direct child
  // of .city, which is what lets the grid give it a row of its own; stacked,
  // `order` puts it back among the rest.
  const newsPanel = renderNews(news);
  if (newsPanel) sections.appendChild(newsPanel);

  /* --- 7. The extras, behind one control --------------------------- */

  // Order within the group is the order they used to hold in the stacked
  // column, so nothing about the reading sequence changes — only how much
  // of it arrives unasked.
  const group = el('div', { class: MORE_SHUT, id: 'city-more' },
    [wordsSlot, triviaSlot, figuresSlot, filmsSlot]);

  const toggle = el('button', {
    type: 'button',
    class: moreIntroduced() ? MORE_BTN : MORE_BTN_INVITE,
    'aria-expanded': 'false',
    'aria-controls': 'city-more'
  });

  sections.appendChild(toggle);
  sections.appendChild(group);

  more = { group, toggle, label: 'More about ' + data.title };
  setMoreOpen(moreWanted());

  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    setMoreOpen(open);
    rememberMore(open);
    stopInviting();
  });

  container.appendChild(sections);
  return { mapContainer, filmsSlot, figuresSlot, wordsSlot, triviaSlot };
}

/**
 * Fill (or remove) the films slot left by renderCity. Called once the
 * Wikidata query lands, which is after the rest of the card is already on
 * screen.
 */
export function renderFilms(slot, films) {
  if (!films || !films.length) return fillSlot(slot, films);

  const list = el('ul', { class: 'news-list film-list' });
  films.forEach(film => {
    const link = el('a', {
      href: film.url, target: '_blank', rel: 'noopener', text: film.title
    });
    const item = el('li', null, [link]);
    if (film.year) item.appendChild(el('span', { class: 'news-meta', text: String(film.year) }));
    list.appendChild(item);
  });

  fillSlot(slot, films, {
    title: 'On film',
    eyebrow: films.length === 1 ? '1 title' : `${films.length} titles`,
    note: 'A few films set or shot here, best-known first'
  }, el('div', { class: 'films' }, [list]));
}

/**
 * Fill (or remove) the figures slot left by renderCity — people born in the
 * city who worked in one of Urbanita's fields. Same deferred lifecycle as
 * the films above.
 *
 * The meta line is the occupation and the birth year, either of which can be
 * missing: Wikidata may have no date, and an occupation only ever goes in
 * when it's one this site named itself (see OCCUPATIONS in js/figures.js).
 */
export function renderFigures(slot, figures) {
  if (!figures || !figures.length) return fillSlot(slot, figures);

  const list = el('ul', { class: 'news-list figure-list' });
  figures.forEach(figure => {
    const link = el('a', {
      href: figure.url, target: '_blank', rel: 'noopener', text: figure.name
    });
    const item = el('li', null, [link]);

    const meta = [figure.occupation, figure.year ? 'b. ' + figure.year : null].filter(Boolean);
    if (meta.length) {
      item.appendChild(el('span', { class: 'news-meta', text: meta.join(' \u00B7 ') }));
    }
    list.appendChild(item);
  });

  fillSlot(slot, figures, {
    title: 'Born here',
    eyebrow: figures.length === 1 ? '1 name' : `${figures.length} names`,
    note: 'People from the city who worked in architecture, design, ecology ' +
          'or the social sciences \u2014 best-known first'
  }, el('div', { class: 'figures' }, [list]));
}

/**
 * Fill (or remove) the words slot left by renderCity — what people type
 * after the city's name in a search box (see js/word.js). The best word is
 * the whole point and gets set large; the runners-up go underneath, small,
 * so the one word reads as the answer and the rest as its context.
 */
export function renderWords(slot, words) {
  if (!words || !words.length) return fillSlot(slot, words);

  const [lead, ...rest] = words;
  const body = el('div', { class: 'words' }, [
    el('p', { class: 'words-lead', text: lead.word })
  ]);
  if (rest.length) {
    body.appendChild(el('p', {
      class: 'words-rest',
      text: 'Then ' + rest.map(w => w.word).join(' \u00B7 ')
    }));
  }

  fillSlot(slot, words, {
    title: 'In a word',
    eyebrow: 'According to search',
    note: 'What people most often type after the city\u2019s name into Google ' +
          'and DuckDuckGo, once the weather and the flights are set aside'
  }, body);
}

/** Fisher–Yates, on a copy. */
function shuffled(list, random = Math.random) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Fill (or remove) the trivia slot left by renderCity: one sentence from
 * the city's Wikipedia article, picked at random from everything
 * js/trivia.js found, and a button to draw another. The order is shuffled
 * once per render and then walked, so "another one" never repeats until
 * the whole deck has been seen. Each line credits the article section it
 * came from — it's Wikipedia's text, and that's where the rest of the
 * story is.
 */
export function renderTrivia(slot, items, { random = Math.random } = {}) {
  if (!items || !items.length) return fillSlot(slot, items);

  const deck = shuffled(items, random);
  let index = 0;

  // Announced politely when it changes, so a screen reader hears the new
  // line after pressing the button rather than nothing at all.
  const text = el('p', { class: 'trivia-text', 'aria-live': 'polite' });
  const source = el('a', { class: 'trivia-source', target: '_blank', rel: 'noopener' });
  const foot = el('div', { class: 'trivia-foot' }, [source]);

  function show() {
    const item = deck[index];
    text.textContent = item.text;
    source.textContent = 'From \u201C' + item.section + '\u201D on Wikipedia';
    source.setAttribute('href', item.url);
  }

  if (deck.length > 1) {
    const next = el('button', { type: 'button', class: 'trivia-next', text: 'Another one' });
    next.addEventListener('click', () => {
      index = (index + 1) % deck.length;
      show();
    });
    foot.appendChild(next);
  }
  show();

  fillSlot(slot, items, {
    title: 'Did you know?',
    eyebrow: items.length === 1 ? '1 fact' : `${items.length} facts`,
    note: 'Firsts, onlies and superlatives, picked at random from the ' +
          'city\u2019s Wikipedia article'
  }, el('div', { class: 'trivia' }, [text, foot]));
}

/* --------------------------------------------------------------------------
   "Did you mean…?" — also used for the not-a-city case.
   -------------------------------------------------------------------------- */

export function renderOptions(container, { heading, message, hits, onPick }) {
  clear(container);
  container.setAttribute('aria-busy', 'false');

  const card = el('div', { class: 'card options-card' }, [
    el('h2', { class: 'options-heading', text: heading })
  ]);

  if (message) card.appendChild(el('p', { class: 'options-message', text: message }));

  if (hits.length) {
    const list = el('ul', { class: 'options' });
    hits.forEach(hit => {
      const link = el('button', { type: 'button', class: 'option-link', text: hit.title });
      link.addEventListener('click', () => onPick(hit.title));
      const item = el('li', null, [link]);
      if (hit.snippet) item.appendChild(el('span', { class: 'option-snippet', text: hit.snippet }));
      list.appendChild(item);
    });
    card.appendChild(list);
  }

  container.appendChild(card);
}
