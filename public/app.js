const fallbackSnapshot = {
  metrics: [
    { label: 'Market attention', value: 78.4, change: 12.8, unit: 'index', series: [42,48,45,54,51,59,55,62,58,69,64,74,69,78,72,81,76,84,79,91,82,88,79,86] },
    { label: 'News momentum', value: 64.2, change: 8.3, unit: 'index', series: [34,39,38,42,45,43,48,47,53,49,56,53,60,57,63,58,68,61,65,62,69,66,72,68] },
    { label: 'Odds volatility', value: 32.8, change: -4.6, unit: 'index', series: [61,57,59,53,55,49,53,47,50,45,49,43,46,41,44,38,43,37,40,35,38,33,36,32] },
    { label: 'Live events', value: 24, change: 6, unit: 'events', series: [12,14,11,16,13,18,16,20,17,19,15,21,18,23,17,20,16,22,18,24,19,21,17,24] }
  ],
  events: [
    { sport:'Football',competition:'UEFA Champions League',event:'Real Madrid vs. Manchester City',region:'Europe',time:'20:00',attention:94,change:'+18.4%',status:'UPCOMING',flag:'⚽' },
    { sport:'Basketball',competition:'NBA · Regular season',event:'Lakers vs. Warriors',region:'North America',time:'22:30',attention:87,change:'+12.1%',status:'LIVE SOON',flag:'🏀' },
    { sport:'Tennis',competition:'ATP · Indian Wells',event:'Sinner vs. Medvedev',region:'Global',time:'18:15',attention:72,change:'+9.6%',status:'LIVE',flag:'🎾' },
    { sport:'Football',competition:'Premier League',event:'Arsenal vs. Chelsea',region:'United Kingdom',time:'19:45',attention:69,change:'+6.8%',status:'UPCOMING',flag:'⚽' },
    { sport:'Ice hockey',competition:'NHL · Regular season',event:'Rangers vs. Bruins',region:'North America',time:'23:00',attention:53,change:'+3.2%',status:'UPCOMING',flag:'🏒' }
  ],
  regions:[{name:'United Kingdom',code:'GB',value:86,change:'+14.2%',status:'live'},{name:'United States',code:'US',value:78,change:'+11.8%',status:'live'},{name:'Germany',code:'DE',value:71,change:'+9.4%',status:'live'},{name:'Spain',code:'ES',value:65,change:'+7.1%',status:'upcoming'},{name:'Brazil',code:'BR',value:58,change:'+4.6%',status:'upcoming'}],
  sources:[{name:'News coverage',provider:'GDELT',state:'Checking',tone:'warn',ago:'checking live data'},{name:'Audience interest',provider:'Wikipedia',state:'Checking',tone:'warn',ago:'checking live data'},{name:'Event schedule',provider:'Sports data',state:'Checking',tone:'warn',ago:'checking live data'},{name:'Odds movement',provider:'Open odds',state:'Checking',tone:'warn',ago:'checking live data'}]
};

let snapshot = fallbackSnapshot;
let calendarEvents = null;
let calendarSource = 'loading';
let newsSignals = null;
let newsSignalSource = 'loading';
let contextSignals = [];
let contextSignalSource = 'loading';
let oddsMovements = [];
let oddsMovementSource = 'loading';
let hypeScores = [];
let hypeIndexSource = 'loading';
let campaignWindows = [];
let campaignSource = 'loading';
let hypeHistory = [];
let hypeHistorySource = 'loading';
let activeTab = 'All fixtures';
let eventPage = 1;
let eventPageSize = 5;
let showAllEvents = false;
let toastTimer;
let currentUser = null;
let authView = 'menu';
let dashboardUpdatedAt = null;
let calendarUpdatedAt = null;
let newsUpdatedAt = null;
let oddsUpdatedAt = null;
let wikipediaUpdatedAt = null;
let currentMetricCards = [];
const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

function getTimeWindowDays(period) {
  if (period === '24h') return 1;
  if (period === '7d') return 7;
  if (period === '30d') return 30;
  if (period === '90d') return 90;
  return 1;
}

function fixtureDurationMs(sport) {
  const normalized = String(sport || '').trim().toLowerCase();
  if (normalized === 'football' || normalized === 'soccer') return 150 * 60_000;
  if (normalized === 'basketball') return 180 * 60_000;
  if (normalized === 'baseball') return 210 * 60_000;
  if (normalized === 'ice hockey' || normalized === 'hockey') return 180 * 60_000;
  if (normalized === 'tennis' || normalized === 'fighting' || normalized === 'mma' || normalized === 'boxing') return 300 * 60_000;
  return 180 * 60_000;
}

function getFixtureStatus(event, now = Date.now()) {
  const storedStatus = String(event.status || '').trim().toLowerCase();
  if (storedStatus === 'finished' || storedStatus === 'completed') return 'finished';
  if (storedStatus === 'cancelled') return 'cancelled';
  if (storedStatus === 'ongoing' || storedStatus === 'live') return 'ongoing';

  const start = new Date(event.startAt).getTime();
  if (!Number.isFinite(start)) return 'scheduled';
  if (now < start) return 'scheduled';
  if (now <= start + fixtureDurationMs(event.sport)) return 'ongoing';
  return 'finished';
}

function applyTimeWindow(events, period) {
  const now = Date.now();
  const windowEnd = now + getTimeWindowDays(period) * 86_400_000;
  return events.filter((event) => {
    const start = new Date(event.startAt).getTime();
    return Number.isFinite(start) && start >= now && start <= windowEnd;
  });
}

