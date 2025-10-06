const express = require('express');
const cors = require('cors');
const fs = require('fs').promises;
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'admin123';

const DATA_DIR = path.join(__dirname, 'data');
const RECOMMENDATIONS_FILE = path.join(DATA_DIR, 'recommendations.json');
const PROPERTIES_FILE = path.join(DATA_DIR, 'properties.json');

app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'frontend')));

// Utility helpers
async function ensureFile(filePath, defaultValue) {
  try {
    await fs.access(filePath);
  } catch (_) {
    const dir = path.dirname(filePath);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(defaultValue, null, 2));
  }
}

async function readJson(filePath) {
  await ensureFile(filePath, []);
  const raw = await fs.readFile(filePath, 'utf-8');
  try {
    return JSON.parse(raw || '[]');
  } catch (err) {
    console.error('Failed to parse JSON for', filePath, err);
    return [];
  }
}

async function writeJson(filePath, data) {
  await fs.writeFile(filePath, JSON.stringify(data, null, 2));
}

function generateId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function budgetBracketFromAmount(amount) {
  if (amount == null || Number.isNaN(Number(amount))) return null;
  const val = Number(amount);
  if (val <= 80000) return 'low';
  if (val <= 200000) return 'medium';
  return 'high';
}

function budgetBracketFromRec(rec) {
  const mid = ((rec.costMin || 0) + (rec.costMax || 0)) / 2;
  return budgetBracketFromAmount(mid) || 'medium';
}

function isBudgetCompatible(rec, desiredBracket) {
  if (!desiredBracket) return true;
  const recBracket = budgetBracketFromRec(rec);
  if (desiredBracket === recBracket) return true;
  // Allow near matches with a lower weighting (handled in scoring)
  return ['low', 'medium', 'high'].includes(recBracket);
}

