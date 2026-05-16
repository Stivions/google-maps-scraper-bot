const { chromium } = require('playwright');
const fs = require('fs');

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function normalizeLimit(value, max = 100) {
  const parsed = parseInt(value || '20', 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(parsed, max);
}

function safeGet(arr, ...path) {
  try {
    let val = arr;
    for (const p of path) {
      if (val === null || val === undefined || !Array.isArray(val)) return undefined;
      val = val[p];
    }
    return val;
  } catch { return undefined; }
}

function cleanStr(s) {
  if (!s) return '';
  return String(s).replace(/[\u200B-\u200D\uFEFF\uE000-\uF8FF]+/g, '').replace(/\s+/g, ' ').trim();
}

function csvEscape(value) {
  if (value === null || value === undefined) return '';
  const raw = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return `"${raw.replace(/"/g, '""')}"`;
}

function toCsv(rows) {
  const columns = [
    'index', 'name', 'category', 'categories', 'rating', 'reviewCount',
    'phone', 'website', 'address', 'latitude', 'longitude', 'placeId',
    'cid', 'status', 'timezone', 'priceRange', 'plusCode', 'link',
    'thumbnail', 'reviewsLink', 'menu', 'description',
  ];
  const lines = [columns.join(',')];
  for (const row of rows) {
    lines.push(columns.map((key) => csvEscape(row[key])).join(','));
  }
  return lines.join('\n');
}

async function autoScroll(page, max) {
  const feed = '[role="feed"]';
  let prev = 0, stable = 0;
  while (true) {
    const items = await page.$$(`${feed} > div > div > a`);
    if (items.length >= max) break;
    try {
      await page.$eval(feed, el => { el.scrollTop = el.scrollHeight; });
    } catch { break; }
    await sleep(1800);
    if (items.length === prev) { stable++; if (stable >= 5) break; }
    else stable = 0;
    prev = items.length;
  }
  return page.$$(`${feed} > div > div > a`);
}

async function collectResultLinks(page, max) {
  const selectors = [
    '[role="feed"] > div > div > a',
    'a[href*="/maps/place/"]',
    'a[href*="google.com/maps/place"]',
  ];
  for (const selector of selectors) {
    const handles = await page.$$(selector);
    if (handles.length > 0) return handles.slice(0, max);
  }
  return [];
}

async function handleGoogleConsent(page) {
  try {
    const clicked = await page.evaluate(() => {
      const labels = ['Aceptar todo', 'Rechazar todo', 'Accept all', 'Reject all', 'I agree'];
      const buttons = [...document.querySelectorAll('button, input[type="submit"]')];
      for (const label of labels) {
        const found = buttons.find((button) => {
          const text = (button.innerText || button.value || button.getAttribute('aria-label') || '').trim();
          return text.toLowerCase().includes(label.toLowerCase());
        });
        if (found) {
          found.click();
          return true;
        }
      }
      return false;
    });
    if (clicked) {
      await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
      await sleep(2500);
    }
  } catch {}
}

function extractFromAppState(page) {
  return page.evaluate(() => {
    try {
      const st = window.APP_INITIALIZATION_STATE;
      if (!st || !st[3]) return null;
      const s3 = st[3];
      for (const k of Object.keys(s3)) {
        const arr = s3[k];
        if (!Array.isArray(arr)) continue;
        for (let i = arr.length - 1; i >= 0; i--) {
          if (typeof arr[i] !== 'string' || !arr[i].startsWith(")]}'")) continue;
          try {
            const json = JSON.parse(arr[i].slice(4));
            if (Array.isArray(json)) {
              let bizData = null;
              // Try multiple paths to find business list
              const tryPaths = [
                () => { const d = json[0]; return Array.isArray(d) ? d[1] : null; },
                () => json.find(x => Array.isArray(x) && x.length > 5),
              ];
              for (const fn of tryPaths) {
                const d = fn();
                if (Array.isArray(d) && d.length > 1) {
                  bizData = d;
                  break;
                }
              }
              if (bizData) {
                const places = [];
                for (let pi = 1; pi < bizData.length; pi++) {
                  const item = bizData[pi];
                  const b = Array.isArray(item) && item[14] ? item[14] : item;
                  if (!Array.isArray(b)) continue;
                  places.push({
                    title: cleanStr(b[11]),
                    categories: Array.isArray(b[13]) ? b[13].map(cleanStr).filter(Boolean) : [],
                    category: cleanStr(Array.isArray(b[13]) ? b[13][0] : ''),
                    address: cleanStr(b[18]),
                    website: cleanStr(Array.isArray(b[7]) ? b[7][0] : ''),
                    phone: cleanStr(Array.isArray(b[178]) && Array.isArray(b[178][0]) ? b[178][0][0] : ''),
                    rating: parseFloat(b[4]?.[7]) || 0,
                    reviewCount: parseInt(b[4]?.[8]) || 0,
                    reviewsPerRating: (() => {
                      const rpr = b[175]?.[3];
                      if (!Array.isArray(rpr)) return {};
                      return { 1: rpr[0] || 0, 2: rpr[1] || 0, 3: rpr[2] || 0, 4: rpr[3] || 0, 5: rpr[4] || 0 };
                    })(),
                    latitude: parseFloat(b[9]?.[2]) || 0,
                    longitude: parseFloat(b[9]?.[3]) || 0,
                    cid: cleanStr(Array.isArray(b[25]?.s25?.[3]?.s0?.[13]?.s0?.s0) ? b[25][3][0][13][0][0][1] : b[25]?.[3]?.[0]?.[13]?.[0]?.[0]?.[1]),
                    placeId: cleanStr(b[78]),
                    status: cleanStr(b[34]?.[4]?.[4]),
                    timezone: cleanStr(b[30]),
                    priceRange: cleanStr(b[4]?.[2]),
                    dataId: cleanStr(b[10]),
                    plusCode: cleanStr(b[183]?.[2]?.[2]?.[0]),
                    link: cleanStr(b[27]),
                    thumbnail: cleanStr(b[72]?.[0]?.[1]?.[6]?.[0]),
                    description: cleanStr(b[32]?.[1]?.[1]),
                    reviewsLink: cleanStr(b[4]?.[3]?.[0]),
                    completeAddress: (() => {
                      const ca = b[183]?.[1];
                      if (!Array.isArray(ca)) return null;
                      return {
                        borough: cleanStr(ca[0]), street: cleanStr(ca[1]),
                        city: cleanStr(ca[3]), postalCode: cleanStr(ca[4]),
                        state: cleanStr(ca[5]), country: cleanStr(ca[6])
                      };
                    })(),
                    openHours: (() => {
                      const hours = {};
                      const src = b[203]?.[0] || b[34]?.[1];
                      if (Array.isArray(src)) {
                        for (const h of src) {
                          if (!Array.isArray(h)) continue;
                          const day = cleanStr(h[0]);
                          const slots = Array.isArray(h[3]) ? h[3].map(s => cleanStr(s[0])).filter(Boolean) : [];
                          if (day) hours[day] = slots;
                        }
                      }
                      return Object.keys(hours).length ? hours : null;
                    })(),
                    popularTimes: (() => {
                      const pt = {};
                      const src = b[84]?.[0];
                      if (Array.isArray(src)) {
                        for (const day of src) {
                          if (!Array.isArray(day)) continue;
                          const dn = day[0];
                          const hours = {};
                          if (Array.isArray(day[1])) {
                            for (const h of day[1]) {
                              if (Array.isArray(h)) hours[h[0]] = h[1];
                            }
                          }
                          if (dn !== undefined && Object.keys(hours).length) pt[dn] = hours;
                        }
                      }
                      return Object.keys(pt).length ? pt : null;
                    })(),
                    images: (() => {
                      const imgs = [];
                      const src = b[171]?.[0];
                      if (Array.isArray(src)) {
                        for (const img of src) {
                          if (!Array.isArray(img)) continue;
                          imgs.push({
                            title: cleanStr(img[2]),
                            url: cleanStr(img[3]?.[0]?.[6]?.[0])
                          });
                        }
                      }
                      return imgs.length ? imgs : [];
                    })(),
                    menu: cleanStr(b[38]?.[0]),
                    owner: { id: cleanStr(b[57]?.[2]), name: cleanStr(b[57]?.[1]) },
                    reservations: (() => {
                      const res = [];
                      const src = b[46];
                      if (Array.isArray(src)) {
                        for (const r of src) {
                          if (!Array.isArray(r)) continue;
                          res.push({ link: cleanStr(r[0]), source: cleanStr(r[1]) });
                        }
                      }
                      return res;
                    })(),
                    orderOnline: (() => {
                      const oo = [];
                      const src = b[75]?.[0]?.[1]?.[2] || b[75]?.[0]?.[0]?.[2];
                      if (Array.isArray(src)) {
                        for (const o of src) {
                          if (!Array.isArray(o)) continue;
                          oo.push({ link: cleanStr(o[0]), source: cleanStr(o[1]) });
                        }
                      }
                      return oo;
                    })(),
                  });
                }
                return places;
              }
            }
          } catch (e) {}
        }
      }
    } catch (e) {}
    return null;
  });
}

function extractFromDOM(page) {
  return page.evaluate(() => {
    const data = {};

    // Name
    const h1s = [...document.querySelectorAll('h1')];
    const nameEl = h1s.find(h => {
      const t = h.textContent.trim();
      return t && !['Resultados', 'Patrocinado'].includes(t) && !t.startsWith('Patrocinado');
    });
    if (!nameEl) {
      const fonts = [...document.querySelectorAll('[class*="fontHeadlineLarge"], [class*="fontTitleLarge"], [class*="DUwDvf"]')];
      const fn = fonts.find(f => { const t = f.textContent.trim(); return t && t !== 'Resultados' && t.length > 2; });
      data.name = fn ? fn.textContent.trim() : '';
    } else {
      data.name = nameEl.textContent.trim();
    }

    // Rating
    const stars = [...document.querySelectorAll('[role="img"][aria-label*="estrella"], [role="img"][aria-label*="star"]')];
    for (const s of stars) {
      const m = (s.getAttribute('aria-label') || '').match(/([0-9]+[.,]?[0-9]*)/);
      if (m) { data.rating = parseFloat(m[1].replace(',', '.')); break; }
    }

    // Reviews
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while (node = walker.nextNode()) {
      const t = node.textContent.trim();
      const m = t.match(/\(([0-9,.]+)\)/);
      if (m) {
        const n = parseInt(m[1].replace(/[.,]/g, ''));
        if (n > 0 && n < 10000000) { data.totalReviews = n; break; }
      }
      const m2 = t.match(/^([0-9,.]+)\s*(?:reseñas|opiniones|reviews?)/i);
      if (m2) { data.totalReviews = parseInt(m2[1].replace(/[.,]/g, '')); break; }
    }

    // Phone
    const phoneEls = [...document.querySelectorAll('[aria-label*="Telefono"]')];
    for (const el of phoneEls) {
      const v = (el.getAttribute('aria-label') || el.textContent || '').replace(/.*:\s*/, '').replace(/[\uE000-\uF8FF\s]+/g, ' ').trim();
      if (/[\d\s+()-]{7,}/.test(v)) { data.phone = v; break; }
    }
    if (!data.phone) {
      const tel = document.querySelector('a[href^="tel:"]');
      if (tel) {
        data.phone = (tel.textContent || tel.href.replace('tel:', '')).replace(/[\uE000-\uF8FF\s]+/g, ' ').trim();
      }
    }

    // Website
    const webEl = document.querySelector('[aria-label*="Sitio web"]');
    data.website = webEl ? (webEl.href || webEl.getAttribute('data-url') || '') : '';
    if (!data.website) {
      const links = [...document.querySelectorAll('a[href]')];
      const ext = links.find(l => l.href && !l.href.includes('google.com') && !l.href.includes('tel:') &&
        (l.href.startsWith('http://') || l.href.startsWith('https://')));
      if (ext) data.website = ext.href;
    }

    // Address
    const addrEls = [...document.querySelectorAll('[aria-label*="Direccion"]')];
    for (const el of addrEls) {
      const v = (el.getAttribute('aria-label') || el.textContent || '').replace(/.*:\s*/, '').trim();
      if (v.length > 5) { data.address = v; break; }
    }

    return data;
  });
}

let globalPage = null;

async function scrapePlace(page) {
  const appStateData = await extractFromAppState(page);
  if (appStateData && appStateData.length > 0) {
    return appStateData[0];
  }
  return extractFromDOM(page);
}

async function scrapeGoogleMaps(opts = {}) {
  const {
    query = 'restaurantes en Madrid',
    maxResults = 40,
    headless = true,
    location = '',
    language = 'es',
    onProgress = null,
    outputPath = null,
    timeoutMs = parseInt(process.env.MAPS_TIMEOUT_MS || '90000', 10),
  } = opts;

  const browser = await chromium.launch({
    headless,
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled', '--disable-web-security'],
  });

  try {
    const ctx = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      locale: language,
    });

    const page = await ctx.newPage();
    globalPage = page;

    const url = `https://www.google.com/maps/search/${encodeURIComponent(query)}${location ? '/@' + location + ',14z' : ''}?hl=${language}`;
    try { await page.goto(url, { waitUntil: 'networkidle', timeout: timeoutMs }); }
    catch { await sleep(3000); }
    await handleGoogleConsent(page);
    await page.waitForSelector('[role="feed"], a[href*="/maps/place/"]', { timeout: 30000 }).catch(() => {});
    await sleep(3000);

    await handleGoogleConsent(page);

    let items = await autoScroll(page, maxResults);
    if (items.length === 0) {
      items = await collectResultLinks(page, maxResults);
    }
    if (items.length === 0) {
      if (outputPath) fs.writeFileSync(outputPath, String(outputPath).toLowerCase().endsWith('.csv') ? toCsv([]) : '[]', 'utf-8');
      return [];
    }

    const results = [];
    const seen = new Set();
    const limit = Math.min(items.length, maxResults);

    for (let i = 0; i < limit; i++) {
      try {
        const cardName = cleanStr(await items[i].getAttribute('aria-label').catch(() => ''));
        if (seen.has(cardName)) continue;
        seen.add(cardName);

        await items[i].scrollIntoViewIfNeeded();
        await sleep(300);
        await items[i].click({ timeout: 5000 });
        await sleep(1500);

        const data = await scrapePlace(page);
        if (!data.name || data.name === 'Resultados') data.name = cardName;
        data.index = results.length + 1;
        results.push(data);

        if (onProgress) onProgress({ current: i + 1, total: limit, name: data.name || cardName, data });
      } catch (e) {
        if (onProgress) onProgress({ current: i + 1, total: limit, error: e.message });
        await sleep(1000);
      }
    }

    if (outputPath) {
      if (String(outputPath).toLowerCase().endsWith('.csv')) {
        fs.writeFileSync(outputPath, toCsv(results), 'utf-8');
      } else {
        fs.writeFileSync(outputPath, JSON.stringify(results, null, 2), 'utf-8');
      }
    }

    return results;
  } finally {
    globalPage = null;
    await browser.close();
  }
}