function renderSparkline(values, color) {
  const width = 66, height = 25, max = Math.max(...values), min = Math.min(...values);
  const points = values.map((value, index) => `${(index / (values.length - 1) * width).toFixed(1)},${(height - 2 - (value - min) / (max - min || 1) * (height - 6)).toFixed(1)}`).join(' ');
  return `<svg class="sparkline" viewBox="0 0 ${width} ${height}" aria-hidden="true"><polyline points="${points}" fill="none" stroke="${color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function renderMetrics() {
  const region = $('#region-filter').value;
  const sport = $('#sport-filter').value;
  const league = $('#league-filter').value;
  const query = $('#event-search').value.trim().toLowerCase();
  const period = $('#period-filter').value;
  let filteredEvents = calendarEvents ? [...calendarEvents] : [];
  if (region !== 'Global') filteredEvents = filteredEvents.filter((event) => event.countryCode === region);
  if (sport !== 'All sports') filteredEvents = filteredEvents.filter((event) => event.sport === sport || (sport === 'Football' && event.sport === 'Soccer'));
  if (league) filteredEvents = filteredEvents.filter((event) => event.league === league);
  filteredEvents = applyTimeWindow(filteredEvents, period);
  if (activeTab === 'Next 7 days') {
    const weekEnd = Date.now() + 7 * 86_400_000;
    filteredEvents = filteredEvents.filter((event) => {
      const start = new Date(event.startAt).getTime();
      return Number.isFinite(start) && start >= Date.now() && start <= weekEnd;
    });
  }
  if (query) filteredEvents = filteredEvents.filter((event) => `${event.eventName} ${event.league} ${event.country} ${event.sport} ${event.homeTeam} ${event.awayTeam}`.toLowerCase().includes(query));
  const eventIds = new Set(filteredEvents.map((event) => event.sourceEventId));

  const hypeValues = (hypeScores || [])
    .filter((item) => eventIds.has(item.sourceEventId) && Number.isFinite(item.score))
    .map((item) => item.score);
  const marketValue = hypeValues.length ? hypeValues.reduce((sum, value) => sum + value, 0) / hypeValues.length : null;
  const marketHistory = (hypeHistory || []).map((point) => point.score);
  const marketChange = marketHistory.length > 1 ? marketHistory.at(-1) - marketHistory.at(-2) : null;

  const visibleNews = (newsSignals || []).filter((signal) => eventIds.has(signal.eventSourceId));
  const articleCounts = visibleNews.map((signal) => signal.articleCount).filter(Number.isFinite);
  const newsValue = articleCounts.length ? articleCounts.reduce((sum, value) => sum + value, 0) / articleCounts.length : null;
  const newsChanges = visibleNews.map((signal) => signal.changePercent).filter(Number.isFinite);
  const newsChange = newsChanges.length ? newsChanges.reduce((sum, value) => sum + value, 0) / newsChanges.length : null;
  const newsByDate = new Map();
  for (const signal of visibleNews) {
    if (!Number.isFinite(signal.articleCount)) continue;
    const date = signal.signalDate ? new Date(signal.signalDate).toISOString().slice(0, 10) : null;
    if (!date) continue;
    if (!newsByDate.has(date)) newsByDate.set(date, []);
    newsByDate.get(date).push(signal.articleCount);
  }
  const newsHistory = [...newsByDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, values]) => values.reduce((sum, value) => sum + value, 0) / values.length);

  const visibleOdds = (oddsMovements || []).filter((movement) => eventIds.has(movement.calendarEventSourceId));
  const oddsMoves = visibleOdds.map((movement) => movement.strongestMove?.medianChangePercent).filter(Number.isFinite);
  const oddsValue = oddsMoves.length ? oddsMoves.reduce((sum, value) => sum + Math.abs(value), 0) / oddsMoves.length : null;
  const oddsChange = oddsMoves.length ? oddsMoves.reduce((sum, value) => sum + value, 0) / oddsMoves.length : null;

  const metricCards = [
    {
      label: 'Market attention',
      value: marketValue,
      suffix: '/ 100',
      change: marketChange,
      changeUnit: 'pts',
      caption: hypeValues.length ? `average hype · ${hypeValues.length}/${filteredEvents.length} fixtures` : 'No hype data',
      spark: marketHistory.length > 1 ? renderSparkline(marketHistory, '#377db6') : '',
      sparkColor: '#377db6',
      help: {
        source: 'Hype index API (/api/hype-index)',
        formula: 'Arithmetic mean of available per-fixture hype scores: sum(hype scores) / number of fixtures with a score.',
        detail: 'Each hype score is an unweighted mean of available news, Wikipedia and odds components. A fixture without a usable component is excluded.',
        current: `${hypeValues.length}/${filteredEvents.length} fixtures provide a hype score`
      }
    },
    {
      label: 'News momentum',
      value: newsValue,
      suffix: ' articles',
      change: newsChange,
      changeUnit: '%',
      caption: newsValue === null ? 'No GDELT snapshots' : `24h volume · ${visibleNews.length} snapshots`,
      spark: newsHistory.length > 1 ? renderSparkline(newsHistory, '#e58a42') : '',
      sparkColor: '#e58a42',
      help: {
        source: 'GDELT 24-hour news signals (/api/news-signals)',
        formula: 'Arithmetic mean of the latest articleCount for visible fixtures: sum(articleCount) / number of fixtures with a GDELT snapshot.',
        detail: 'The change shown in the card is the arithmetic mean of available day-over-day changePercent values. GDELT is publisher-GEO media coverage, not reader behavior.',
        current: `${visibleNews.length} snapshots are available`
      }
    },
    {
      label: 'Odds volatility',
      value: oddsValue,
      suffix: '%',
      change: oddsChange,
      changeUnit: '%',
      caption: oddsValue === null ? 'No odds movement' : `median move · ${oddsMoves.length} fixtures`,
      spark: '',
      sparkColor: '#377db6',
      help: {
        source: 'Odds snapshots (/api/odds-movements)',
        formula: 'Absolute median bookmaker odds movement for each visible fixture, then arithmetic mean across fixtures: sum(abs(strongest median move)) / fixture count.',
        detail: 'The strongest-moving head-to-head outcome is selected per fixture. Positive or negative direction is shown separately in the change value.',
        current: `${oddsMoves.length}/${filteredEvents.length} fixtures provide odds movement`
      }
    },
    {
      label: 'Upcoming fixtures',
      value: filteredEvents.length,
      suffix: '',
      change: null,
      caption: calendarSource === 'mongodb' ? 'TheSportsDB schedule' : 'Schedule unavailable',
      status: calendarSource === 'mongodb' ? 'SYNCED' : 'OFFLINE',
      spark: '',
      help: {
        source: 'TheSportsDB calendar cache (/api/events)',
        formula: 'Count of visible upcoming fixture records after applying GEO, sport, league, date tab and search filters.',
        detail: 'The SYNCED/ OFFLINE badge reflects the calendar API source status, not a live status of each fixture.',
        current: `${filteredEvents.length} fixtures match the active filters`
      }
    }
  ];

  currentMetricCards = metricCards;
  $('#metrics').innerHTML = metricCards.map((metric, index) => {
    const valueText = metric.value === null
      ? '—'
      : (typeof metric.value === 'number'
        ? (metric.suffix ? metric.value.toFixed(metric.suffix === '/ 100' ? 1 : 1) : String(Math.round(metric.value)))
        : esc(metric.value));
    let changeHtml = '';
    if (metric.status) {
      changeHtml = `<span class="metric-change ${metric.status === 'SYNCED' ? '' : 'down'}">${metric.status}</span>`;
    } else if (Number.isFinite(metric.change)) {
      const down = metric.change < 0;
      changeHtml = `<span class="metric-change ${down ? 'down' : ''}">${down ? '↘' : '↗'} ${Math.abs(metric.change).toFixed(1)}${esc(metric.changeUnit || '')}</span>`;
    } else {
      changeHtml = '<span class="metric-change down">N/A</span>';
    }
    return `<article class="metric-card"><div class="metric-top"><span class="metric-label">${esc(metric.label)}</span><button class="metric-info" type="button" data-metric-help="${index}" aria-label="Explain ${esc(metric.label)}" title="Explain ${esc(metric.label)}">i</button></div><div class="metric-bottom"><span class="metric-value">${valueText}<small>${esc(metric.suffix)}</small></span>${changeHtml}</div><div class="metric-caption"><span>${esc(metric.caption)}</span>${metric.spark}</div></article>`;
  }).join('');
}

function renderChart() {
  const values = hypeHistory || [];
  const chart = $('#trend-chart');
  if (!values.length) {
    chart.innerHTML = `<text class="chart-empty" x="390" y="112" text-anchor="middle">${hypeHistorySource === 'loading' ? 'Loading historical signals…' : 'No historical hype data for this view yet.'}</text>`;
    $('#chart-labels').innerHTML = '';
    $('#chart-summary-value').textContent = '—';
    $('#chart-summary-change').textContent = 'Waiting for history';
    $('#chart-summary-period').textContent = hypeHistorySource === 'mongodb' ? 'Run the Wikipedia sync to backfill daily history.' : 'Historical signal unavailable';
    $('#chart-coverage').textContent = 'No daily points';
    return;
  }
  const points = values.map((point, index) => ({
    x: values.length === 1 ? 390 : index / (values.length - 1) * 780,
    y: 205 - point.score / 100 * 190
  }));
  const line = points.map((point,index) => `${index ? 'L' : 'M'}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ');
  const area = `${line} L${points.at(-1).x.toFixed(1)},218 L${points[0].x.toFixed(1)},218 Z`;
  const baseline = `M0,110 L780,110`;
  const last = values.at(-1);
  const markers = points.map((point, index) => `<circle class="chart-point ${index === points.length - 1 ? 'latest' : 'historical'}" cx="${point.x}" cy="${point.y}" r="${index === points.length - 1 ? 4 : 2.5}"><title>${esc(values[index].date)} · Hype ${values[index].score}/100 · ${values[index].events} fixtures · ${values[index].fullCoverage} with 3/3 signals</title></circle>`).join('');
  chart.innerHTML = `<defs><linearGradient id="chart-gradient" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="#4b91c8" stop-opacity=".2"/><stop offset="100%" stop-color="#4b91c8" stop-opacity="0"/></linearGradient></defs><path class="chart-area" d="${area}"/><path class="baseline" d="${baseline}"/><path class="chart-line" d="${line}"/>${markers}`;
  $('#chart-summary-value').textContent = last.score.toFixed(1);
  const change = values.length > 1 ? last.score - values.at(-2).score : null;
  $('#chart-summary-change').textContent = change === null ? 'First daily point' : `${change > 0 ? '↑' : change < 0 ? '↓' : '→'} ${Math.abs(change).toFixed(1)} pts`;
  $('#chart-summary-change').classList.toggle('negative', change < 0);
  $('#chart-summary-period').textContent = values.length > 1 ? 'vs. previous daily point' : 'More points arrive with scheduled syncs';
  $('#chart-coverage').textContent = `${last.events} fixtures · ${last.fullCoverage} with 3/3 signals`;
  const labelIndexes = [...new Set([0, Math.floor((values.length - 1) / 4), Math.floor((values.length - 1) / 2), Math.floor(3 * (values.length - 1) / 4), values.length - 1])];
  $('#chart-labels').innerHTML = labelIndexes.map((index) => `<span>${new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',timeZone:'UTC'}).format(new Date(`${values[index].date}T00:00:00Z`)).toUpperCase()}</span>`).join('');
}