function toArray(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val;
  return String(val)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function computePersonalizedScores(recommendations, details) {
  const propertyType = details.propertyType || null; // 'apartment' | 'independent' | 'villa'
  const carpetArea = Number(details.carpetArea) || null; // sq ft
  const bedrooms = Number(details.bedrooms) || null;
  const bathrooms = Number(details.bathrooms) || null;
  const buildingAgeYears = Number(details.buildingAgeYears) || null;
  const climate = details.climate || null; // 'humid' | 'hot' | 'dry' | 'cold' | 'monsoon' | 'temperate'
  const hasBalcony = Boolean(details.hasBalcony);
  const hasNaturalLight = details.hasNaturalLight === true || details.hasNaturalLight === 'true';
  const goal = details.goal || null; // 'sell' | 'rent' | 'enjoy'

  const desiredBudgetBracket = details.budget || budgetBracketFromAmount(details.budgetAmount);

  return recommendations
    .map((rec) => {
      let score = 0;
      const reasons = [];

      // Base impact
      score += Number(rec.impactScore || 5) * 1.2;

      // Budget fit
      const recBudget = budgetBracketFromRec(rec);
      if (!desiredBudgetBracket) {
        score += 0; // unknown budget
      } else if (recBudget === desiredBudgetBracket) {
        score += 15;
        reasons.push(`Fits your ${desiredBudgetBracket} budget`);
      } else if (
        (desiredBudgetBracket === 'medium' && recBudget === 'low') ||
        (desiredBudgetBracket === 'high' && recBudget !== 'high')
      ) {
        score += 6; // near fit
        reasons.push('Near your budget range');
      } else {
        score -= 5; // mismatch
      }

      // Property type suitability
      if (propertyType && Array.isArray(rec.propertyTypes) && rec.propertyTypes.length > 0) {
        if (rec.propertyTypes.includes(propertyType)) {
          score += 10;
          reasons.push(`Good for ${propertyType}`);
        } else {
          score -= 6;
        }
      }

      // Climate suitability
      if (climate && Array.isArray(rec.climateTags) && rec.climateTags.length > 0) {
        if (rec.climateTags.includes(climate)) {
          score += 8;
          reasons.push(`Suitable for ${climate} climate`);
        }
      }

      // Small space optimizations
      if (carpetArea && carpetArea <= 700 && rec.tags?.includes('small-space')) {
        score += 8;
        reasons.push('Optimized for small spaces');
      }

      // Natural light improvements
      if (hasNaturalLight === false && rec.tags?.includes('lighting')) {
        score += 7;
        reasons.push('Improves lighting in dim homes');
      }

      // Balcony specific
      if (hasBalcony && rec.tags?.includes('balcony')) {
        score += 7;
        reasons.push('Enhances balcony use');
      }

      // Older building maintenance
      if (buildingAgeYears && buildingAgeYears >= 10 && rec.tags?.includes('old-building')) {
        score += 10;
        reasons.push('Addresses age-related maintenance');
      }

      // Bathrooms context
      if (bathrooms && bathrooms >= 2 && rec.category === 'bathroom') {
        score += 4;
      }

      // Sale/rent goals
      if (goal === 'sell' && rec.tags?.includes('curb-appeal')) {
        score += 6;
        reasons.push('Improves first impressions for sale');
      }
      if (goal === 'rent' && rec.tags?.includes('low-maintenance')) {
        score += 5;
        reasons.push('Low maintenance for tenants');
      }

      // Effort consideration: prefer low/medium effort slightly
      if (rec.effortLevel === 'low') score += 4;
      if (rec.effortLevel === 'medium') score += 2;

      return { ...rec, score, reasons };
    })
    .sort((a, b) => b.score - a.score);
}

// Routes
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

app.get('/api/recommendations', async (req, res) => {
  const { q, category, propertyType, budget } = req.query;
  const desiredBudget = budget || null;
  let list = await readJson(RECOMMENDATIONS_FILE);

  if (q) {
    const query = String(q).toLowerCase();
    list = list.filter((r) =>
      (r.title || '').toLowerCase().includes(query) ||
      (r.description || '').toLowerCase().includes(query) ||
      (Array.isArray(r.tags) && r.tags.some((t) => t.toLowerCase().includes(query)))
    );
  }
  if (category) {
    list = list.filter((r) => String(r.category || '').toLowerCase() === String(category).toLowerCase());
  }
  if (propertyType) {
    list = list.filter((r) => !r.propertyTypes || r.propertyTypes.includes(propertyType));
  }
  if (desiredBudget) {
    list = list.filter((r) => isBudgetCompatible(r, desiredBudget));
  }

  res.json(list);
});

app.post('/api/recommendations/personalized', async (req, res) => {
  const details = req.body || {};
  const list = await readJson(RECOMMENDATIONS_FILE);
  const scored = computePersonalizedScores(list, details);
  res.json({ recommendations: scored.slice(0, 20), total: scored.length });
});

function requireAdmin(req, res, next) {
  const token = req.header('x-admin-token');
  if (!token || token !== ADMIN_TOKEN) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

// Admin CRUD for recommendations
app.post('/api/recommendations', requireAdmin, async (req, res) => {
  const payload = req.body || {};
  const list = await readJson(RECOMMENDATIONS_FILE);
  const now = new Date().toISOString();
  const rec = {
    id: generateId('rec'),
    title: payload.title?.trim() || 'Untitled',
    description: payload.description?.trim() || '',
    category: payload.category || 'general',
    tags: toArray(payload.tags),
    propertyTypes: toArray(payload.propertyTypes),
    climateTags: toArray(payload.climateTags),
    costMin: Number(payload.costMin) || 0,
    costMax: Number(payload.costMax) || 0,
    impactScore: Number(payload.impactScore) || 5,
    effortLevel: payload.effortLevel || 'medium',
    createdAt: now,
    updatedAt: now,
  };
  list.push(rec);
  await writeJson(RECOMMENDATIONS_FILE, list);
  res.status(201).json(rec);
});

app.put('/api/recommendations/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const payload = req.body || {};
  const list = await readJson(RECOMMENDATIONS_FILE);
  const idx = list.findIndex((r) => r.id === id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  const now = new Date().toISOString();
  const current = list[idx];
  const updated = {
    ...current,
    ...payload,
    tags: payload.tags !== undefined ? toArray(payload.tags) : current.tags,
    propertyTypes: payload.propertyTypes !== undefined ? toArray(payload.propertyTypes) : current.propertyTypes,
    climateTags: payload.climateTags !== undefined ? toArray(payload.climateTags) : current.climateTags,
    costMin: payload.costMin !== undefined ? Number(payload.costMin) : current.costMin,
    costMax: payload.costMax !== undefined ? Number(payload.costMax) : current.costMax,
    impactScore: payload.impactScore !== undefined ? Number(payload.impactScore) : current.impactScore,
    updatedAt: now,
  };
  list[idx] = updated;
  await writeJson(RECOMMENDATIONS_FILE, list);
  res.json(updated);
});

app.delete('/api/recommendations/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const list = await readJson(RECOMMENDATIONS_FILE);
  const idx = list.findIndex((r) => r.id === id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  const [removed] = list.splice(idx, 1);
  await writeJson(RECOMMENDATIONS_FILE, list);
  res.json({ deleted: true, id: removed.id });
});

// Properties (user submissions)
app.get('/api/properties', requireAdmin, async (req, res) => {
  const list = await readJson(PROPERTIES_FILE);
  res.json(list);
});

app.post('/api/properties', async (req, res) => {
  const submission = req.body || {};
  const list = await readJson(PROPERTIES_FILE);
  const now = new Date().toISOString();
  const obj = {
    id: generateId('prop'),
    ...submission,
    createdAt: now,
    updatedAt: now,
  };
  list.push(obj);
  await writeJson(PROPERTIES_FILE, list);
  res.status(201).json(obj);
});

// Fallback to index.html for root
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'frontend', 'index.html'));
});

// Start server only if not in test env
if (require.main === module) {
  (async () => {
    await ensureFile(RECOMMENDATIONS_FILE, []);
    await ensureFile(PROPERTIES_FILE, []);
    app.listen(PORT, () => {
      console.log(`Server listening on http://localhost:${PORT}`);
    });
  })();
}

module.exports = app;
