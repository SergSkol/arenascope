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
  sources:[{name:'News coverage',provider:'GDELT',state:'Operational',tone:'good',ago:'2 min ago'},{name:'Audience interest',provider:'Wikipedia',state:'Operational',tone:'good',ago:'18 min ago'},{name:'Event schedule',provider:'Sports data',state:'Delayed',tone:'warn',ago:'42 min ago'},{name:'Odds movement',provider:'Open odds',state:'Operational',tone:'good',ago:'5 min ago'}]
};

let snapshot = fallbackSnapshot;
let calendarEvents = null;
let calendarSource = 'loading';
let newsSignals = null;
let newsSignalSource = 'loading';
let oddsMovements = [];
let oddsMovementSource = 'loading';
let hypeScores = [];
let hypeIndexSource = 'loading';
let hypeHistory = [];
let hypeHistorySource = 'loading';
let activeTab = 'All fixtures';
let toastTimer;
let currentUser = null;
let authView = 'menu';
let dashboardUpdatedAt = null;
const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

function renderSparkline(values, color) {
  const width = 66, height = 25, max = Math.max(...values), min = Math.min(...values);
  const points = values.map((value, index) => `${(index / (values.length - 1) * width).toFixed(1)},${(height - 2 - (value - min) / (max - min || 1) * (height - 6)).toFixed(1)}`).join(' ');
  return `<svg class="sparkline" viewBox="0 0 ${width} ${height}" aria-hidden="true"><polyline points="${points}" fill="none" stroke="${color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function renderMetrics() {
  const region = $('#region-filter').value;
  const sport = $('#sport-filter').value;
  const period = $('#period-filter').value;
  const regionFactor = region === 'Global' ? 1 : ({GB:.88,DE:.94,ES:.92,US:.91}[region] || .86);
  const sportFactor = sport === 'All sports' ? 1 : ({Football:1.04,Basketball:.96,Tennis:.91,'Ice hockey':.84}[sport] || 1);
  const periodFactor = period === '24h' ? 1 : period === '7d' ? .93 : .88;
  const factor = regionFactor * sportFactor * periodFactor;
  $('#metrics').innerHTML = snapshot.metrics.map((metric, index) => {
    const calendarMetric = metric.unit === 'events' && calendarEvents !== null;
    const label = calendarMetric ? 'Upcoming fixtures' : metric.label;
    const filteredCalendarEvents = calendarMetric
      ? calendarEvents.filter((event) => region === 'Global' || event.countryCode === region)
      : calendarEvents;
    const value = metric.unit === 'events' ? (calendarMetric ? filteredCalendarEvents.length : Math.max(1, Math.round(metric.value * (regionFactor * sportFactor)))) : (metric.value * factor).toFixed(1);
    const isDown = metric.change < 0;
    const caption = calendarMetric ? 'TheSportsDB schedule' : ['vs. 7-day baseline','news volume · 24h','market movement · 24h','across tracked sports'][index];
    const sparkColor = isDown ? '#cf4545' : index === 1 ? '#e58a42' : '#377db6';
    const change = calendarMetric ? `<span class="metric-change ${calendarSource==='mongodb'?'':'down'}">${calendarSource==='mongodb'?'SYNCED':'OFFLINE'}</span>` : `<span class="metric-change ${isDown?'down':''}">${isDown?'↘':'↗'} ${Math.abs(metric.change).toFixed(1)}%</span>`;
    const spark = calendarMetric ? '' : renderSparkline(metric.series, sparkColor);
    return `<article class="metric-card"><div class="metric-top"><span class="metric-label">${esc(label)}</span><span class="metric-info" title="Aggregated public signal index">i</span></div><div class="metric-bottom"><span class="metric-value">${value}<small>${metric.unit === 'index' ? '/ 100' : ''}</small></span>${change}</div><div class="metric-caption"><span>${caption}</span>${spark}</div></article>`;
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
  const regions = calendarEvents === null ? snapshot.regions : [...new Map(calendarEvents.filter((event) => event.countryCode && (regionFilter === 'Global' || event.countryCode === regionFilter)).map((event) => [event.countryCode, { code:event.countryCode, name:event.country || event.countryCode, status:event.status === 'live' ? 'live' : 'upcoming' }])).values()];
  $('#region-list').innerHTML = regions.length ? regions.map((region) => `<button class="country-chip ${region.status === 'upcoming' ? 'upcoming' : ''} ${selected === region.code ? 'selected' : ''}" data-country-code="${esc(region.code)}" type="button"><i></i>${esc(region.name)}<span>${region.status === 'upcoming' ? 'Upcoming' : 'Live'}</span></button>`).join('') : '<span class="map-empty">No GEOs in the current fixture feed.</span>';
  $('#map-country-count').textContent = regions.length;
  document.querySelectorAll('.map-country').forEach((country) => {
    const region = regions.find((item) => item.code === country.dataset.code);
    country.style.display = calendarEvents !== null && !region ? 'none' : '';
    if (region) country.classList.toggle('upcoming', region.status !== 'live');
    country.classList.toggle('selected', country.dataset.code === selected);
  });
}


function renderEvents() {
  const sport = $('#sport-filter').value;
  const region = $('#region-filter').value;
  const query = $('#event-search').value.trim().toLowerCase();
  const demoEvents = snapshot.events.map((event) => ({ eventName:event.event, sport:event.sport, league:event.competition, country:event.region, startAt:`${new Date().toISOString().slice(0,10)}T${event.time}:00Z`, status:event.status === 'LIVE' ? 'live' : 'scheduled' }));
  let events = calendarEvents ?? demoEvents;
  if (region !== 'Global') events = events.filter((event) => event.countryCode === region);
  if (sport !== 'All sports') events = events.filter((event) => event.sport === sport || (sport === 'Football' && event.sport === 'Soccer'));
  const league = $('#league-filter').value;
  if (league) events = events.filter((event) => event.league === league);
  if (activeTab === 'Next 7 days') events = events.filter((event) => new Date(event.startAt) <= Date.now() + 7 * 86_400_000);
  if (query) events = events.filter((event) => `${event.eventName} ${event.league} ${event.country} ${event.sport} ${event.homeTeam} ${event.awayTeam}`.toLowerCase().includes(query));
  const newsByEvent = new Map();
  for (const signal of newsSignals || []) {
    if (!newsByEvent.has(signal.eventSourceId)) newsByEvent.set(signal.eventSourceId, signal);
  }
  const oddsByEvent = new Map((oddsMovements || []).map((movement) => [movement.calendarEventSourceId, movement]));
  const hypeByEvent = new Map((hypeScores || []).map((item) => [item.sourceEventId, item]));
  const rows = events.map((event) => {
    const start = new Date(event.startAt);
    const startText = Number.isNaN(start.getTime()) ? '—' : new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'UTC'}).format(start);
    const status = (event.status || 'scheduled').toUpperCase();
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
    return `<tr><td><div class="event-cell"><span class="event-icon">${event.sport === 'Football' || event.sport === 'Soccer' ? '⚽' : '◉'}</span><span class="event-copy"><b>${esc(event.eventName || 'Fixture')}</b><span>${esc(event.homeTeam && event.awayTeam ? `${event.homeTeam} vs. ${event.awayTeam}` : event.league || '')}</span></span></div></td><td class="region-cell">${esc(event.sport || '—')}</td><td>${esc(event.league || '—')}</td><td class="region-cell">${esc(event.country || '—')}</td><td class="time-cell">${esc(startText)} <span>UTC</span></td><td class="calendar-marker-cell">${dayTags || '<span class="regular-day">Regular day</span>'}</td><td class="news-cell">${newsCell}</td><td class="odds-cell">${oddsCell}</td><td class="hype-cell">${hypeCell}</td><td><span class="event-status">${esc(status)}</span></td></tr>`;
  });
  $('#event-rows').innerHTML = rows.length ? rows.join('') : `<tr><td class="empty-row" colspan="10">${calendarSource === 'loading' ? 'Loading fixtures…' : 'No fixtures found. Run the calendar sync to load upcoming matches.'}</td></tr>`;
  $('#event-count').textContent = `${events.length} fixture${events.length === 1 ? '' : 's'} shown`;
  $('#all-event-count').textContent = calendarEvents === null ? '—' : calendarEvents.length;
  $('#week-event-count').textContent = calendarEvents === null ? '—' : calendarEvents.filter((event) => new Date(event.startAt) <= Date.now() + 7 * 86_400_000).length;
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
    updateDashboardTimestamp(data.updatedAt);
  } catch {
    newsSignals = [];
    newsSignalSource = 'unavailable';
  }
  renderEvents();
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
    updateDashboardTimestamp(data.updatedAt);
  } catch {
    oddsMovements = [];
    oddsMovementSource = 'unavailable';
  }
  renderEvents();
  renderSources();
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
}

async function loadHypeHistory() {
  hypeHistorySource = 'loading';
  renderChart();
  try {
    const params = new URLSearchParams({ days: $('#chart-days').value, region: $('#region-filter').value });
    if ($('#sport-filter').value !== 'All sports') params.set('sport', $('#sport-filter').value);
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
}

function renderSources() {
  const sources = snapshot.sources.map((source) => {
    if (source.provider === 'Wikipedia') {
      const latest = hypeScores.map((item) => item.components?.wikipedia?.updatedAt).filter(Boolean).sort((a,b) => new Date(b) - new Date(a))[0];
      const available = hypeIndexSource === 'mongodb' && Boolean(latest);
      return { ...source, state: available ? 'Operational' : hypeIndexSource === 'loading' ? 'Checking' : 'No recent data', tone: available ? 'good' : 'warn', ago: latest ? `updated ${new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'UTC'}).format(new Date(latest))} UTC` : 'waiting for sync' };
    }
    if (source.provider === 'Open odds') {
      const latest = [...oddsMovements].sort((a,b) => new Date(b.snapshotAt) - new Date(a.snapshotAt))[0];
      const available = oddsMovementSource === 'mongodb' && Boolean(latest);
      return { ...source, state: available ? 'Operational' : oddsMovementSource === 'loading' ? 'Checking' : 'No recent data', tone: available ? 'good' : 'warn', ago: latest ? `updated ${new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'UTC'}).format(new Date(latest.snapshotAt))} UTC` : 'waiting for sync' };
    }
    if (source.provider !== 'GDELT') return source;
    const latest = [...(newsSignals || [])].sort((a,b) => new Date(b.fetchedAt) - new Date(a.fetchedAt))[0];
    const available = newsSignalSource === 'mongodb' && Boolean(latest);
    return { ...source, state: available ? 'Operational' : newsSignalSource === 'loading' ? 'Checking' : 'No recent data', tone: available ? 'good' : 'warn', ago: latest ? `updated ${new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'UTC'}).format(new Date(latest.fetchedAt))} UTC` : 'waiting for sync' };
  });
  $('#source-list').innerHTML = sources.map((source,index) => `<div class="source-row"><span class="source-icon">${['N','A','E','O'][index]}</span><span class="source-copy"><b>${esc(source.name)}</b><small>${esc(source.provider)}</small></span><span class="source-state"><b class="${source.tone==='warn'?'warn':''}">${esc(source.state)}</b><small>${esc(source.ago)}</small></span></div>`).join('');
  $('#source-health-count').textContent = `${sources.filter((source) => source.state === 'Operational').length} / ${sources.length} live`;
}

function render() { renderMetrics(); renderChart(); renderRegions(); renderEvents(); renderSources(); }
function showToast(message) { const toast=$('#toast'); toast.textContent=message; toast.classList.add('show'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>toast.classList.remove('show'),2800); }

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
$('#feedback-backdrop').addEventListener('click', (event) => {
  if (event.target === $('#feedback-backdrop')) closeFeedback();
});
$('#auth-close').addEventListener('click', closeAuth);
$('#auth-backdrop').addEventListener('click', (event) => {
  if (event.target === $('#auth-backdrop')) closeAuth();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('#auth-backdrop').hidden) closeAuth();
  if (event.key === 'Escape' && !$('#feedback-backdrop').hidden) closeFeedback();
  if (event.key === 'Escape' && !$('#export-backdrop').hidden) closeExportConfirm();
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

$('#region-filter').addEventListener('change', () => {
  $('#region-list').dataset.selected = $('#region-filter').value === 'Global' ? '' : $('#region-filter').value;
  renderMetrics();
  renderEvents();
  renderRegions();
  void loadHypeHistory();
});
$('#sport-filter').addEventListener('change', () => { renderMetrics(); renderEvents(); void loadHypeHistory(); });
$('#period-filter').addEventListener('change', renderMetrics);
$('#chart-days').addEventListener('change', () => { void loadHypeHistory(); });
$('#event-search').addEventListener('input', renderEvents);
$('#league-filter').addEventListener('change', renderEvents);
document.querySelectorAll('.table-tab').forEach((tab) => tab.addEventListener('click', () => {
  document.querySelectorAll('.table-tab').forEach((item) => item.classList.remove('active'));
  tab.classList.add('active'); activeTab = tab.dataset.tab; renderEvents();
}));
$('#reset-filters').addEventListener('click', () => {
  $('#region-filter').value='Global'; $('#sport-filter').value='All sports'; $('#period-filter').value='24h'; $('#event-search').value=''; $('#league-filter').value='';
  $('#region-list').dataset.selected='';
  document.querySelectorAll('.table-tab').forEach((tab)=>tab.classList.toggle('active',tab.dataset.tab==='All fixtures'));
  activeTab='All fixtures'; render(); void loadHypeHistory(); showToast('Filters reset to the global 24-hour view.');
});
function closeExportConfirm() {
  $('#export-backdrop').hidden = true;
}

function exportEventReport() {
  const sport = $('#sport-filter').value;
  const region = $('#region-filter').value;
  const league = $('#league-filter').value;
  const query = $('#event-search').value.trim().toLowerCase();
  let events = calendarEvents ? [...calendarEvents] : [];
  if (region !== 'Global') events = events.filter((event) => event.countryCode === region);
  if (sport !== 'All sports') events = events.filter((event) => event.sport === sport || (sport === 'Football' && event.sport === 'Soccer'));
  if (league) events = events.filter((event) => event.league === league);
  if (activeTab === 'Next 7 days') events = events.filter((event) => new Date(event.startAt) <= Date.now() + 7 * 86_400_000);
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
      event.status || 'scheduled',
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
$('#all-events').addEventListener('click',() => { void loadCalendar(); void loadNewsSignals(); void loadOddsMovements(); void loadHypeIndex(); void loadHypeHistory(); });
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
  const country=snapshot.regions.find((region)=>region.code===code);
  const fixtures=calendarEvents?.filter((event)=>event.countryCode===code) || [];
  const name=fixtures[0]?.country || country?.name || code;
  if(!country && !fixtures.length) return;
  $('#region-list').dataset.selected=code;
  const regionFilter=$('#region-filter');
  if ([...regionFilter.options].some((option)=>option.value===code)) regionFilter.value=code;
  renderRegions();
  renderEvents();
  renderMetrics();
  void loadHypeHistory();
  showToast(calendarEvents === null ? `${name}: ${country.status === 'upcoming' ? 'upcoming' : 'live'} competitions · attention ${country.value}/100.` : `${name}: ${fixtures.length} upcoming fixture${fixtures.length === 1 ? '' : 's'} in the calendar.`);
}
$('#region-view').addEventListener('click',()=>showToast('Select a highlighted GEO to inspect its competition status.'));
document.querySelectorAll('.nav-item').forEach((item)=>item.addEventListener('click',()=>{
  document.querySelectorAll('.nav-item').forEach((nav)=>nav.classList.remove('active')); item.classList.add('active');
}));

render();
setInterval(() => updateDashboardTimestamp(), 60_000);
void loadCurrentUser();
fetch('/api/snapshot').then((response)=>{if(!response.ok) throw new Error('Snapshot unavailable'); return response.json();}).then((data)=>{if(data.metrics?.length) { snapshot=data; render(); } }).catch(()=>showToast('Showing cached demo data.'));

async function bootstrapRealData(attempt = 0) {
  try {
    const response = await fetch('/api/health');
    if (response.ok) {
      const health = await response.json();
      if (health.database === 'connected' || health.database === 'not_configured') {
        await Promise.all([
          loadCalendar(),
          loadNewsSignals(),
          loadOddsMovements(),
          loadHypeIndex(),
          loadHypeHistory()
        ]);
        return;
      }
    }
  } catch {
  }
  if (attempt < 30) {
    setTimeout(() => { void bootstrapRealData(attempt + 1); }, 1000);
  } else {
    await Promise.all([
      loadCalendar(),
      loadNewsSignals(),
      loadOddsMovements(),
      loadHypeIndex(),
      loadHypeHistory()
    ]);
  }
}

void bootstrapRealData();