function renderRegions() {
  const selected = $('#region-list').dataset.selected;
  const regionFilter = $('#region-filter').value;
  const regions = calendarEvents === null ? [] : [...new Map(calendarEvents.filter((event) => event.countryCode && (regionFilter === 'Global' || event.countryCode === regionFilter)).map((event) => [event.countryCode, { code:event.countryCode, name:event.country || event.countryCode, status:getFixtureStatus(event) === 'ongoing' ? 'live' : 'upcoming' }])).values()];
  const allGeoButton = regionFilter !== 'Global'
    ? '<button class="country-chip all-geos-chip" data-country-code="Global" type="button"><i></i>All GEOs<span>Reset</span></button>'
    : '';
  $('#region-list').innerHTML = allGeoButton + (regions.length ? regions.map((region) => `<button class="country-chip ${region.status === 'upcoming' ? 'upcoming' : ''} ${selected === region.code ? 'selected' : ''}" data-country-code="${esc(region.code)}" type="button"><i></i>${esc(region.name)}<span>${region.status === 'upcoming' ? 'Upcoming' : 'Live'}</span></button>`).join('') : '<span class="map-empty">No GEOs in the current fixture feed.</span>');
  $('#map-country-count').textContent = regions.length;
  void renderDynamicMapCountries(regions, selected);
}

let worldCountriesPromise = null;

function getWorldCountries() {
  if (!worldCountriesPromise) {
    worldCountriesPromise = fetch('/world-countries.geojson')
      .then((response) => {
        if (!response.ok) throw new Error('World country data unavailable');
        return response.json();
      })
      .catch(() => null);
  }
  return worldCountriesPromise;
}

function projectMapPoint(longitude, latitude) {
  return {
    x: (longitude + 180) / 360 * 720,
    y: (90 - latitude) / 180 * 350
  };
}

function countryMapPoint(feature) {
  const properties = feature?.properties || {};
  const labelLongitude = Number(properties.LABEL_X);
  const labelLatitude = Number(properties.LABEL_Y);
  if (Number.isFinite(labelLongitude) && Number.isFinite(labelLatitude) && Math.abs(labelLongitude) > 0.000001 && Math.abs(labelLatitude) > 0.000001) {
    return projectMapPoint(labelLongitude, labelLatitude);
  }
  if (Array.isArray(feature?.bbox) && feature.bbox.length === 4) {
    const [west, south, east, north] = feature.bbox;
    return projectMapPoint((west + east) / 2, (south + north) / 2);
  }
  return null;
}

async function renderDynamicMapCountries(regions, selectedCode) {
  const collection = await getWorldCountries();
  const countriesGroup = $('#map-countries');
  const labelsGroup = $('#map-labels');
  if (!countriesGroup || !labelsGroup) return;
  countriesGroup.replaceChildren();
  labelsGroup.replaceChildren();
  if (!collection?.features) return;

  for (const region of regions) {
    const code = String(region.code || '').toUpperCase();
    const feature = collection.features.find((item) => {
      const properties = item.properties || {};
      const isoCode = String(properties.ISO_A2_EH || properties.ISO_A2 || '').toUpperCase();
      if (isoCode === code) return true;
      const countryName = String(region.name || '').trim().toLowerCase();
      const names = [properties.NAME, properties.NAME_EN, properties.ADMIN, properties.SOVEREIGNT]
        .map((name) => String(name || '').trim().toLowerCase())
        .filter(Boolean);
      return names.includes(countryName);
    });
    if (!feature) continue;
    const point = countryMapPoint(feature);
    if (!point) continue;

    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('class', `map-country ${region.status === 'live' ? 'live' : 'upcoming'}${selectedCode === code ? ' selected' : ''}`);
    circle.setAttribute('data-code', code);
    circle.setAttribute('tabindex', '0');
    circle.setAttribute('role', 'button');
    circle.setAttribute('aria-label', `${region.name} — ${region.status === 'live' ? 'ongoing' : 'upcoming'} competitions`);
    circle.setAttribute('cx', point.x.toFixed(1));
    circle.setAttribute('cy', point.y.toFixed(1));
    circle.setAttribute('r', '6');

    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = `${region.name} · ${region.status === 'live' ? 'ongoing' : 'upcoming'} competitions`;
    circle.appendChild(title);
    countriesGroup.appendChild(circle);

    const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    label.setAttribute('x', point.x.toFixed(1));
    label.setAttribute('y', (point.y - 9).toFixed(1));
    label.setAttribute('text-anchor', 'middle');
    label.textContent = code;
    labelsGroup.appendChild(label);
  }
}


function getSportIcon(sport) {
  const icons = {
    football: '⚽',
    soccer: '⚽',
    basketball: '🏀',
    tennis: '🎾',
    'ice hockey': '🏒',
    hockey: '🏒',
    baseball: '⚾',
    'american football': '🏈',
    rugby: '🏉',
    cricket: '🏏',
    golf: '⛳',
    boxing: '🥊',
    fighting: '🥊',
    mma: '🥊',
    volleyball: '🏐',
    esports: '🎮',
    motorsport: '🏁',
    racing: '🏁'
  };
  return icons[String(sport || '').trim().toLowerCase()] || '◉';
}

function getLeagueBadgeUrl(value) {
  if (typeof value !== 'string') return '';
  const url = value.trim();
  return /^https?:\/\//i.test(url) ? url : '';
}

