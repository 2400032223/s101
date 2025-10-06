const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

async function fetchJSON(url, opts = {}) {
  const res = await fetch(url, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || res.statusText);
  }
  return res.json();
}

function renderRecommendation(rec) {
  const cost = rec.costMin || rec.costMax ? `₹${(rec.costMin||0).toLocaleString()} - ₹${(rec.costMax||0).toLocaleString()}` : '₹N/A';
  const impact = `Impact: ${rec.impactScore || 0}/10`;
  const effort = `Effort: ${rec.effortLevel || 'medium'}`;
  const tags = (rec.tags || []).map(t => `<span class="badge">${t}</span>`).join(' ');
  const reasons = (rec.reasons || []).map(r => `<span class="badge">${r}</span>`).join(' ');
  return `<div class="item">
    <h4>${rec.title}</h4>
    <div class="meta">${rec.category || 'general'} • ${cost} • ${impact} • ${effort}</div>
    <p>${rec.description || ''}</p>
    <div>${tags} ${reasons}</div>
  </div>`;
}

async function loadIdeas() {
  const q = encodeURIComponent($('#searchInput').value || '');
  const category = encodeURIComponent($('#filterCategory').value || '');
  const propertyType = encodeURIComponent($('#filterPropertyType').value || '');
  const budget = encodeURIComponent($('#filterBudget').value || '');
  const url = `/api/recommendations?q=${q}&category=${category}&propertyType=${propertyType}&budget=${budget}`;
  try {
    const list = await fetchJSON(url);
    $('#ideasList').innerHTML = list.map(renderRecommendation).join('');
  } catch (err) {
    $('#ideasList').innerHTML = `<div class="muted">Failed to load: ${err.message}</div>`;
  }
}

async function getPersonalized(e) {
  e?.preventDefault();
  const form = $('#personalForm');
  const data = Object.fromEntries(new FormData(form).entries());
  // normalize booleans and numbers
  ['carpetArea','bedrooms','bathrooms','buildingAgeYears'].forEach(k => { if (data[k] !== '') data[k] = Number(data[k]); });
  if (data.hasNaturalLight !== '') data.hasNaturalLight = data.hasNaturalLight === 'true';
  if (data.hasBalcony !== '') data.hasBalcony = data.hasBalcony === 'true';
  try {
    const res = await fetchJSON('/api/recommendations/personalized', { method: 'POST', body: JSON.stringify(data) });
    const list = res.recommendations || [];
    $('#personalizedList').innerHTML = list.map(renderRecommendation).join('');
  } catch (err) {
    $('#personalizedList').innerHTML = `<div class="muted">Failed: ${err.message}</div>`;
  }
}

async function submitProperty(e) {
  e.preventDefault();
  const form = $('#submitPropertyForm');
  const data = Object.fromEntries(new FormData(form).entries());
  ['carpetArea','bedrooms','bathrooms'].forEach(k => { if (data[k] !== '') data[k] = Number(data[k]); });
  try {
    const saved = await fetchJSON('/api/properties', { method: 'POST', body: JSON.stringify(data) });
    $('#submitMsg').textContent = `Submitted with id ${saved.id}`;
    form.reset();
  } catch (err) {
    $('#submitMsg').textContent = `Failed: ${err.message}`;
  }
}

async function adminLoadProps() {
  const token = $('#adminToken').value.trim();
  try {
    const list = await fetchJSON('/api/properties', { headers: { 'x-admin-token': token } });
    $('#propertiesList').innerHTML = list.map(p => `<div class="item">
      <div class="meta">${p.city || ''}, ${p.locality || ''} • ${p.propertyType || ''} • ${p.carpetArea || 0} sq ft • ${p.bedrooms || 0} BR / ${p.bathrooms || 0} BA</div>
      <div class="meta">${new Date(p.createdAt).toLocaleString()}</div>
    </div>`).join('');
  } catch (err) {
    $('#propertiesList').innerHTML = `<div class="muted">Failed: ${err.message}</div>`;
  }
}

async function adminSaveRec(e) {
  e.preventDefault();
  const token = $('#adminToken').value.trim();
  const form = $('#adminRecForm');
  const payload = Object.fromEntries(new FormData(form).entries());
  if (payload.costMin !== '') payload.costMin = Number(payload.costMin);
  if (payload.costMax !== '') payload.costMax = Number(payload.costMax);
  if (payload.impactScore !== '') payload.impactScore = Number(payload.impactScore);
  try {
    const rec = await fetchJSON('/api/recommendations', { method: 'POST', headers: { 'x-admin-token': token }, body: JSON.stringify(payload) });
    $('#adminMsg').textContent = `Saved: ${rec.id}`;
    form.reset();
    await loadIdeas();
    await adminLoadAllRecs();
  } catch (err) {
    $('#adminMsg').textContent = `Failed: ${err.message}`;
  }
}

async function adminLoadAllRecs() {
  try {
    const list = await fetchJSON('/api/recommendations');
    $('#adminRecs').innerHTML = list.map(r => `<div class="item">
      <div class="meta">${r.id}</div>
      <h4>${r.title}</h4>
      <div>${(r.tags||[]).map(t=>`<span class=badge>${t}</span>`).join(' ')}</div>
    </div>`).join('');
  } catch (err) {
    $('#adminRecs').innerHTML = `<div class="muted">Failed: ${err.message}</div>`;
  }
}

$('#btnSearch').addEventListener('click', loadIdeas);
$('#personalForm').addEventListener('submit', getPersonalized);
$('#submitPropertyForm').addEventListener('submit', submitProperty);
$('#btnLoadProps').addEventListener('click', adminLoadProps);
$('#adminRecForm').addEventListener('submit', adminSaveRec);

// initial
loadIdeas();
adminLoadAllRecs();