// CLI mode
if (require.main === module) {
  const args = process.argv.slice(2);
  const params = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const key = args[i].slice(2);
      const val = args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : 'true';
      params[key] = val;
    }
  }

  if (params.help || params.h) {
    console.log(`
Google Maps Scraper - basado en gosom/google-maps-scraper
==========================================================
Uso: node googlemaps.js [opciones]

  --q, --query     Busqueda (default: "restaurantes en Madrid")
  --max, --limit   Max resultados (default: 40)
  --output, --o    Archivo JSON de salida
  --headless false Navegador visible
  --lang           Idioma (default: es)
  --location       Coordenadas "lat,lng"
  --help           Esta ayuda
`);
    process.exit(0);
  }

  const output = params.output || params.o || 'resultados.json';
  console.log(`[INFO] Buscando: "${params.q || 'restaurantes en Madrid'}"\n`);

  scrapeGoogleMaps({
    query: params.q || params.query,
    maxResults: normalizeLimit(params.max || params.limit || '40', 500),
    headless: params.headless !== 'false',
    location: params.location || '',
    language: params.lang || 'es',
    outputPath: output,
    onProgress: p => {
      if (p.name) console.log(`  [${p.current}/${p.total}] ${p.name.substring(0, 55)} ${p.data?.rating ? '★' + p.data.rating : ''}`);
      else if (p.error) console.log(`  [${p.current}/${p.total}] ERR: ${p.error.substring(0, 80)}`);
    },
  }).then(r => console.log(`\n[OK] ${r.length} resultados en ${output}`))
    .catch(e => { console.error('[FATAL]', e.message); process.exit(1); });
}

module.exports = { scrapeGoogleMaps, toCsv, normalizeLimit };