function renderEvents() {
  const sport = $('#sport-filter').value;
  const region = $('#region-filter').value;
  const period = $('#period-filter').value;
  const query = $('#event-search').value.trim().toLowerCase();
  const demoEvents = snapshot.events.map((event) => ({ eventName:event.event, sport:event.sport, league:event.competition, country:event.region, startAt:`${new Date().toISOString().slice(0,10)}T${event.time}:00Z`, status:event.status === 'LIVE' ? 'live' : 'scheduled' }));
  let events = calendarEvents ?? demoEvents;
  if (region !== 'Global') events = events.filter((event) => event.countryCode === region);
  if (sport !== 'All sports') events = events.filter((event) => event.sport === sport || (sport === 'Football' && event.sport === 'Soccer'));
  const league = $('#league-filter').value;
  if (league) events = events.filter((event) => event.league === league);
  events = applyTimeWindow(events, period);
  if (activeTab === 'Next 7 days') {
    const weekEnd = Date.now() + 7 * 86_400_000;
    events = events.filter((event) => {
      const start = new Date(event.startAt).getTime();
      return Number.isFinite(start) && start >= Date.now() && start <= weekEnd;
    });
  }
  if (query) events = events.filter((event) => `${event.eventName} ${event.league} ${event.country} ${event.sport} ${event.homeTeam} ${event.awayTeam}`.toLowerCase().includes(query));
  const totalEvents = events.length;
  const totalPages = Math.max(1, Math.ceil(totalEvents / eventPageSize));
  if (eventPage > totalPages) eventPage = totalPages;
  if (showAllEvents) eventPage = 1;
  const visibleEvents = showAllEvents ? events : events.slice((eventPage - 1) * eventPageSize, eventPage * eventPageSize);
  const newsByEvent = new Map();
  for (const signal of newsSignals || []) {
    if (!newsByEvent.has(signal.eventSourceId)) newsByEvent.set(signal.eventSourceId, signal);
  }
  const oddsByEvent = new Map((oddsMovements || []).map((movement) => [movement.calendarEventSourceId, movement]));
  const hypeByEvent = new Map((hypeScores || []).map((item) => [item.sourceEventId, item]));
  const rows = visibleEvents.map((event) => {
    const start = new Date(event.startAt);
    const startText = Number.isNaN(start.getTime()) ? '—' : new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'UTC'}).format(start);
    const status = getFixtureStatus(event).toUpperCase();
    const markers = event.calendarMarkers || { weekend:new Date(`${event.localDate || event.startAt.slice(0,10)}T00:00:00Z`).getUTCDay()%6===0, holidays:[] };
    const dayTags = [markers.weekend ? '<span class="day-tag weekend">Weekend</span>' : '', ...(markers.holidays || []).map((holiday) => `<span class="day-tag holiday" title="${esc(holiday.localName || holiday.name)}">Holiday: ${esc(holiday.name)}</span>`)].filter(Boolean).join(' ');
    const newsSignal = newsByEvent.get(event.sourceEventId);
    const newsCell = newsSignal
      ? `<span class="news-count" title="${esc(newsSignal.articleDelta === null ? 'No previous daily snapshot yet' : `${newsSignal.articleDelta > 0 ? '+' : ''}${newsSignal.articleDelta} vs previous day`)}">${Number(newsSignal.articleCount).toLocaleString('en-GB')}</span>`
      : `<span class="news-empty" title="${newsSignalSource === 'mongodb' ? 'No GDELT snapshot for this fixture yet' : 'GDELT signal unavailable'}">—</span>`;
    const odds = oddsByEvent.get(event.sourceEventId);
    const strongest = odds?.strongestMove;
    const oddsCell = strongest ? `<span class="odds-move ${strongest.medianChangePercent > 0 ? 'odds-up' : strongest.medianChangePercent < 0 ? 'odds-down' : ''}" title="${esc(`${strongest.outcome}: ${strongest.medianPrice?.toFixed(2) ?? '—'} median decimal odds · median change across ${strongest.bookmakerCount} bookmaker${strongest.bookmakerCount === 1 ? '' : 's'} since previous snapshot`)}">${strongest.medianChangePercent > 0 ? '↑' : '↓'} ${Math.abs(strongest.medianChangePercent).toFixed(1)}%</span>` : odds ? '<span class="odds-tracking" title="Baseline recorded; movement appears after the next scheduled snapshot">Baseline</span>' : `<span class="news-empty" title="${oddsMovementSource === 'mongodb' ? 'No bookmaker odds matched for this fixture' : 'Odds feed unavailable'}">—</span>`;
    const hype = hypeByEvent.get(event.sourceEventId);
    const newsPart = hype?.components.news.score === null || hype?.components.news.score === undefined ? `News: ${hype?.components.news.articleCount ?? 'not ready'} articles; score not ready` : `News: ${hype.components.news.score}/100`;
    const wikiPart = hype?.components.wikipedia.score === null || hype?.components.wikipedia.score === undefined ? `Wikipedia: ${hype?.components.wikipedia.pageviews === null || hype?.components.wikipedia.pageviews === undefined ? 'not ready' : `${Number(hype.components.wikipedia.pageviews).toLocaleString('en-GB')} views; score not ready`}` : `Wikipedia: ${hype.components.wikipedia.score}/100 (${Number(hype.components.wikipedia.pageviews).toLocaleString('en-GB')} views)`;
    const oddsPart = hype?.components.odds.score === null || hype?.components.odds.score === undefined ? 'Odds: not ready' : `Odds: ${hype.components.odds.score}/100`;
    const hypeCell = hype?.score === null || hype?.score === undefined
      ? `<span class="hype-waiting" title="${hypeIndexSource === 'mongodb' ? `${newsPart}; ${wikiPart}; ${oddsPart}` : 'Hype index unavailable'}">Waiting</span>`
      : `<span class="hype-score ${hype.status === 'partial' ? 'partial' : ''}" title="${esc(`Experimental public-signal proxy · ${newsPart} · ${wikiPart} · ${oddsPart} · ${hype.coverage.available}/${hype.coverage.total} signals available`)}">${hype.score}<small>${hype.coverage.available}/${hype.coverage.total}</small></span>`;
    const badgeUrl = getLeagueBadgeUrl(event.leagueBadge);
    const leagueCell = `<span class="league-cell">${badgeUrl ? `<img class="league-badge" src="${esc(badgeUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.hidden=true">` : '<span class="league-badge-placeholder" aria-hidden="true">◆</span>'}<span>${esc(event.league || '—')}</span></span>`;
    return `<tr><td><div class="event-cell"><span class="event-icon">${getSportIcon(event.sport)}</span><span class="event-copy"><button class="event-name-button" type="button" data-league="${esc(event.league || '')}" title="Filter by ${esc(event.league || 'this league')}">${esc(event.eventName || 'Fixture')}</button><button class="event-league-button" type="button" data-league="${esc(event.league || '')}" title="Filter by ${esc(event.league || 'this league')}">${esc(event.homeTeam && event.awayTeam ? `${event.homeTeam} vs. ${event.awayTeam}` : event.league || '')}</button></span></div></td><td class="region-cell">${esc(event.sport || '—')}</td><td>${leagueCell}</td><td class="region-cell">${esc(event.country || '—')}</td><td class="time-cell">${esc(startText)} <span>UTC</span></td><td class="calendar-marker-cell">${dayTags || '<span class="regular-day">Regular day</span>'}</td><td class="news-cell">${newsCell}</td><td class="odds-cell">${oddsCell}</td><td class="hype-cell">${hypeCell}</td><td><span class="event-status">${esc(status)}</span></td></tr>`;
  });
  $('#event-rows').innerHTML = rows.length ? rows.join('') : `<tr><td class="empty-row" colspan="10">${calendarSource === 'loading' ? 'Loading fixtures…' : 'No fixtures found. Run the calendar sync to load upcoming matches.'}</td></tr>`;
  if (showAllEvents) {
    $('#event-count').textContent = `Showing all ${totalEvents} fixture${totalEvents === 1 ? '' : 's'}`;
  } else {
    const start = totalEvents ? (eventPage - 1) * eventPageSize + 1 : 0;
    const end = Math.min(eventPage * eventPageSize, totalEvents);
    $('#event-count').textContent = totalEvents ? `${start}-${end} of ${totalEvents} fixtures` : '0 fixtures';
  }
  let pagination = $('#event-pagination');
  if (!pagination) {
    pagination = document.createElement('div');
    pagination.id = 'event-pagination';
    pagination.className = 'event-pagination';
    document.querySelector('.table-bottom')?.appendChild(pagination);
  }
  pagination.innerHTML = `
    <button class="event-page-button" id="event-page-prev" type="button" aria-label="Previous page" ${showAllEvents || eventPage <= 1 ? 'disabled' : ''}>‹</button>
    <span class="event-page-range">${showAllEvents ? `All ${totalEvents}` : `${totalEvents ? (eventPage - 1) * eventPageSize + 1 : 0}-${Math.min(eventPage * eventPageSize, totalEvents)} of ${totalEvents}`}</span>
    <button class="event-page-button" id="event-page-next" type="button" aria-label="Next page" ${showAllEvents || eventPage >= totalPages ? 'disabled' : ''}>›</button>
    <button class="event-show-all" id="event-show-all" type="button">${showAllEvents ? 'Paginate' : 'Show all'}</button>
  `;
  $('#all-event-count').textContent = calendarEvents === null ? '—' : calendarEvents.length;
  const navEventCount = $('#nav-event-count');
  if (navEventCount) {
    const hasLiveCalendar = calendarSource === 'mongodb' && calendarEvents !== null;
    navEventCount.textContent = hasLiveCalendar ? (calendarEvents.length >= 100 ? '100+' : String(calendarEvents.length)) : '—';
    navEventCount.title = hasLiveCalendar
      ? calendarEvents.length >= 100 ? '100 or more upcoming fixtures; calendar endpoint is capped at 100 results' : `${calendarEvents.length} upcoming fixtures in the calendar`
      : 'Calendar count unavailable';
  }
  $('#week-event-count').textContent = calendarEvents === null ? '—' : calendarEvents.filter((event) => {
    const start = new Date(event.startAt).getTime();
    return Number.isFinite(start) && start >= Date.now() && start <= Date.now() + 7 * 86_400_000;
  }).length;
}

function renderLeagueOptions() {
  const select = $('#league-filter');
  const current = select.value;
  const leagues = [...new Set((calendarEvents || []).map((event) => event.league).filter(Boolean))].sort();
  select.innerHTML = '<option value="">All leagues</option>' + leagues.map((league) => `<option value="${esc(league)}">${esc(league)}</option>`).join('');
  if (leagues.includes(current)) select.value = current;
}

