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
  const regionFactor = region === 'Global' ? 1 : ({Europe:.94,'North America':.91,'United Kingdom':.88}[region] || .86);
  const sportFactor = sport === 'All sports' ? 1 : ({Football:1.04,Basketball:.96,Tennis:.91,'Ice hockey':.84}[sport] || 1);
  const periodFactor = period === '24h' ? 1 : period === '7d' ? .93 : .88;
  const factor = regionFactor * sportFactor * periodFactor;
  $('#metrics').innerHTML = snapshot.metrics.map((metric, index) => {
    const calendarMetric = metric.unit === 'events' && calendarEvents !== null;
    const label = calendarMetric ? 'Upcoming fixtures' : metric.label;
    const value = metric.unit === 'events' ? (calendarMetric ? calendarEvents.length : Math.max(1, Math.round(metric.value * (regionFactor * sportFactor)))) : (metric.value * factor).toFixed(1);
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
  const regions = calendarEvents === null ? snapshot.regions : [...new Map(calendarEvents.filter((event) => event.countryCode).map((event) => [event.countryCode, { code:event.countryCode, name:event.country || event.countryCode, status:event.status === 'live' ? 'live' : 'upcoming' }])).values()];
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
  const query = $('#event-search').value.trim().toLowerCase();
  const demoEvents = snapshot.events.map((event) => ({ eventName:event.event, sport:event.sport, league:event.competition, country:event.region, startAt:`${new Date().toISOString().slice(0,10)}T${event.time}:00Z`, status:event.status === 'LIVE' ? 'live' : 'scheduled' }));
  let events = calendarEvents ?? demoEvents;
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

async function loadCalendar() {
  calendarSource = 'loading';
  try {
    const response = await fetch('/api/events?limit=100');
    if (!response.ok) throw new Error('Calendar unavailable');
    const data = await response.json();
    calendarEvents = data.events || [];
    calendarSource = data.source || 'unknown';
    $('#calendar-source').textContent = `${calendarSource === 'mongodb' ? 'TheSportsDB' : 'Calendar'} · ${data.updatedAt ? `updated ${new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'UTC'}).format(new Date(data.updatedAt))} UTC` : calendarSource}`;
    renderLeagueOptions(); renderEvents(); renderRegions(); renderMetrics();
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

$('#region-filter').addEventListener('change', () => { renderMetrics(); void loadHypeHistory(); });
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
  document.querySelectorAll('.table-tab').forEach((tab)=>tab.classList.toggle('active',tab.dataset.tab==='All fixtures'));
  activeTab='All fixtures'; render(); void loadHypeHistory(); showToast('Filters reset to the global 24-hour view.');
});
$('#export-button').addEventListener('click', () => {
  const rows = [['Event','Sport','Region','Start (UTC)','Attention index','Momentum','Status'], ...snapshot.events.map((event)=>[event.event,event.sport,event.region,event.time,event.attention,event.change,event.status])];
  const csv = rows.map((row)=>row.map((cell)=>`"${String(cell).replaceAll('"','""')}"`).join(',')).join('\n');
  const link=document.createElement('a'); link.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'})); link.download='arenascope-event-radar.csv'; link.click(); URL.revokeObjectURL(link.href); showToast('Event report downloaded as CSV.');
});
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
  renderRegions();
  showToast(calendarEvents === null ? `${name}: ${country.status === 'upcoming' ? 'upcoming' : 'live'} competitions · attention ${country.value}/100.` : `${name}: ${fixtures.length} upcoming fixture${fixtures.length === 1 ? '' : 's'} in the calendar.`);
}
$('#region-view').addEventListener('click',()=>showToast('Select a highlighted GEO to inspect its competition status.'));
document.querySelectorAll('.nav-item').forEach((item)=>item.addEventListener('click',()=>{
  document.querySelectorAll('.nav-item').forEach((nav)=>nav.classList.remove('active')); item.classList.add('active');
}));
$('#current-date').textContent = new Intl.DateTimeFormat('en-GB',{weekday:'long',day:'2-digit',month:'long',year:'numeric'}).format(new Date()).toUpperCase();

render();
loadCalendar();
loadNewsSignals();
loadOddsMovements();
loadHypeIndex();
loadHypeHistory();
fetch('/api/snapshot').then((response)=>{if(!response.ok) throw new Error('Snapshot unavailable'); return response.json();}).then((data)=>{if(data.metrics?.length) { snapshot=data; render(); const badge=$('.live-state'); badge.innerHTML=`<i></i> ${data.source==='mongodb'?'MONGODB':'DEMO DATA'}`; } }).catch(()=>showToast('Showing cached demo data.'));