function renderRegionOptions() {
  const select = $('#region-filter');
  const current = select.value;
  const regions = [...new Map((calendarEvents || [])
    .filter((event) => event.countryCode)
    .map((event) => [event.countryCode, event.country || event.countryCode]))
    .entries()]
    .sort((a, b) => a[1].localeCompare(b[1]));
  select.innerHTML = '<option value="Global">All GEOs</option>'
    + regions.map(([code, name]) => `<option value="${esc(code)}">${esc(name)} (${esc(code)})</option>`).join('');
  select.value = regions.some(([code]) => code === current) || current === 'Global' ? current : 'Global';
}

async function loadCalendar() {
  calendarSource = 'loading';
  try {
    const response = await fetch('/api/events?limit=100');
    if (!response.ok) throw new Error('Calendar unavailable');
    const data = await response.json();
    calendarEvents = data.events || [];
    calendarSource = data.source || 'unknown';
    calendarUpdatedAt = data.updatedAt || calendarUpdatedAt;
    updateDashboardTimestamp(data.updatedAt);
    $('#calendar-source').textContent = `${calendarSource === 'mongodb' ? 'TheSportsDB' : 'Calendar'} · ${data.updatedAt ? `updated ${new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'UTC'}).format(new Date(data.updatedAt))} UTC` : calendarSource}`;
    renderRegionOptions(); renderLeagueOptions(); renderEvents(); renderRegions(); renderMetrics();
  } catch {
    calendarSource = 'stale';
    $('#calendar-source').textContent = 'Calendar · cached preview';
    renderEvents();
  }
}

async function loadNewsSignals() {
  newsSignalSource = 'loading';
  try {
    const response = await fetch('/api/news-signals?limit=100');
    if (!response.ok) throw new Error('News signals unavailable');
    const data = await response.json();
    newsSignals = data.signals || [];
    newsSignalSource = data.source || 'unknown';
    newsUpdatedAt = data.updatedAt || newsUpdatedAt;
    updateDashboardTimestamp(data.updatedAt);
  } catch {
    newsSignals = [];
    newsSignalSource = 'unavailable';
  }
  renderEvents();
  renderSources();
  renderMetrics();
}

async function loadContextSignals() {
  contextSignalSource = 'loading';
  try {
    const response = await fetch('/api/context-signals?limit=100');
    if (!response.ok) throw new Error('Context signals unavailable');
    const data = await response.json();
    contextSignals = data.signals || [];
    contextSignalSource = data.source || 'unknown';
  } catch {
    contextSignals = [];
    contextSignalSource = 'unavailable';
  }
  renderSources();
}

async function loadOddsMovements() {
  oddsMovementSource = 'loading';
  try {
    const response = await fetch('/api/odds-movements?limit=100');
    if (!response.ok) throw new Error('Odds movements unavailable');
    const data = await response.json();
    oddsMovements = data.movements || [];
    oddsMovementSource = data.source || 'unknown';
    oddsUpdatedAt = data.updatedAt || oddsUpdatedAt;
    updateDashboardTimestamp(data.updatedAt);
  } catch {
    oddsMovements = [];
    oddsMovementSource = 'unavailable';
  }
  renderEvents();
  renderSources();
  renderMetrics();
}

async function loadHypeIndex() {
  hypeIndexSource = 'loading';
  try {
    const response = await fetch('/api/hype-index?limit=100');
    if (!response.ok) throw new Error('Hype index unavailable');
    const data = await response.json();
    hypeScores = data.events || [];
    hypeIndexSource = data.source || 'unknown';
    updateDashboardTimestamp(data.updatedAt);
  } catch {
    hypeScores = [];
    hypeIndexSource = 'unavailable';
  }
  renderEvents();
  renderSources();
  renderMetrics();
}

function renderCampaignWindows() {
  const list = $('#campaign-list');
  if (!list) return;
  const region = $('#region-filter').value;
  const filtered = campaignWindows.filter((window) => region === 'Global' || window.countryCode === region);
  if (!filtered.length) {
    list.innerHTML = `<p class="campaign-empty">${campaignSource === 'loading' ? 'Loading campaign windows…' : campaignSource === 'mongodb' ? 'No upcoming fixtures or public holidays in this GEO and horizon.' : 'Campaign data is currently unavailable.'}</p>`;
    return;
  }
  list.innerHTML = filtered.slice(0, 8).map((window) => {
    const from = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' }).format(new Date(`${window.from}T00:00:00Z`));
    const to = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' }).format(new Date(`${window.to}T00:00:00Z`));
    const coverage = window.coverage;
    const percentage = coverage.total ? Math.round(coverage.available / coverage.total * 100) : 0;
    const eventNames = window.events.slice(0, 3).map((event) => event.eventName).join(' · ');
    const details = [eventNames, ...window.reasons].filter(Boolean).join(' · ');
    return `<article class="campaign-item"><div class="campaign-geo"><b>${esc(window.country || window.countryCode)}</b><small>${esc(window.countryCode)}</small></div><div class="campaign-main"><div class="campaign-title-row"><b>${esc(from)}${window.from === window.to ? '' : ` – ${esc(to)}`}</b><span>${window.eventCount} fixture${window.eventCount === 1 ? '' : 's'}${window.holidays.length ? ` · ${window.holidays.length} holiday${window.holidays.length === 1 ? '' : 's'}` : ''}</span></div><p title="${esc(details)}">${esc(details || 'Calendar window')}</p><div class="campaign-coverage"><span>Signal coverage ${coverage.available}/${coverage.total} (${percentage}%) · Calendar ${coverage.calendar ? 'available' : 'missing'}</span><i><b style="width:${percentage}%"></b></i></div></div><div class="campaign-score"><strong>${window.score}</strong><small>opportunity</small></div></article>`;
  }).join('');
}

async function loadCampaignWindows() {
  campaignSource = 'loading';
  renderCampaignWindows();
  try {
    const params = new URLSearchParams({ days: String(getTimeWindowDays($('#period-filter').value)) });
    if ($('#region-filter').value !== 'Global') params.set('country', $('#region-filter').value);
    if ($('#sport-filter').value !== 'All sports') params.set('sport', $('#sport-filter').value);
    if ($('#league-filter').value) params.set('league', $('#league-filter').value);
    const response = await fetch(`/api/campaign-windows?${params}`);
    if (!response.ok) throw new Error('Campaign windows unavailable');
    const data = await response.json();
    campaignWindows = data.windows || [];
    campaignSource = data.source || 'unknown';
    $('#campaign-methodology').textContent = `${data.methodology || 'Public calendar and market signals.'} This is directional context, not a forecast of operator registrations, deposits, or individual behavior.`;
    updateDashboardTimestamp(data.updatedAt);
  } catch {
    campaignWindows = [];
    campaignSource = 'unavailable';
  }
  renderCampaignWindows();
}

async function loadHypeHistory() {
  hypeHistorySource = 'loading';
  renderChart();
  try {
    const chartDays = Number($('#chart-days').value);
    const params = new URLSearchParams({ days: String(chartDays), region: $('#region-filter').value });
    if ($('#sport-filter').value !== 'All sports') params.set('sport', $('#sport-filter').value);
    if ($('#league-filter').value) params.set('league', $('#league-filter').value);
    const response = await fetch(`/api/hype-history?${params}`);
    if (!response.ok) throw new Error('Hype history unavailable');
    const data = await response.json();
    hypeHistory = data.points || [];
    hypeHistorySource = data.source || 'unknown';
    updateDashboardTimestamp(data.updatedAt);
  } catch {
    hypeHistory = [];
    hypeHistorySource = 'unavailable';
  }
  renderChart();
  renderMetrics();
}

function renderSources() {
  const formatUpdate = (value) => {
    if (!value) return 'not updated';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'not updated';
    return `updated ${new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'UTC'
    }).format(date)} UTC`;
  };
  const sourceState = (sourceName, sourceStatus, timestamp, freshnessMs) => {
    if (sourceStatus === 'loading') return { state: 'Checking', tone: 'warn', ago: 'checking live data' };
    if (sourceStatus === 'unavailable' || sourceStatus === 'stale') return { state: 'Unavailable', tone: 'warn', ago: formatUpdate(timestamp) };
    if (!timestamp) return { state: 'No recent data', tone: 'warn', ago: 'waiting for sync' };
    const age = Date.now() - new Date(timestamp).getTime();
    if (Number.isFinite(age) && freshnessMs && age > freshnessMs) return { state: 'Delayed', tone: 'warn', ago: formatUpdate(timestamp) };
    return { state: 'Operational', tone: 'good', ago: formatUpdate(timestamp) };
  };
  const extraSources = [
    { name: 'Team rosters & recent results', provider: 'ESPN', types: ['team_roster', 'recent_results'], icon: 'E' },
    { name: 'Injuries & fixtures', provider: 'API-Football', types: ['injury_count'], icon: 'F' },
    { name: 'NBA injuries', provider: 'BallDontLie', types: ['injury_count'], icon: 'B' },
    { name: 'Regional bookmaker lines', provider: 'SharpAPI', types: ['odds_market'], icon: 'S' },
    { name: 'Search interest', provider: 'Google Trends', types: ['search_interest'], icon: 'G' },
    { name: 'Sports discussions', provider: 'Reddit', types: ['discussion_volume'], icon: 'R' },
    { name: 'Sports media', provider: 'RSS', types: ['news_volume'], icon: 'N' }
  ].map((source) => {
    const latest = contextSignals.filter((signal) => signal.source === ({ 'API-Football': 'api-football', BallDontLie: 'balldontlie', 'Google Trends': 'google_trends' }[source.provider] || source.provider.toLowerCase()) && source.types.includes(signal.signalType))
      .sort((a, b) => new Date(b.signalAt) - new Date(a.signalAt))[0];
    const state = sourceState(source.name, contextSignalSource === 'loading' ? 'loading' : contextSignalSource, latest?.signalAt, 13 * 60 * 60 * 1000);
    return { ...source, ...state };
  });
  const sources = [...snapshot.sources.map((source) => {
    if (source.provider === 'Wikipedia') {
      const latest = hypeScores.map((item) => item.components?.wikipedia?.updatedAt).filter(Boolean).sort((a,b) => new Date(b) - new Date(a))[0];
      wikipediaUpdatedAt = latest || wikipediaUpdatedAt;
      const status = hypeIndexSource === 'loading' ? 'loading' : hypeIndexSource === 'mongodb' ? 'connected' : hypeIndexSource;
      const real = sourceState(source.name, status, wikipediaUpdatedAt, 26 * 60 * 60 * 1000);
      return { ...source, ...real };
    }
    if (source.provider === 'Open odds') {
      const latest = [...oddsMovements].sort((a,b) => new Date(b.snapshotAt) - new Date(a.snapshotAt))[0];
      oddsUpdatedAt = latest?.snapshotAt || oddsUpdatedAt;
      const status = oddsMovementSource === 'loading' ? 'loading' : oddsMovementSource === 'mongodb' ? 'connected' : oddsMovementSource;
      const real = sourceState(source.name, status, oddsUpdatedAt, 13 * 60 * 60 * 1000);
      return { ...source, ...real };
    }
    if (source.provider === 'Sports data') {
      const status = calendarSource === 'loading' ? 'loading' : calendarSource === 'mongodb' ? 'connected' : calendarSource;
      const real = sourceState(source.name, status, calendarUpdatedAt, 7 * 60 * 60 * 1000);
      return { ...source, ...real };
    }
    if (source.provider === 'GDELT') {
      const latest = [...(newsSignals || [])].sort((a,b) => new Date(b.fetchedAt) - new Date(a.fetchedAt))[0];
      newsUpdatedAt = latest?.fetchedAt || newsUpdatedAt;
      const status = newsSignalSource === 'loading' ? 'loading' : newsSignalSource === 'mongodb' ? 'connected' : newsSignalSource;
      const real = sourceState(source.name, status, newsUpdatedAt, 7 * 60 * 60 * 1000);
      return { ...source, ...real };
    }
    return source;
  }), ...extraSources];
  $('#source-list').innerHTML = sources.map((source,index) => `<div class="source-row"><span class="source-icon">${source.icon || ['N','A','E','O'][index] || '•'}</span><span class="source-copy"><b>${esc(source.name)}</b><small>${esc(source.provider)}</small></span><span class="source-state"><b class="${source.tone==='warn'?'warn':''}">${esc(source.state)}</b><small>${esc(source.ago)}</small></span></div>`).join('');
  $('#source-health-count').textContent = `${sources.filter((source) => source.state === 'Operational').length} / ${sources.length} live`;
}

function render() { renderMetrics(); renderChart(); renderRegions(); renderEvents(); renderSources(); renderCampaignWindows(); }
function showToast(message) { const toast=$('#toast'); toast.textContent=message; toast.classList.add('show'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>toast.classList.remove('show'),2800); }

function closeMetricHelp() {
  $('#metric-help-backdrop').hidden = true;
}

function openMetricHelp(index) {
  const metric = currentMetricCards[Number(index)];
  if (!metric?.help) return;
  let currentValue = 'N/A';
  if (metric.value !== null && Number.isFinite(metric.value)) {
    currentValue = `${metric.value.toFixed(metric.suffix === '/ 100' || metric.suffix === '%' ? 1 : 1)}${metric.suffix ? ` ${metric.suffix.trim()}` : ''}`;
  } else if (Number.isFinite(metric.value)) {
    currentValue = String(metric.value);
  }
  $('#metric-help-title').textContent = metric.label;
  $('#metric-help-content').innerHTML = `<div class="metric-help-grid">
    <div class="metric-help-row"><b>Current value</b><span class="metric-help-current">${esc(currentValue)}</span></div>
    <div class="metric-help-row"><b>Data source</b><span>${esc(metric.help.source)}</span></div>
    <div class="metric-help-row"><b>How it is calculated</b><p>${esc(metric.help.formula)}</p></div>
    <div class="metric-help-row"><b>Interpretation</b><p>${esc(metric.help.detail)}</p></div>
    <div class="metric-help-row"><b>Current coverage</b><p>${esc(metric.help.current)}</p></div>
  </div>`;
  $('#metric-help-backdrop').hidden = false;
  setTimeout(() => $('#metric-help-close').focus(), 0);
}

function updateDashboardTimestamp(updatedAt) {
  if (updatedAt) {
    const timestamp = new Date(updatedAt);
    if (!Number.isNaN(timestamp.getTime()) && (!dashboardUpdatedAt || timestamp > dashboardUpdatedAt)) {
      dashboardUpdatedAt = timestamp;
    }
  }
  const label = $('#dashboard-updated');
  if (!label) return;
  if (!dashboardUpdatedAt) {
    label.textContent = 'Waiting for live data';
    return;
  }
  const elapsedMinutes = Math.max(0, Math.floor((Date.now() - dashboardUpdatedAt.getTime()) / 60_000));
  if (elapsedMinutes < 1) label.textContent = 'Updated just now';
  else if (elapsedMinutes < 60) label.textContent = `Updated ${elapsedMinutes}m ago`;
  else {
    const elapsedHours = Math.floor(elapsedMinutes / 60);
    label.textContent = elapsedHours < 24 ? `Updated ${elapsedHours}h ago` : `Updated ${Math.floor(elapsedHours / 24)}d ago`;
  }
}

function updateProfileUI() {
  const avatar = $('#profile-avatar');
  const label = $('#greeting-name');
  if (currentUser) {
    avatar.textContent = currentUser.name.trim().charAt(0).toUpperCase();
    avatar.classList.add('logged-in');
    label.textContent = currentUser.name;
  } else {
    avatar.textContent = '○';
    avatar.classList.remove('logged-in');
    label.textContent = 'guest';
  }
}

function openAuth(view = 'menu') {
  authView = view;
  $('#auth-backdrop').hidden = false;
  $('#profile-button').setAttribute('aria-expanded', 'true');
  renderAuthModal();
  setTimeout(() => $('#auth-modal-content input')?.focus(), 0);
}

function closeAuth() {
  $('#auth-backdrop').hidden = true;
  $('#profile-button').setAttribute('aria-expanded', 'false');
}

function renderAuthModal() {
  const content = $('#auth-modal-content');
  if (!currentUser) {
    if (authView === 'signup') {
      content.innerHTML = `<div class="auth-heading"><span>SIGN UP</span><h2 id="auth-modal-title">Create your account</h2></div><form class="auth-form" id="signup-form"><label>Name<input name="name" autocomplete="name" maxlength="80" required></label><label>Email<input name="email" type="email" autocomplete="email" maxlength="254" required></label><label>Password<input name="password" type="password" autocomplete="new-password" minlength="8" maxlength="128" required></label><label>Confirm password<input name="passwordConfirmation" type="password" autocomplete="new-password" minlength="8" maxlength="128" required></label><p class="auth-error" id="auth-error"></p><button class="auth-primary" type="submit">Create user</button><button class="auth-switch" type="button" data-auth-view="signin">Already have an account? Sign in</button></form>`;
    } else if (authView === 'signin') {
      content.innerHTML = `<div class="auth-heading"><span>SIGN IN</span><h2 id="auth-modal-title">Welcome back</h2></div><form class="auth-form" id="signin-form"><label>Email<input name="email" type="email" autocomplete="email" maxlength="254" required></label><label>Password<input name="password" type="password" autocomplete="current-password" maxlength="128" required></label><p class="auth-error" id="auth-error"></p><button class="auth-primary" type="submit">Sign in</button><button class="auth-switch" type="button" data-auth-view="signup">New here? Sign up</button></form>`;
    } else {
      content.innerHTML = `<div class="auth-heading"><span>PROFILE</span><h2 id="auth-modal-title">Guest account</h2></div><div class="auth-actions"><button class="auth-primary" type="button" data-auth-view="signup">Sign up</button><button class="auth-secondary" type="button" data-auth-view="signin">Sign in</button></div>`;
    }
  } else if (authView === 'name') {
    content.innerHTML = `<div class="auth-heading"><span>PROFILE</span><h2 id="auth-modal-title">Edit name</h2></div><form class="auth-form" id="name-form"><label>Name<input name="name" autocomplete="name" maxlength="80" value="${esc(currentUser.name)}" required></label><p class="auth-error" id="auth-error"></p><button class="auth-primary" type="submit">Save name</button><button class="auth-switch" type="button" data-auth-view="menu">Back to profile</button></form>`;
  } else if (authView === 'password') {
    content.innerHTML = `<div class="auth-heading"><span>PROFILE</span><h2 id="auth-modal-title">Change password</h2></div><form class="auth-form" id="password-form"><label>Current password<input name="currentPassword" type="password" autocomplete="current-password" required></label><label>New password<input name="password" type="password" autocomplete="new-password" minlength="8" maxlength="128" required></label><label>Confirm new password<input name="passwordConfirmation" type="password" autocomplete="new-password" minlength="8" maxlength="128" required></label><p class="auth-error" id="auth-error"></p><button class="auth-primary" type="submit">Change password</button><button class="auth-switch" type="button" data-auth-view="menu">Back to profile</button></form>`;
  } else {
    content.innerHTML = `<div class="auth-heading"><span>PROFILE</span><h2 id="auth-modal-title">${esc(currentUser.name)}</h2><p>${esc(currentUser.email)}</p></div><div class="auth-actions"><button class="auth-secondary" type="button" data-auth-view="password">Change password</button><button class="auth-secondary" type="button" data-auth-view="name">Edit name</button><button class="auth-danger" id="signout-button" type="button">Sign out</button></div>`;
  }
}

async function readAuthResponse(response) {
  const data = await response.json().catch(() => ({ error: 'The server returned an invalid response' }));
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

async function loadCurrentUser() {
  try {
    const response = await fetch('/api/auth/me');
    if (!response.ok) { currentUser = null; }
    else { const data = await response.json(); currentUser = data.user || null; }
  } catch {
    currentUser = null;
  }
  updateProfileUI();
}

function openFeedback() {
  const emailInput = $('#feedback-email');
  emailInput.value = currentUser?.email || '';
  emailInput.readOnly = Boolean(currentUser);
  $('#feedback-error').textContent = '';
  $('#feedback-backdrop').hidden = false;
  setTimeout(() => (currentUser ? $('#feedback-form textarea') : emailInput)?.focus(), 0);
}

function closeFeedback() {
  $('#feedback-backdrop').hidden = true;
  $('#feedback-form').reset();
  $('#feedback-error').textContent = '';
}

$('#profile-button').addEventListener('click', () => openAuth('menu'));
$('#feedback-button').addEventListener('click', openFeedback);
$('#feedback-close').addEventListener('click', closeFeedback);
$('#auth-close').addEventListener('click', closeAuth);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('#export-backdrop').hidden) closeExportConfirm();
  if (event.key === 'Escape' && !$('#metric-help-backdrop').hidden) closeMetricHelp();
});
$('#auth-modal-content').addEventListener('click', (event) => {
  const viewButton = event.target.closest('[data-auth-view]');
  if (viewButton) openAuth(viewButton.dataset.authView);
  if (event.target.id === 'signout-button') {
    void (async () => {
      try {
        const response = await fetch('/api/auth/signout', { method: 'POST' });
        await readAuthResponse(response);
        currentUser = null;
        updateProfileUI();
        closeAuth();
        showToast('Signed out.');
      } catch (error) {
        showToast(error.message);
      }
    })();
  }
});

$('#auth-modal-content').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.target;
  const errorNode = form.querySelector('#auth-error');
  const button = form.querySelector('[type="submit"]');
  const formData = Object.fromEntries(new FormData(form));
  errorNode.textContent = '';
  button.disabled = true;
  let endpoint;
  let method = 'POST';
  if (form.id === 'signup-form') endpoint = '/api/auth/signup';
  if (form.id === 'signin-form') endpoint = '/api/auth/signin';
  if (form.id === 'name-form') { endpoint = '/api/auth/profile'; method = 'PUT'; }
  if (form.id === 'password-form') { endpoint = '/api/auth/password'; method = 'PUT'; }
  void (async () => {
    try {
      const response = await fetch(endpoint, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData)
      });
      const data = await readAuthResponse(response);
      if (form.id === 'signup-form') {
        closeAuth();
        showToast(data.message);
      } else if (form.id === 'signin-form') {
        currentUser = data.user;
        updateProfileUI();
        closeAuth();
        showToast(`Welcome, ${currentUser.name}.`);
      } else {
        currentUser = data.user;
        updateProfileUI();
        authView = 'menu';
        renderAuthModal();
        showToast(form.id === 'name-form' ? 'Name updated.' : 'Password changed.');
      }
    } catch (error) {
      errorNode.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  })();
});

$('#feedback-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.target;
  const errorNode = $('#feedback-error');
  const button = form.querySelector('[type="submit"]');
  const formData = Object.fromEntries(new FormData(form));
  errorNode.textContent = '';
  button.disabled = true;
  void (async () => {
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData)
      });
      const data = await readAuthResponse(response);
      closeFeedback();
      showToast(data.message || 'Feedback sent.');
    } catch (error) {
      errorNode.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  })();
});

$('#metrics').addEventListener('click', (event) => {
  const button = event.target.closest('[data-metric-help]');
  if (button) openMetricHelp(button.dataset.metricHelp);
});
$('#metric-help-close').addEventListener('click', closeMetricHelp);
$('#metric-help-backdrop').addEventListener('click', (event) => {
  if (event.target === $('#metric-help-backdrop')) closeMetricHelp();
});

$('#region-filter').addEventListener('change', () => {
  eventPage = 1;
  showAllEvents = false;
  $('#region-list').dataset.selected = $('#region-filter').value === 'Global' ? '' : $('#region-filter').value;
  renderMetrics();
  renderEvents();
  renderRegions();
  void loadHypeHistory();
  void loadCampaignWindows();
});
$('#sport-filter').addEventListener('change', () => { eventPage = 1; showAllEvents = false; renderMetrics(); renderEvents(); void loadHypeHistory(); void loadCampaignWindows(); });
$('#period-filter').addEventListener('change', () => {
  eventPage = 1;
  showAllEvents = false;
  renderMetrics();
  renderEvents();
  void loadHypeHistory();
  void loadCampaignWindows();
});
$('#chart-days').addEventListener('change', () => { void loadHypeHistory(); });
$('#event-search').addEventListener('input', () => { eventPage = 1; showAllEvents = false; renderEvents(); });
$('#league-filter').addEventListener('change', () => { eventPage = 1; showAllEvents = false; renderMetrics(); renderEvents(); renderRegions(); void loadHypeHistory(); void loadCampaignWindows(); });
document.querySelectorAll('.table-tab').forEach((tab) => tab.addEventListener('click', () => {
  document.querySelectorAll('.table-tab').forEach((item) => item.classList.remove('active'));
  tab.classList.add('active'); activeTab = tab.dataset.tab; eventPage = 1; showAllEvents = false; renderEvents();
}));
$('#reset-filters').addEventListener('click', () => {
  $('#region-filter').value='Global'; $('#sport-filter').value='All sports'; $('#period-filter').value='30d'; $('#event-search').value=''; $('#league-filter').value='';
  $('#region-list').dataset.selected='';
  document.querySelectorAll('.table-tab').forEach((tab)=>tab.classList.toggle('active',tab.dataset.tab==='All fixtures'));
  activeTab='All fixtures'; eventPage=1; showAllEvents=false; render(); void loadHypeHistory(); void loadCampaignWindows(); showToast('Filters reset to the global next 30-day view.');
});
function closeExportConfirm() {
  $('#export-backdrop').hidden = true;
}

function exportEventReport() {
  const sport = $('#sport-filter').value;
  const region = $('#region-filter').value;
  const league = $('#league-filter').value;
  const period = $('#period-filter').value;
  const query = $('#event-search').value.trim().toLowerCase();
  let events = calendarEvents ? [...calendarEvents] : [];
  if (region !== 'Global') events = events.filter((event) => event.countryCode === region);
  if (sport !== 'All sports') events = events.filter((event) => event.sport === sport || (sport === 'Football' && event.sport === 'Soccer'));
  if (league) events = events.filter((event) => event.league === league);
  events = applyTimeWindow(events, period);
  if (activeTab === 'Next 7 days') {
    const weekEnd = Date.now() + 7 * 86_400_000;
    events = events.filter((event) => {
      const start = new Date(event.startAt).getTime();
      return Number.isFinite(start) && start >= Date.now() && start <= weekEnd;
    });
  }
  if (query) events = events.filter((event) => `${event.eventName} ${event.league} ${event.country} ${event.sport} ${event.homeTeam} ${event.awayTeam}`.toLowerCase().includes(query));

  const newsByEvent = new Map((newsSignals || []).map((signal) => [signal.eventSourceId, signal]));
  const oddsByEvent = new Map((oddsMovements || []).map((movement) => [movement.calendarEventSourceId, movement]));
  const hypeByEvent = new Map((hypeScores || []).map((item) => [item.sourceEventId, item]));
  const rows = [[
    'Event','Sport','League','GEO','GEO code','Start (UTC)','Status','News 24h','Odds movement','Odds outcome','Hype 1/100','Hype coverage','Weekend','Holidays'
  ], ...events.map((event) => {
    const start = new Date(event.startAt);
    const news = newsByEvent.get(event.sourceEventId);
    const odds = oddsByEvent.get(event.sourceEventId)?.strongestMove;
    const hype = hypeByEvent.get(event.sourceEventId);
    const localDate = event.localDate || (Number.isNaN(start.getTime()) ? '' : start.toISOString().slice(0, 10));
    const markers = event.calendarMarkers || { weekend:false, holidays:[] };
    const holidays = (markers.holidays || []).map((holiday) => holiday.name).join('; ');
    return [
      event.eventName || 'Fixture',
      event.sport || '',
      event.league || '',
      event.country || '',
      event.countryCode || '',
      Number.isNaN(start.getTime()) ? '' : start.toISOString(),
      getFixtureStatus(event),
      news?.articleCount ?? '',
      odds ? Number(odds.medianChangePercent).toFixed(2) : '',
      odds?.outcome || '',
      hype?.score ?? '',
      hype ? `${hype.coverage.available}/${hype.coverage.total}` : '',
      markers.weekend ? 'Yes' : 'No',
      holidays
    ];
  })];
  const csv = rows.map((row)=>row.map((cell)=>`"${String(cell).replaceAll('"','""')}"`).join(',')).join('\n');
  const link=document.createElement('a'); link.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'})); link.download='arenascope-event-radar.csv'; link.click(); URL.revokeObjectURL(link.href);
  closeExportConfirm();
  showToast('Event report downloaded as CSV.');
}

$('#export-button').addEventListener('click', () => { $('#export-backdrop').hidden = false; setTimeout(() => $('#export-confirm').focus(), 0); });
$('#export-close').addEventListener('click', closeExportConfirm);
$('#export-cancel').addEventListener('click', closeExportConfirm);
$('#export-confirm').addEventListener('click', exportEventReport);
$('#export-backdrop').addEventListener('click', (event) => { if (event.target === $('#export-backdrop')) closeExportConfirm(); });
$('#all-events').addEventListener('click',() => { void loadCalendar(); void loadNewsSignals(); void loadOddsMovements(); void loadHypeIndex(); void loadHypeHistory(); void loadCampaignWindows(); });
document.addEventListener('click', (event) => {
  const leagueButton = event.target.closest('[data-league]');
  if (leagueButton && leagueButton.dataset.league) {
    const leagueSelect = $('#league-filter');
    leagueSelect.value = leagueButton.dataset.league;
    eventPage = 1;
    showAllEvents = false;
    renderMetrics();
    renderEvents();
    renderRegions();
    void loadHypeHistory();
  }
  if (event.target.id === 'event-page-prev' && eventPage > 1) {
    eventPage -= 1;
    renderEvents();
  }
  if (event.target.id === 'event-page-next') {
    eventPage += 1;
    renderEvents();
  }
  if (event.target.id === 'event-show-all') {
    showAllEvents = !showAllEvents;
    eventPage = 1;
    renderEvents();
  }
});
$('#region-list').addEventListener('click',(event)=>{
  const chip=event.target.closest('[data-country-code]');
  if(chip) selectCountry(chip.dataset.countryCode);
});
$('#world-map').addEventListener('click',(event)=>{
  const country=event.target.closest('[data-code]');
  if(country) selectCountry(country.dataset.code);
});
$('#world-map').addEventListener('keydown',(event)=>{
  const country=event.target.closest('[data-code]');
  if(country && (event.key==='Enter' || event.key===' ')) { event.preventDefault(); selectCountry(country.dataset.code); }
});
function selectCountry(code) {
  const regionFilter=$('#region-filter');
  const selected = $('#region-list').dataset.selected;
  if (code === 'Global' || (code && selected === code)) {
    regionFilter.value='Global';
    $('#region-list').dataset.selected='';
    renderRegions();
    renderEvents();
    renderMetrics();
    void loadHypeHistory();
    void loadCampaignWindows();
    showToast('GEO filter reset. Showing all countries.');
    return;
  }
  const fixtures=calendarEvents?.filter((event)=>event.countryCode===code) || [];
  const name=fixtures[0]?.country || code;
  if(!fixtures.length) return;
  $('#region-list').dataset.selected=code;
  if ([...regionFilter.options].some((option)=>option.value===code)) regionFilter.value=code;
  renderRegions();
  renderEvents();
  renderMetrics();
  void loadHypeHistory();
  void loadCampaignWindows();
  showToast(`${name}: ${fixtures.length} upcoming fixture${fixtures.length === 1 ? '' : 's'} in the calendar.`);
}
const regionViewButton = $('#region-view');
if (regionViewButton) {
  regionViewButton.addEventListener('click',()=>showToast('Select a highlighted GEO to inspect its competition status.'));
}
document.querySelectorAll('.nav-item').forEach((item)=>item.addEventListener('click',()=>{
  document.querySelectorAll('.nav-item').forEach((nav)=>nav.classList.remove('active')); item.classList.add('active');
}));

render();
setInterval(() => updateDashboardTimestamp(), 60_000);
void loadCurrentUser();
fetch('/api/snapshot').then((response)=>{if(!response.ok) throw new Error('Snapshot unavailable'); return response.json();}).then((data)=>{if(data.metrics?.length) { snapshot=data; render(); } }).catch(()=>showToast('Showing cached demo data.'));

async function bootstrapRealData(attempt = 0) {
  await Promise.all([
    loadCalendar(),
    loadNewsSignals(),
    loadContextSignals(),
    loadOddsMovements(),
    loadHypeIndex(),
    loadHypeHistory(),
    loadCampaignWindows()
  ]);

  if (attempt < 30) {
    try {
      const response = await fetch('/api/health');
      if (response.ok) {
        const health = await response.json();
        if (health.database === 'connecting' || health.database === 'disconnected') {
          setTimeout(() => { void bootstrapRealData(attempt + 1); }, 1000);
        }
      }
    } catch {
      setTimeout(() => { void bootstrapRealData(attempt + 1); }, 1000);
    }
  }
}

void bootstrapRealData();
