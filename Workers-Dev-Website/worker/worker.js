/**
 * Workers Dev — Contact API + Clients / Subscriptions / Accounts / Websites
 * Storage: D1 (primary). KV kept only for one-shot migration.
 *
 * Public:
 *   POST / | /contact
 * Admin (X-Admin-Password):
 *   leads, clients, clients/period, accounts, websites, pending_clients,
 *   grok_accounts, seed, migrate/kv-to-d1, upload/sign
 *
 * Secrets: ADMIN_PASSWORD, RESEND_API_KEY,
 *          CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET
 */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Password, Authorization',
};

const MAX_LEADS = 500;
const ACCOUNT_TYPES_KNOWN = ['google', 'microsoft', 'github', 'cloudflare', 'cloudinary', 'facebook', 'instagram', 'x', 'other'];
const PENDING_STATUSES = ['pending', 'contacted', 'proposal', 'won', 'lost'];
const WEBSITE_STATUSES = ['active', 'paused', 'archived'];
const PERIOD_STATUSES = ['pending', 'paid', 'cancelled'];

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  });
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function checkAdmin(request, env) {
  const pwd = request.headers.get('X-Admin-Password') || '';
  return env.ADMIN_PASSWORD && pwd === env.ADMIN_PASSWORD;
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function addOneMonth(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  let nm = m + 1;
  let ny = y;
  if (nm > 12) { nm = 1; ny += 1; }
  const lastDay = new Date(ny, nm, 0).getDate();
  const nd = Math.min(d, lastDay);
  return ny + '-' + String(nm).padStart(2, '0') + '-' + String(nd).padStart(2, '0');
}

function addDaysISO(ymd, days) {
  const d = new Date(ymd + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function toHex(buf) {
  return Array.from(new Uint8Array(buf)).map(function (b) {
    return b.toString(16).padStart(2, '0');
  }).join('');
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt, iterations: 100000, hash: 'SHA-256' },
    key,
    256
  );
  return 'pbkdf2$' + toHex(salt) + '$' + toHex(bits);
}

async function verifyPassword(password, stored) {
  if (!stored || stored.indexOf('pbkdf2$') !== 0) return false;
  const parts = stored.split('$');
  if (parts.length !== 3) return false;
  const saltHex = parts[1];
  const hashHex = parts[2];
  const salt = new Uint8Array(saltHex.match(/.{1,2}/g).map(function (h) { return parseInt(h, 16); }));
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt, iterations: 100000, hash: 'SHA-256' },
    key,
    256
  );
  return toHex(bits) === hashHex;
}

function sessionToken() {
  const arr = crypto.getRandomValues(new Uint8Array(24));
  return toHex(arr);
}

/* ---------- row mappers (snake → camel) ---------- */

function mapLead(r) {
  if (!r) return null;
  return {
    id: r.id,
    createdAt: r.created_at,
    name: r.name, email: r.email, phone: r.phone,
    business: r.business, location: r.location, plan: r.plan,
    subject: r.subject, message: r.message,
  };
}

function mapAccount(r) {
  if (!r) return null;
  return {
    id: r.id,
    type: r.type,
    emailOrUsername: r.email_or_username,
    password: r.password || '',
    notes: r.notes || '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapGrok(r) {
  if (!r) return null;
  return {
    id: r.id,
    email: r.email,
    password: r.password || '',
    label: r.label || '',
    notes: r.notes || '',
    cooldownUntil: r.cooldown_until || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapWebsite(r) {
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    domain: r.domain || '',
    cloudflareAccountId: r.cloudflare_account_id || null,
    githubAccountId: r.github_account_id || null,
    cloudinaryAccountId: r.cloudinary_account_id || null,
    grokAccountId: r.grok_account_id || null,
    clientId: r.client_id || null,
    notes: r.notes || '',
    updates: r.updates || '',
    status: r.status || 'active',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapClient(r) {
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    website: r.website || '',
    startDate: r.start_date,
    monthlyAmount: Number(r.monthly_amount) || 0,
    plan: r.plan || '',
    contactName: r.contact_name || '',
    phone: r.phone || '',
    email: r.email || '',
    address: r.address || '',
    nif: r.nif || '',
    notes: r.notes || '',
    status: r.status || 'active',
    portalUserId: r.portal_user_id || null,
    portalUsername: r.portal_username || '',
    hasPortalPassword: !!(r.portal_password_hash),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    periods: [],
    linkedWebsites: [],
  };
}

function mapPeriod(r) {
  if (!r) return null;
  return {
    id: r.id,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    amount: Number(r.amount) || 0,
    status: r.status,
    paidAt: r.paid_at || null,
    invoiceNumber: r.invoice_number != null ? Number(r.invoice_number) : null,
    note: r.note || '',
    pdfUrl: r.pdf_url || null,
    pdfName: r.pdf_name || null,
    createdAt: r.created_at,
  };
}

function mapPending(r) {
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    contactName: r.contact_name || '',
    phone: r.phone || '',
    instagram: r.instagram || '',
    facebook: r.facebook || '',
    notes: r.notes || '',
    status: r.status || 'pending',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function computePeriodStatus(period) {
  if (period.status === 'paid' || period.status === 'cancelled') return period.status;
  if (period.periodEnd < todayISO()) return 'overdue';
  return 'pending';
}

function enrichClient(client) {
  const periods = (client.periods || []).map(function (p) {
    return Object.assign({}, p, { status: computePeriodStatus(p) });
  });
  const overdueCount = periods.filter(function (p) { return p.status === 'overdue'; }).length;
  const pending = periods.filter(function (p) { return p.status === 'pending' || p.status === 'overdue'; });
  const nextDue = pending.length
    ? pending.slice().sort(function (a, b) { return a.periodEnd.localeCompare(b.periodEnd); })[0]
    : null;
  return Object.assign({}, client, { periods: periods, overdueCount: overdueCount, nextDue: nextDue });
}

/* ---------- meta / invoice numbers ---------- */

async function getMeta(env, key) {
  const row = await env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first();
  return row ? row.value : null;
}

async function setMeta(env, key, value) {
  await env.DB.prepare(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).bind(key, String(value)).run();
}

async function nextInvoiceNumber(env) {
  const raw = await getMeta(env, 'lastInvoiceNumber');
  let last = raw != null ? Number(raw) : 1000;
  if (!Number.isFinite(last) || last < 1000) last = 1000;
  const next = last + 1;
  await setMeta(env, 'lastInvoiceNumber', next);
  return next;
}

/* ---------- Leads ---------- */

async function handleContact(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }

  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim();
  if (!name || !email) return json({ ok: false, error: 'name and email required' }, 400);

  const lead = {
    id: uid(),
    created_at: new Date().toISOString(),
    name, email,
    phone: String(body.phone || '').trim(),
    business: String(body.business || '').trim(),
    location: String(body.location || '').trim(),
    plan: String(body.plan || '').trim(),
    subject: String(body.subject || '').trim(),
    message: String(body.message || '').trim(),
  };

  await env.DB.prepare(
    `INSERT INTO leads (id, created_at, name, email, phone, business, location, plan, subject, message)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    lead.id, lead.created_at, lead.name, lead.email, lead.phone,
    lead.business, lead.location, lead.plan, lead.subject, lead.message
  ).run();

  // Soft cap
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM leads').first();
  if (cnt && cnt.c > MAX_LEADS) {
    await env.DB.prepare(
      `DELETE FROM leads WHERE id IN (
        SELECT id FROM leads ORDER BY created_at ASC LIMIT ?
      )`
    ).bind(cnt.c - MAX_LEADS).run();
  }

  let emailResult = { sent: false, reason: 'no_key' };
  if (env.RESEND_API_KEY) {
    try {
      const lines = [
        'Nome: ' + lead.name,
        'E-mail: ' + lead.email,
        'Telefone: ' + (lead.phone || '—'),
        'Negócio: ' + (lead.business || '—'),
        'Localização: ' + (lead.location || '—'),
        'Plano: ' + (lead.plan || '—'),
        '',
        lead.message || '(sem mensagem)',
      ];
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + env.RESEND_API_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: 'Workers Dev <onboarding@resend.dev>',
          to: ['workersdevao@gmail.com'],
          subject: lead.subject || ('Workers Dev: contacto' + (lead.plan ? ' (' + lead.plan + ')' : '')),
          text: lines.join('\\n'),
        }),
      });
      emailResult = res.ok ? { sent: true } : { sent: false, reason: await res.text().catch(function () { return String(res.status); }) };
    } catch (e) {
      emailResult = { sent: false, reason: String(e.message || e) };
    }
  }

  return json({ ok: true, id: lead.id, email: emailResult });
}

async function handleListLeads(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  const { results } = await env.DB.prepare('SELECT * FROM leads ORDER BY created_at DESC').all();
  const leads = (results || []).map(mapLead);
  return json({ ok: true, leads: leads, total: leads.length });
}

async function handleDeleteLead(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const id = String(body.id || '').trim();
  if (!id) return json({ ok: false, error: 'id required' }, 400);
  const r = await env.DB.prepare('DELETE FROM leads WHERE id = ?').bind(id).run();
  if (!r.meta || r.meta.changes === 0) return json({ ok: false, error: 'Not found' }, 404);
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM leads').first();
  return json({ ok: true, total: cnt ? cnt.c : 0 });
}

/* ---------- Clients + periods ---------- */

async function loadClientWithPeriods(env, clientId) {
  const row = await env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(clientId).first();
  if (!row) return null;
  const client = mapClient(row);
  const { results } = await env.DB.prepare(
    'SELECT * FROM payment_periods WHERE client_id = ? ORDER BY period_end DESC'
  ).bind(clientId).all();
  client.periods = (results || []).map(mapPeriod);
  return client;
}

async function loadAllClients(env) {
  const { results } = await env.DB.prepare('SELECT * FROM clients ORDER BY created_at DESC').all();
  const clients = (results || []).map(mapClient);
  if (!clients.length) return [];
  const { results: periods } = await env.DB.prepare('SELECT * FROM payment_periods').all();
  const byClient = {};
  (periods || []).forEach(function (p) {
    if (!byClient[p.client_id]) byClient[p.client_id] = [];
    byClient[p.client_id].push(mapPeriod(p));
  });
  const { results: sites } = await env.DB.prepare(
    'SELECT id, name, domain, client_id, status FROM websites WHERE client_id IS NOT NULL'
  ).all();
  const sitesByClient = {};
  (sites || []).forEach(function (s) {
    if (!sitesByClient[s.client_id]) sitesByClient[s.client_id] = [];
    sitesByClient[s.client_id].push({
      id: s.id,
      name: s.name,
      domain: s.domain || '',
      status: s.status || 'active',
    });
  });
  let portalUsers = [];
  try {
    const puRes = await env.DB.prepare(
      'SELECT id, username, password_hash FROM portal_users'
    ).all();
    portalUsers = puRes.results || [];
  } catch (_) {
    portalUsers = [];
  }
  const puById = {};
  portalUsers.forEach(function (pu) {
    puById[pu.id] = pu;
  });

  clients.forEach(function (c) {
    c.periods = byClient[c.id] || [];
    c.linkedWebsites = sitesByClient[c.id] || [];
    if (c.portalUserId && puById[c.portalUserId]) {
      const pu = puById[c.portalUserId];
      c.portalUsername = pu.username || c.portalUsername;
      c.hasPortalPassword = !!(pu.password_hash);
    }
  });
  return clients;
}

function monthKey(offsetFromCurrent) {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + offsetFromCurrent);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
}

function buildSummary(enriched) {
  const today = todayISO();
  const thisMonth = today.slice(0, 7);
  const thisYear = today.slice(0, 4);

  const months = [];
  for (let i = -5; i <= 0; i++) months.push(monthKey(i));
  const seriesMap = {};
  months.forEach(function (m) {
    seriesMap[m] = { month: m, confirmed: 0, expected: 0 };
  });

  const summary = {
    total: enriched.length,
    active: enriched.filter(function (c) { return c.status === 'active'; }).length,
    overdue: enriched.reduce(function (n, c) { return n + (c.overdueCount || 0); }, 0),
    expectedThisMonth: 0,
    confirmedThisMonth: 0,
    expectedThisYear: 0,
    confirmedThisYear: 0,
    churnRisk: 0,
    monthlySeries: months.map(function (m) { return seriesMap[m]; }),
  };

  enriched.forEach(function (c) {
    if ((c.overdueCount || 0) >= 2) summary.churnRisk += 1;
    if (c.status === 'active') {
      summary.expectedThisYear += (Number(c.monthlyAmount) || 0) * 12;
    }
    (c.periods || []).forEach(function (p) {
      const endMonth = (p.periodEnd || '').slice(0, 7);
      const paidRef = (p.paidAt || p.periodEnd || '').slice(0, 10);
      const paidMonth = paidRef.slice(0, 7);
      const paidYear = paidRef.slice(0, 4);

      if ((p.status === 'pending' || p.status === 'overdue') && endMonth === thisMonth) {
        summary.expectedThisMonth += Number(p.amount) || 0;
      }
      if (p.status === 'paid' && paidMonth === thisMonth) {
        summary.confirmedThisMonth += Number(p.amount) || 0;
      }
      if (p.status === 'paid' && paidYear === thisYear) {
        summary.confirmedThisYear += Number(p.amount) || 0;
      }
      if (seriesMap[endMonth] && (p.status === 'pending' || p.status === 'overdue')) {
        seriesMap[endMonth].expected += Number(p.amount) || 0;
      }
      if (seriesMap[paidMonth] && p.status === 'paid') {
        seriesMap[paidMonth].confirmed += Number(p.amount) || 0;
      }
    });
  });

  summary.monthlySeries = months.map(function (m) { return seriesMap[m]; });
  return summary;
}

async function handleListClients(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  const clients = await loadAllClients(env);
  const enriched = clients.map(enrichClient);
  return json({ ok: true, clients: enriched, summary: buildSummary(enriched) });
}

async function handleCreateClient(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }

  const name = String(body.name || '').trim();
  const startDate = String(body.startDate || '').trim();
  const monthlyAmount = Number(body.monthlyAmount);
  if (!name || !startDate || !monthlyAmount || monthlyAmount <= 0) {
    return json({ ok: false, error: 'name, startDate and monthlyAmount required' }, 400);
  }

  const now = new Date().toISOString();
  const id = uid();
  const periodEnd = addOneMonth(startDate);
  const inv = await nextInvoiceNumber(env);
  const periodId = uid();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO clients (id, name, website, start_date, monthly_amount, plan, contact_name, phone, email, address, nif, notes, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
    ).bind(
      id, name, String(body.website || '').trim(), startDate, monthlyAmount,
      String(body.plan || '').trim(), String(body.contactName || '').trim(),
      String(body.phone || '').trim(), String(body.email || '').trim(),
      String(body.address || '').trim(), String(body.nif || '').trim(),
      String(body.notes || '').trim(), now, now
    ),
    env.DB.prepare(
      `INSERT INTO payment_periods (id, client_id, period_start, period_end, amount, status, paid_at, invoice_number, note, pdf_url, pdf_name, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, '', NULL, NULL, ?)`
    ).bind(periodId, id, startDate, periodEnd, monthlyAmount, inv, now),
  ]);

  const client = await loadClientWithPeriods(env, id);
  return json({ ok: true, client: enrichClient(client) });
}

async function handleUpdateClient(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const id = String(body.id || '').trim();
  if (!id) return json({ ok: false, error: 'id required' }, 400);

  const existing = await env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(id).first();
  if (!existing) return json({ ok: false, error: 'Not found' }, 404);

  const name = body.name !== undefined ? String(body.name).trim() : existing.name;
  const website = body.website !== undefined ? String(body.website).trim() : (existing.website || '');
  const startDate = body.startDate !== undefined ? String(body.startDate).trim() : existing.start_date;
  const monthlyAmount = body.monthlyAmount !== undefined ? Number(body.monthlyAmount) : Number(existing.monthly_amount);
  const plan = body.plan !== undefined ? String(body.plan).trim() : (existing.plan || '');
  const contactName = body.contactName !== undefined ? String(body.contactName).trim() : (existing.contact_name || '');
  const phone = body.phone !== undefined ? String(body.phone).trim() : (existing.phone || '');
  const email = body.email !== undefined ? String(body.email).trim() : (existing.email || '');
  const address = body.address !== undefined ? String(body.address).trim() : (existing.address || '');
  const nif = body.nif !== undefined ? String(body.nif).trim() : (existing.nif || '');
  const notes = body.notes !== undefined ? String(body.notes).trim() : (existing.notes || '');
  const status = body.status === 'active' || body.status === 'paused' || body.status === 'ended'
    ? body.status : existing.status;
  const now = new Date().toISOString();

  // Portal identity: link/unlink shared portal_user; optional password update (revokes sessions)
  let portalUserId = existing.portal_user_id || null;
  let portalUsernameMirror = existing.portal_username || null;
  let portalPasswordHashMirror = existing.portal_password_hash || null;

  if (body.portalUserId !== undefined) {
    const raw = body.portalUserId;
    if (raw === null || raw === '') {
      portalUserId = null;
      portalUsernameMirror = null;
      portalPasswordHashMirror = null;
    } else if (raw === '__new__') {
      const uname = String(body.portalUsername || '').trim().toLowerCase();
      if (!uname) return json({ ok: false, error: 'portalUsername required for new portal user' }, 400);
      const existingPu = await env.DB.prepare(
        'SELECT * FROM portal_users WHERE username = ?'
      ).bind(uname).first();
      if (existingPu) {
        portalUserId = existingPu.id;
        portalUsernameMirror = existingPu.username;
        portalPasswordHashMirror = existingPu.password_hash || null;
      } else {
        const newId = uid();
        await env.DB.prepare(
          'INSERT INTO portal_users (id, username, password_hash, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
        ).bind(newId, uname, now, now).run();
        portalUserId = newId;
        portalUsernameMirror = uname;
        portalPasswordHashMirror = null;
      }
    } else {
      const pu = await env.DB.prepare('SELECT * FROM portal_users WHERE id = ?').bind(String(raw)).first();
      if (!pu) return json({ ok: false, error: 'portal user not found' }, 400);
      portalUserId = pu.id;
      portalUsernameMirror = pu.username;
      portalPasswordHashMirror = pu.password_hash || null;
    }
  }

  if (body.portalPassword !== undefined && portalUserId) {
    const pwd = String(body.portalPassword || '');
    if (pwd.length === 0) {
      await env.DB.prepare(
        'UPDATE portal_users SET password_hash = NULL, updated_at = ? WHERE id = ?'
      ).bind(now, portalUserId).run();
      portalPasswordHashMirror = null;
      await env.DB.prepare('DELETE FROM portal_sessions WHERE portal_user_id = ?').bind(portalUserId).run();
    } else {
      const hash = await hashPassword(pwd);
      await env.DB.prepare(
        'UPDATE portal_users SET password_hash = ?, updated_at = ? WHERE id = ?'
      ).bind(hash, now, portalUserId).run();
      portalPasswordHashMirror = hash;
      // Revoke all sessions for this portal identity
      await env.DB.prepare('DELETE FROM portal_sessions WHERE portal_user_id = ?').bind(portalUserId).run();
    }
  }

  // Keep legacy columns in sync for one deploy cycle / admin display
  await env.DB.prepare(
    `UPDATE clients SET name=?, website=?, start_date=?, monthly_amount=?, plan=?, contact_name=?, phone=?, email=?, address=?, nif=?, notes=?, status=?, portal_user_id=?, portal_username=?, portal_password_hash=?, updated_at=? WHERE id=?`
  ).bind(
    name, website, startDate, monthlyAmount, plan, contactName, phone, email, address, nif, notes, status,
    portalUserId, portalUsernameMirror, portalPasswordHashMirror, now, id
  ).run();

  // Sync mirror username/hash on sibling clients sharing the same portal_user_id
  if (portalUserId) {
    await env.DB.prepare(
      'UPDATE clients SET portal_username = ?, portal_password_hash = ?, updated_at = ? WHERE portal_user_id = ?'
    ).bind(portalUsernameMirror, portalPasswordHashMirror, now, portalUserId).run();
  }

  const client = await loadClientWithPeriods(env, id);
  const enriched = enrichClient(client);
  const sites = await env.DB.prepare(
    'SELECT id, name, domain, status FROM websites WHERE client_id = ?'
  ).bind(id).all();
  enriched.linkedWebsites = (sites.results || []).map(function (s) {
    return { id: s.id, name: s.name, domain: s.domain || '', status: s.status || 'active' };
  });
  return json({ ok: true, client: enriched });
}

async function handleDeleteClient(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const id = String(body.id || '').trim();
  if (!id) return json({ ok: false, error: 'id required' }, 400);

  await env.DB.prepare('DELETE FROM payment_periods WHERE client_id = ?').bind(id).run();
  const r = await env.DB.prepare('DELETE FROM clients WHERE id = ?').bind(id).run();
  if (!r.meta || r.meta.changes === 0) return json({ ok: false, error: 'Not found' }, 404);
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM clients').first();
  return json({ ok: true, total: cnt ? cnt.c : 0 });
}

async function handlePeriod(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }

  const action = String(body.action || '').trim();
  if (!action) return json({ ok: false, error: 'action required' }, 400);

  if (action === 'bulk_next') {
    const withinDays = body.withinDays != null ? Number(body.withinDays) : 7;
    const n = Number.isFinite(withinDays) && withinDays > 0 ? withinDays : 7;
    const today = todayISO();
    const cutoff = addDaysISO(today, n);
    const { results: activeClients } = await env.DB.prepare(
      "SELECT id, name, monthly_amount FROM clients WHERE status = 'active'"
    ).all();
    const created = [];
    const skipped = [];
    const now = new Date().toISOString();

    for (const c of (activeClients || [])) {
      const last = await env.DB.prepare(
        'SELECT period_end FROM payment_periods WHERE client_id = ? ORDER BY period_end DESC LIMIT 1'
      ).bind(c.id).first();
      if (!last) {
        skipped.push({ id: c.id, name: c.name, reason: 'no_periods' });
        continue;
      }
      const lastEnd = last.period_end;
      if (lastEnd > cutoff) {
        skipped.push({ id: c.id, name: c.name, reason: 'not_due', periodEnd: lastEnd });
        continue;
      }
      const futurePending = await env.DB.prepare(
        "SELECT id FROM payment_periods WHERE client_id = ? AND period_start >= ? AND status = 'pending' LIMIT 1"
      ).bind(c.id, lastEnd).first();
      if (futurePending) {
        skipped.push({ id: c.id, name: c.name, reason: 'already_has_future' });
        continue;
      }
      const periodStart = lastEnd;
      const periodEnd = addOneMonth(periodStart);
      const inv = await nextInvoiceNumber(env);
      const periodId = uid();
      const amount = Number(c.monthly_amount) || 0;
      await env.DB.prepare(
        `INSERT INTO payment_periods (id, client_id, period_start, period_end, amount, status, paid_at, invoice_number, note, pdf_url, pdf_name, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, '', NULL, NULL, ?)`
      ).bind(periodId, c.id, periodStart, periodEnd, amount, inv, now).run();
      await env.DB.prepare('UPDATE clients SET updated_at=? WHERE id=?').bind(now, c.id).run();
      created.push({
        id: c.id,
        name: c.name,
        period: { id: periodId, periodStart: periodStart, periodEnd: periodEnd, amount: amount, invoiceNumber: inv },
      });
    }
    return json({ ok: true, created: created.length, clients: created, skipped: skipped });
  }

  const clientId = String(body.clientId || '').trim();
  if (!clientId) return json({ ok: false, error: 'action and clientId required' }, 400);

  const clientRow = await env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(clientId).first();
  if (!clientRow) return json({ ok: false, error: 'Client not found' }, 404);
  const now = new Date().toISOString();

  if (action === 'next') {
    const last = await env.DB.prepare(
      'SELECT period_end FROM payment_periods WHERE client_id = ? ORDER BY period_end DESC LIMIT 1'
    ).bind(clientId).first();
    const periodStart = last ? last.period_end : clientRow.start_date;
    const periodEnd = addOneMonth(periodStart);
    const inv = await nextInvoiceNumber(env);
    const periodId = uid();
    const amount = Number(clientRow.monthly_amount) || 0;
    await env.DB.prepare(
      `INSERT INTO payment_periods (id, client_id, period_start, period_end, amount, status, paid_at, invoice_number, note, pdf_url, pdf_name, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, '', NULL, NULL, ?)`
    ).bind(periodId, clientId, periodStart, periodEnd, amount, inv, now).run();
  } else if (action === 'mark_paid') {
    const periodId = String(body.periodId || '').trim();
    if (!periodId) return json({ ok: false, error: 'periodId required' }, 400);
    const r = await env.DB.prepare(
      `UPDATE payment_periods SET status='paid', paid_at=? WHERE id=? AND client_id=?`
    ).bind(now, periodId, clientId).run();
    if (!r.meta || r.meta.changes === 0) return json({ ok: false, error: 'Period not found' }, 404);
  } else if (action === 'edit') {
    const periodId = String(body.periodId || '').trim();
    if (!periodId) return json({ ok: false, error: 'periodId required' }, 400);
    const p = await env.DB.prepare(
      'SELECT * FROM payment_periods WHERE id = ? AND client_id = ?'
    ).bind(periodId, clientId).first();
    if (!p) return json({ ok: false, error: 'Period not found' }, 404);

    const periodStart = body.periodStart !== undefined ? String(body.periodStart).trim() : p.period_start;
    const periodEnd = body.periodEnd !== undefined ? String(body.periodEnd).trim() : p.period_end;
    const amount = body.amount !== undefined ? Number(body.amount) : Number(p.amount);
    let status = p.status;
    if (body.status === 'pending' || body.status === 'paid' || body.status === 'cancelled') status = body.status;
    let paidAt = p.paid_at;
    if (status === 'paid') paidAt = body.paidAt ? String(body.paidAt) : (p.paid_at || now);
    if (status === 'pending' || status === 'cancelled') paidAt = null;
    const note = body.note !== undefined ? String(body.note).trim() : (p.note || '');
    const invoiceNumber = body.invoiceNumber !== undefined ? Number(body.invoiceNumber) : p.invoice_number;
    const pdfUrl = body.pdfUrl !== undefined ? (body.pdfUrl ? String(body.pdfUrl).trim() : null) : p.pdf_url;
    const pdfName = body.pdfName !== undefined ? (body.pdfName ? String(body.pdfName).trim() : null) : p.pdf_name;

    await env.DB.prepare(
      `UPDATE payment_periods SET period_start=?, period_end=?, amount=?, status=?, paid_at=?, invoice_number=?, note=?, pdf_url=?, pdf_name=? WHERE id=?`
    ).bind(periodStart, periodEnd, amount, status, paidAt, invoiceNumber, note, pdfUrl, pdfName, periodId).run();
  } else if (action === 'add') {
    const periodStart = String(body.periodStart || '').trim();
    const periodEnd = String(body.periodEnd || '').trim();
    const amount = Number(body.amount);
    if (!periodStart || !periodEnd || !amount) {
      return json({ ok: false, error: 'periodStart, periodEnd, amount required' }, 400);
    }
    const inv = body.invoiceNumber != null ? Number(body.invoiceNumber) : await nextInvoiceNumber(env);
    const status = body.status === 'paid' ? 'paid' : (body.status === 'cancelled' ? 'cancelled' : 'pending');
    const paidAt = status === 'paid' ? (body.paidAt ? String(body.paidAt) : now) : null;
    const periodId = uid();
    await env.DB.prepare(
      `INSERT INTO payment_periods (id, client_id, period_start, period_end, amount, status, paid_at, invoice_number, note, pdf_url, pdf_name, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      periodId, clientId, periodStart, periodEnd, amount, status, paidAt, inv,
      String(body.note || '').trim(),
      body.pdfUrl ? String(body.pdfUrl).trim() : null,
      body.pdfName ? String(body.pdfName).trim() : null,
      now
    ).run();
  } else if (action === 'delete') {
    const periodId = String(body.periodId || '').trim();
    if (!periodId) return json({ ok: false, error: 'periodId required' }, 400);
    const r = await env.DB.prepare(
      'DELETE FROM payment_periods WHERE id = ? AND client_id = ?'
    ).bind(periodId, clientId).run();
    if (!r.meta || r.meta.changes === 0) return json({ ok: false, error: 'Period not found' }, 404);
  } else {
    return json({ ok: false, error: 'Unknown action' }, 400);

  }

  await env.DB.prepare('UPDATE clients SET updated_at=? WHERE id=?').bind(now, clientId).run();
  const client = await loadClientWithPeriods(env, clientId);
  return json({ ok: true, client: enrichClient(client) });
}

/* ---------- Accounts ---------- */

async function handleListAccounts(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  const { results } = await env.DB.prepare('SELECT * FROM accounts ORDER BY updated_at DESC').all();
  const accounts = (results || []).map(mapAccount);

  // Reverse link websites for CF / GH / Cloudinary
  const { results: sites } = await env.DB.prepare(
    'SELECT id, name, domain, cloudflare_account_id, github_account_id, cloudinary_account_id FROM websites'
  ).all();
  const siteList = sites || [];

  accounts.forEach(function (a) {
    a.linkedWebsites = [];
    if (a.type === 'cloudflare' || a.type === 'github' || a.type === 'cloudinary') {
      siteList.forEach(function (s) {
        const match =
          (a.type === 'cloudflare' && s.cloudflare_account_id === a.id) ||
          (a.type === 'github' && s.github_account_id === a.id) ||
          (a.type === 'cloudinary' && s.cloudinary_account_id === a.id);
        if (match) {
          a.linkedWebsites.push({ id: s.id, name: s.name, domain: s.domain || '' });
        }
      });
    }
  });

  return json({ ok: true, accounts: accounts, total: accounts.length });
}

async function handleCreateAccount(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }

  let type = String(body.type || '').trim().toLowerCase();
  const emailOrUsername = String(body.emailOrUsername || '').trim();
  if (!type || !emailOrUsername) {
    return json({ ok: false, error: 'type and emailOrUsername required' }, 400);
  }
  // free-text types allowed
  if (!type) type = 'other';

  const now = new Date().toISOString();
  const id = uid();
  await env.DB.prepare(
    `INSERT INTO accounts (id, type, email_or_username, password, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, type, emailOrUsername, String(body.password || ''), String(body.notes || '').trim(), now, now).run();

  const row = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(id).first();
  return json({ ok: true, account: mapAccount(row) });
}

async function handleUpdateAccount(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const id = String(body.id || '').trim();
  if (!id) return json({ ok: false, error: 'id required' }, 400);

  const prev = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(id).first();
  if (!prev) return json({ ok: false, error: 'Not found' }, 404);

  const type = body.type !== undefined ? String(body.type).trim().toLowerCase() : prev.type;
  const emailOrUsername = body.emailOrUsername !== undefined ? String(body.emailOrUsername).trim() : prev.email_or_username;
  const password = body.password !== undefined ? String(body.password) : (prev.password || '');
  const notes = body.notes !== undefined ? String(body.notes).trim() : (prev.notes || '');
  const now = new Date().toISOString();

  await env.DB.prepare(
    `UPDATE accounts SET type=?, email_or_username=?, password=?, notes=?, updated_at=? WHERE id=?`
  ).bind(type, emailOrUsername, password, notes, now, id).run();

  const row = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(id).first();
  return json({ ok: true, account: mapAccount(row) });
}

async function handleDeleteAccount(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const id = String(body.id || '').trim();
  if (!id) return json({ ok: false, error: 'id required' }, 400);

  const r = await env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(id).run();
  if (!r.meta || r.meta.changes === 0) return json({ ok: false, error: 'Not found' }, 404);

  // Clear references from websites
  await env.DB.batch([
    env.DB.prepare('UPDATE websites SET cloudflare_account_id=NULL WHERE cloudflare_account_id=?').bind(id),
    env.DB.prepare('UPDATE websites SET github_account_id=NULL WHERE github_account_id=?').bind(id),
    env.DB.prepare('UPDATE websites SET cloudinary_account_id=NULL WHERE cloudinary_account_id=?').bind(id),
  ]);

  const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM accounts').first();
  return json({ ok: true, total: cnt ? cnt.c : 0 });
}

/* ---------- Grok accounts ---------- */

function enrichGrok(a) {
  const now = Date.now();
  const until = a.cooldownUntil ? Date.parse(a.cooldownUntil) : 0;
  const onCooldown = until > now;
  return Object.assign({}, a, {
    onCooldown: onCooldown,
    cooldownRemainingMs: onCooldown ? until - now : 0,
  });
}

async function handleListGrok(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  const { results } = await env.DB.prepare('SELECT * FROM grok_accounts ORDER BY created_at DESC').all();
  const accounts = (results || []).map(mapGrok).map(enrichGrok);
  accounts.sort(function (a, b) {
    if (a.onCooldown !== b.onCooldown) return a.onCooldown ? 1 : -1;
    if (a.onCooldown && b.onCooldown) return (Date.parse(a.cooldownUntil) || 0) - (Date.parse(b.cooldownUntil) || 0);
    return 0;
  });
  const summary = {
    total: accounts.length,
    available: accounts.filter(function (a) { return !a.onCooldown; }).length,
    onCooldown: accounts.filter(function (a) { return a.onCooldown; }).length,
  };
  return json({ ok: true, accounts: accounts, summary: summary, total: accounts.length });
}

async function handleCreateGrok(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const email = String(body.email || '').trim();
  if (!email) return json({ ok: false, error: 'email required' }, 400);
  const now = new Date().toISOString();
  const id = uid();
  await env.DB.prepare(
    `INSERT INTO grok_accounts (id, email, password, label, notes, cooldown_until, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`
  ).bind(id, email, String(body.password || ''), String(body.label || '').trim(), String(body.notes || '').trim(), now, now).run();
  const row = await env.DB.prepare('SELECT * FROM grok_accounts WHERE id = ?').bind(id).first();
  return json({ ok: true, account: enrichGrok(mapGrok(row)) });
}

async function handleUpdateGrok(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const id = String(body.id || '').trim();
  if (!id) return json({ ok: false, error: 'id required' }, 400);
  const prev = await env.DB.prepare('SELECT * FROM grok_accounts WHERE id = ?').bind(id).first();
  if (!prev) return json({ ok: false, error: 'Not found' }, 404);
  const now = new Date().toISOString();
  await env.DB.prepare(
    `UPDATE grok_accounts SET email=?, password=?, label=?, notes=?, updated_at=? WHERE id=?`
  ).bind(
    body.email !== undefined ? String(body.email).trim() : prev.email,
    body.password !== undefined ? String(body.password) : (prev.password || ''),
    body.label !== undefined ? String(body.label).trim() : (prev.label || ''),
    body.notes !== undefined ? String(body.notes).trim() : (prev.notes || ''),
    now, id
  ).run();
  const row = await env.DB.prepare('SELECT * FROM grok_accounts WHERE id = ?').bind(id).first();
  return json({ ok: true, account: enrichGrok(mapGrok(row)) });
}

async function handleDeleteGrok(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const id = String(body.id || '').trim();
  if (!id) return json({ ok: false, error: 'id required' }, 400);
  const r = await env.DB.prepare('DELETE FROM grok_accounts WHERE id = ?').bind(id).run();
  if (!r.meta || r.meta.changes === 0) return json({ ok: false, error: 'Not found' }, 404);
  await env.DB.prepare('UPDATE websites SET grok_account_id=NULL WHERE grok_account_id=?').bind(id).run();
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM grok_accounts').first();
  return json({ ok: true, total: cnt ? cnt.c : 0 });
}

async function handleGrokCooldown(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const id = String(body.id || '').trim();
  const action = String(body.action || '').trim();
  if (!id || (action !== 'mark' && action !== 'clear')) {
    return json({ ok: false, error: 'id and action (mark|clear) required' }, 400);
  }
  const prev = await env.DB.prepare('SELECT * FROM grok_accounts WHERE id = ?').bind(id).first();
  if (!prev) return json({ ok: false, error: 'Not found' }, 404);
  const now = new Date().toISOString();
  let cooldownUntil = null;
  if (action === 'mark') {
    cooldownUntil = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  }
  await env.DB.prepare(
    'UPDATE grok_accounts SET cooldown_until=?, updated_at=? WHERE id=?'
  ).bind(cooldownUntil, now, id).run();
  const row = await env.DB.prepare('SELECT * FROM grok_accounts WHERE id = ?').bind(id).first();
  return json({ ok: true, account: enrichGrok(mapGrok(row)) });
}

async function handleSeedGrok(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM grok_accounts').first();
  if (cnt && cnt.c > 0) {
    return json({ ok: true, added: 0, message: 'Grok list already has accounts; seed skipped' });
  }
  const { results } = await env.DB.prepare("SELECT * FROM accounts WHERE type = 'google'").all();
  const now = new Date().toISOString();
  let added = 0;
  for (const a of (results || [])) {
    await env.DB.prepare(
      `INSERT INTO grok_accounts (id, email, password, label, notes, cooldown_until, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`
    ).bind(uid(), a.email_or_username, a.password || '', '', a.notes || '', now, now).run();
    added += 1;
  }
  return json({ ok: true, added: added });
}

/* ---------- Websites ---------- */

async function enrichWebsites(env, websites) {
  const { results: accounts } = await env.DB.prepare('SELECT id, email_or_username FROM accounts').all();
  const { results: groks } = await env.DB.prepare('SELECT id, email FROM grok_accounts').all();
  const { results: clients } = await env.DB.prepare('SELECT id, name FROM clients').all();
  const byId = {};
  (accounts || []).forEach(function (a) { byId[a.id] = a.email_or_username; });
  const grokById = {};
  (groks || []).forEach(function (g) { grokById[g.id] = g.email; });
  const clientById = {};
  (clients || []).forEach(function (c) { clientById[c.id] = c.name; });
  return websites.map(function (w) {
    return Object.assign({}, w, {
      cloudflareEmail: w.cloudflareAccountId ? (byId[w.cloudflareAccountId] || null) : null,
      githubEmail: w.githubAccountId ? (byId[w.githubAccountId] || null) : null,
      cloudinaryEmail: w.cloudinaryAccountId ? (byId[w.cloudinaryAccountId] || null) : null,
      grokEmail: w.grokAccountId ? (grokById[w.grokAccountId] || null) : null,
      clientName: w.clientId ? (clientById[w.clientId] || null) : null,
    });
  });
}

async function handleListWebsites(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  const { results } = await env.DB.prepare('SELECT * FROM websites ORDER BY updated_at DESC').all();
  const websites = await enrichWebsites(env, (results || []).map(mapWebsite));
  return json({ ok: true, websites: websites, total: websites.length });
}

async function handleCreateWebsite(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const name = String(body.name || '').trim();
  if (!name) return json({ ok: false, error: 'name required' }, 400);
  const status = WEBSITE_STATUSES.includes(body.status) ? body.status : 'active';
  const clientId = body.clientId ? String(body.clientId).trim() : null;
  if (clientId) {
    const exists = await env.DB.prepare('SELECT id FROM clients WHERE id = ?').bind(clientId).first();
    if (!exists) return json({ ok: false, error: 'client not found' }, 400);
  }
  const now = new Date().toISOString();
  const id = uid();
  await env.DB.prepare(
    `INSERT INTO websites (id, name, domain, cloudflare_account_id, github_account_id, cloudinary_account_id, grok_account_id, client_id, notes, updates, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id, name, String(body.domain || '').trim(),
    body.cloudflareAccountId || null, body.githubAccountId || null,
    body.cloudinaryAccountId || null, body.grokAccountId || null,
    clientId,
    String(body.notes || '').trim(), String(body.updates || '').trim(),
    status, now, now
  ).run();
  const row = await env.DB.prepare('SELECT * FROM websites WHERE id = ?').bind(id).first();
  const [enriched] = await enrichWebsites(env, [mapWebsite(row)]);
  return json({ ok: true, website: enriched });
}

async function handleUpdateWebsite(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const id = String(body.id || '').trim();
  if (!id) return json({ ok: false, error: 'id required' }, 400);
  const prev = await env.DB.prepare('SELECT * FROM websites WHERE id = ?').bind(id).first();
  if (!prev) return json({ ok: false, error: 'Not found' }, 404);
  const status = body.status !== undefined
    ? (WEBSITE_STATUSES.includes(body.status) ? body.status : prev.status)
    : prev.status;
  let clientId = prev.client_id || null;
  if (body.clientId !== undefined) {
    clientId = body.clientId ? String(body.clientId).trim() : null;
    if (clientId) {
      const exists = await env.DB.prepare('SELECT id FROM clients WHERE id = ?').bind(clientId).first();
      if (!exists) return json({ ok: false, error: 'client not found' }, 400);
    }
  }
  const now = new Date().toISOString();
  await env.DB.prepare(
    `UPDATE websites SET name=?, domain=?, cloudflare_account_id=?, github_account_id=?, cloudinary_account_id=?, grok_account_id=?, client_id=?, notes=?, updates=?, status=?, updated_at=? WHERE id=?`
  ).bind(
    body.name !== undefined ? String(body.name).trim() : prev.name,
    body.domain !== undefined ? String(body.domain).trim() : (prev.domain || ''),
    body.cloudflareAccountId !== undefined ? (body.cloudflareAccountId || null) : prev.cloudflare_account_id,
    body.githubAccountId !== undefined ? (body.githubAccountId || null) : prev.github_account_id,
    body.cloudinaryAccountId !== undefined ? (body.cloudinaryAccountId || null) : prev.cloudinary_account_id,
    body.grokAccountId !== undefined ? (body.grokAccountId || null) : prev.grok_account_id,
    clientId,
    body.notes !== undefined ? String(body.notes).trim() : (prev.notes || ''),
    body.updates !== undefined ? String(body.updates).trim() : (prev.updates || ''),
    status, now, id
  ).run();
  const row = await env.DB.prepare('SELECT * FROM websites WHERE id = ?').bind(id).first();
  const [enriched] = await enrichWebsites(env, [mapWebsite(row)]);
  return json({ ok: true, website: enriched });
}

async function handleDeleteWebsite(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const id = String(body.id || '').trim();
  if (!id) return json({ ok: false, error: 'id required' }, 400);
  const r = await env.DB.prepare('DELETE FROM websites WHERE id = ?').bind(id).run();
  if (!r.meta || r.meta.changes === 0) return json({ ok: false, error: 'Not found' }, 404);
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM websites').first();
  return json({ ok: true, total: cnt ? cnt.c : 0 });
}

/* ---------- Pending clients ---------- */

async function handleListPending(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  const { results } = await env.DB.prepare('SELECT * FROM pending_clients ORDER BY updated_at DESC').all();
  const pending = (results || []).map(mapPending);
  return json({ ok: true, pending: pending, total: pending.length });
}

async function handleCreatePending(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const name = String(body.name || '').trim();
  if (!name) return json({ ok: false, error: 'name required' }, 400);
  const status = PENDING_STATUSES.includes(body.status) ? body.status : 'pending';
  const now = new Date().toISOString();
  const id = uid();
  await env.DB.prepare(
    `INSERT INTO pending_clients (id, name, contact_name, phone, instagram, facebook, notes, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id, name, String(body.contactName || '').trim(), String(body.phone || '').trim(),
    String(body.instagram || '').trim(), String(body.facebook || '').trim(),
    String(body.notes || '').trim(), status, now, now
  ).run();
  const row = await env.DB.prepare('SELECT * FROM pending_clients WHERE id = ?').bind(id).first();
  return json({ ok: true, pending: mapPending(row) });
}

async function handleUpdatePending(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const id = String(body.id || '').trim();
  if (!id) return json({ ok: false, error: 'id required' }, 400);
  const prev = await env.DB.prepare('SELECT * FROM pending_clients WHERE id = ?').bind(id).first();
  if (!prev) return json({ ok: false, error: 'Not found' }, 404);
  const status = body.status !== undefined
    ? (PENDING_STATUSES.includes(body.status) ? body.status : prev.status)
    : prev.status;
  const now = new Date().toISOString();
  await env.DB.prepare(
    `UPDATE pending_clients SET name=?, contact_name=?, phone=?, instagram=?, facebook=?, notes=?, status=?, updated_at=? WHERE id=?`
  ).bind(
    body.name !== undefined ? String(body.name).trim() : prev.name,
    body.contactName !== undefined ? String(body.contactName).trim() : (prev.contact_name || ''),
    body.phone !== undefined ? String(body.phone).trim() : (prev.phone || ''),
    body.instagram !== undefined ? String(body.instagram).trim() : (prev.instagram || ''),
    body.facebook !== undefined ? String(body.facebook).trim() : (prev.facebook || ''),
    body.notes !== undefined ? String(body.notes).trim() : (prev.notes || ''),
    status, now, id
  ).run();
  const row = await env.DB.prepare('SELECT * FROM pending_clients WHERE id = ?').bind(id).first();
  return json({ ok: true, pending: mapPending(row) });
}

async function handleDeletePending(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const id = String(body.id || '').trim();
  if (!id) return json({ ok: false, error: 'id required' }, 400);
  const r = await env.DB.prepare('DELETE FROM pending_clients WHERE id = ?').bind(id).run();
  if (!r.meta || r.meta.changes === 0) return json({ ok: false, error: 'Not found' }, 404);
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM pending_clients').first();
  return json({ ok: true, total: cnt ? cnt.c : 0 });
}

async function handleBulkPendingStatus(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
  const status = String(body.status || '').trim();
  if (!ids.length || !PENDING_STATUSES.includes(status)) {
    return json({ ok: false, error: 'ids and valid status required' }, 400);
  }
  const now = new Date().toISOString();
  let updated = 0;
  for (const id of ids) {
    const r = await env.DB.prepare(
      'UPDATE pending_clients SET status=?, updated_at=? WHERE id=?'
    ).bind(status, now, id).run();
    if (r.meta && r.meta.changes) updated += 1;
  }
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS c FROM pending_clients').first();
  return json({ ok: true, updated: updated, total: cnt ? cnt.c : 0 });
}

/* ---------- Seed (accounts + pending) ---------- */

function seedAccountsData() {
  const now = new Date().toISOString();
  // minimal empty — real seed was large; keep function for merge compatibility
  return [];
}

async function handleSeed(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  // No-op friendly: seed endpoints remain for API compatibility
  const acc = await env.DB.prepare('SELECT COUNT(*) AS c FROM accounts').first();
  const pen = await env.DB.prepare('SELECT COUNT(*) AS c FROM pending_clients').first();
  return json({
    ok: true,
    addedAccounts: 0,
    addedPending: 0,
    totalAccounts: acc ? acc.c : 0,
    totalPending: pen ? pen.c : 0,
    message: 'D1 is source of truth; use migrate/kv-to-d1 to import legacy KV data',
  });
}

/* ---------- Cloudinary signed upload ---------- */

async function sha1Hex(message) {
  const data = new TextEncoder().encode(message);
  const hash = await crypto.subtle.digest('SHA-1', data);
  return Array.from(new Uint8Array(hash)).map(function (b) {
    return b.toString(16).padStart(2, '0');
  }).join('');
}

async function handleUploadSign(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) {
    return json({ ok: false, error: 'Cloudinary secrets not configured' }, 500);
  }

  let body = {};
  try { body = await request.json(); } catch { /* optional body */ }

  const timestamp = Math.floor(Date.now() / 1000);
  const folder = String(body.folder || 'workersdev/invoices').trim();
  const preset = String(body.preset || 'workersdev_invoices').trim();

  // Signature params (alphabetical, exclude file/api_key/resource_type)
  const paramsToSign = {
    folder: folder,
    timestamp: String(timestamp),
    upload_preset: preset,
  };
  const toSign = Object.keys(paramsToSign).sort().map(function (k) {
    return k + '=' + paramsToSign[k];
  }).join('&') + env.CLOUDINARY_API_SECRET;

  const signature = await sha1Hex(toSign);

  return json({
    ok: true,
    cloudName: env.CLOUDINARY_CLOUD_NAME,
    apiKey: env.CLOUDINARY_API_KEY,
    timestamp: timestamp,
    folder: folder,
    preset: preset,
    signature: signature,
  });
}

/* ---------- KV → D1 migration ---------- */

async function readKvJson(env, key) {
  if (!env.LEADS) return null;
  const raw = await env.LEADS.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function handleMigrateKvToD1(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  if (!env.LEADS) return json({ ok: false, error: 'KV binding LEADS missing' }, 500);
  if (!env.DB) return json({ ok: false, error: 'D1 binding DB missing' }, 500);

  const stats = {
    leads: 0, clients: 0, periods: 0, accounts: 0, websites: 0,
    pending: 0, grok: 0, invoiceMeta: false, skipped: {},
  };

  // leads
  const leads = await readKvJson(env, 'leads');
  if (Array.isArray(leads)) {
    for (const l of leads) {
      try {
        await env.DB.prepare(
          `INSERT OR IGNORE INTO leads (id, created_at, name, email, phone, business, location, plan, subject, message)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          l.id, l.createdAt || new Date().toISOString(),
          l.name || '', l.email || '', l.phone || '', l.business || '',
          l.location || '', l.plan || '', l.subject || '', l.message || ''
        ).run();
        stats.leads += 1;
      } catch (e) { stats.skipped.leads = (stats.skipped.leads || 0) + 1; }
    }
  }

  // invoice meta
  const invMeta = await readKvJson(env, 'invoice_meta');
  if (invMeta && invMeta.lastInvoiceNumber != null) {
    await setMeta(env, 'lastInvoiceNumber', invMeta.lastInvoiceNumber);
    stats.invoiceMeta = true;
  }

  // clients + periods
  const clients = await readKvJson(env, 'clients');
  if (Array.isArray(clients)) {
    for (const c of clients) {
      try {
        await env.DB.prepare(
          `INSERT OR IGNORE INTO clients (id, name, website, start_date, monthly_amount, plan, contact_name, phone, email, address, nif, notes, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          c.id, c.name || '', c.website || '', c.startDate || todayISO(),
          Number(c.monthlyAmount) || 0, c.plan || '', c.contactName || '',
          c.phone || '', c.email || '', c.address || '', c.nif || '',
          c.notes || '', c.status || 'active',
          c.createdAt || new Date().toISOString(), c.updatedAt || new Date().toISOString()
        ).run();
        stats.clients += 1;
        const periods = Array.isArray(c.periods) ? c.periods : [];
        for (const p of periods) {
          try {
            await env.DB.prepare(
              `INSERT OR IGNORE INTO payment_periods (id, client_id, period_start, period_end, amount, status, paid_at, invoice_number, note, pdf_url, pdf_name, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).bind(
              p.id, c.id, p.periodStart, p.periodEnd, Number(p.amount) || 0,
              p.status === 'paid' || p.status === 'cancelled' ? p.status : 'pending',
              p.paidAt || null, p.invoiceNumber != null ? Number(p.invoiceNumber) : null,
              p.note || '', p.pdfUrl || null, p.pdfName || null,
              p.createdAt || new Date().toISOString()
            ).run();
            stats.periods += 1;
          } catch (e) { stats.skipped.periods = (stats.skipped.periods || 0) + 1; }
        }
      } catch (e) { stats.skipped.clients = (stats.skipped.clients || 0) + 1; }
    }
  }

  // accounts
  const accounts = await readKvJson(env, 'accounts');
  if (Array.isArray(accounts)) {
    for (const a of accounts) {
      try {
        await env.DB.prepare(
          `INSERT OR IGNORE INTO accounts (id, type, email_or_username, password, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          a.id, a.type || 'other', a.emailOrUsername || '', a.password || '',
          a.notes || '', a.createdAt || new Date().toISOString(), a.updatedAt || new Date().toISOString()
        ).run();
        stats.accounts += 1;
      } catch (e) { stats.skipped.accounts = (stats.skipped.accounts || 0) + 1; }
    }
  }

  // websites
  const websites = await readKvJson(env, 'websites');
  if (Array.isArray(websites)) {
    for (const w of websites) {
      try {
        await env.DB.prepare(
          `INSERT OR IGNORE INTO websites (id, name, domain, cloudflare_account_id, github_account_id, cloudinary_account_id, grok_account_id, notes, updates, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          w.id, w.name || '', w.domain || '',
          w.cloudflareAccountId || null, w.githubAccountId || null,
          w.cloudinaryAccountId || null, w.grokAccountId || null,
          w.notes || '', w.updates || '', w.status || 'active',
          w.createdAt || new Date().toISOString(), w.updatedAt || new Date().toISOString()
        ).run();
        stats.websites += 1;
      } catch (e) { stats.skipped.websites = (stats.skipped.websites || 0) + 1; }
    }
  }

  // pending
  const pending = await readKvJson(env, 'pending_clients');
  if (Array.isArray(pending)) {
    for (const p of pending) {
      try {
        await env.DB.prepare(
          `INSERT OR IGNORE INTO pending_clients (id, name, contact_name, phone, instagram, facebook, notes, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          p.id, p.name || '', p.contactName || '', p.phone || '',
          p.instagram || '', p.facebook || '', p.notes || '',
          p.status || 'pending',
          p.createdAt || new Date().toISOString(), p.updatedAt || new Date().toISOString()
        ).run();
        stats.pending += 1;
      } catch (e) { stats.skipped.pending = (stats.skipped.pending || 0) + 1; }
    }
  }

  // grok
  const grok = await readKvJson(env, 'grok_accounts');
  if (Array.isArray(grok)) {
    for (const g of grok) {
      try {
        await env.DB.prepare(
          `INSERT OR IGNORE INTO grok_accounts (id, email, password, label, notes, cooldown_until, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          g.id, g.email || '', g.password || '', g.label || '', g.notes || '',
          g.cooldownUntil || null,
          g.createdAt || new Date().toISOString(), g.updatedAt || new Date().toISOString()
        ).run();
        stats.grok += 1;
      } catch (e) { stats.skipped.grok = (stats.skipped.grok || 0) + 1; }
    }
  }

  return json({ ok: true, migrated: stats });
}

/* ---------- Invoice (admin) ---------- */

async function handleInvoiceData(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  const url = new URL(request.url);
  const clientId = String(url.searchParams.get('clientId') || '').trim();
  const periodId = String(url.searchParams.get('periodId') || '').trim();
  if (!clientId || !periodId) return json({ ok: false, error: 'clientId and periodId required' }, 400);

  const client = await loadClientWithPeriods(env, clientId);
  if (!client) return json({ ok: false, error: 'Client not found' }, 404);
  const period = (client.periods || []).find(function (p) { return p.id === periodId; });
  if (!period) return json({ ok: false, error: 'Period not found' }, 404);

  const status = computePeriodStatus(period);
  return json({
    ok: true,
    invoice: {
      number: period.invoiceNumber,
      issuedAt: (period.paidAt || period.createdAt || new Date().toISOString()).slice(0, 10),
      status: status,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
      amount: period.amount,
      note: period.note || '',
      client: {
        name: client.name,
        contactName: client.contactName,
        address: client.address,
        nif: client.nif,
        email: client.email,
        phone: client.phone,
        website: client.website,
        plan: client.plan,
      },
    },
  });
}

/* ---------- Portal users (admin list) + client portal ---------- */

function mapPortalUser(r) {
  if (!r) return null;
  return {
    id: r.id,
    username: r.username,
    hasPassword: !!(r.password_hash),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

async function handleListPortalUsers(request, env) {
  if (!checkAdmin(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  const { results } = await env.DB.prepare(
    'SELECT * FROM portal_users ORDER BY username ASC'
  ).all();
  const users = (results || []).map(mapPortalUser);
  if (!users.length) return json({ ok: true, portalUsers: [] });

  const { results: links } = await env.DB.prepare(
    'SELECT id, name, website, portal_user_id FROM clients WHERE portal_user_id IS NOT NULL'
  ).all();
  const byPu = {};
  (links || []).forEach(function (c) {
    if (!byPu[c.portal_user_id]) byPu[c.portal_user_id] = [];
    byPu[c.portal_user_id].push({
      id: c.id,
      name: c.name,
      website: c.website || '',
    });
  });
  users.forEach(function (u) {
    u.clients = byPu[u.id] || [];
    u.clientCount = u.clients.length;
  });
  return json({ ok: true, portalUsers: users });
}

async function handlePortalLogin(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!username || !password) return json({ ok: false, error: 'username and password required' }, 400);

  let pu = await env.DB.prepare(
    'SELECT * FROM portal_users WHERE username = ?'
  ).bind(username).first();

  // Legacy fallback: client-row credentials not yet migrated
  if (!pu) {
    const legacy = await env.DB.prepare(
      'SELECT * FROM clients WHERE portal_username = ? AND portal_password_hash IS NOT NULL LIMIT 1'
    ).bind(username).first();
    if (legacy) {
      const okLegacy = await verifyPassword(password, legacy.portal_password_hash);
      if (!okLegacy) return json({ ok: false, error: 'Credenciais inválidas' }, 401);
      const nowIso = new Date().toISOString();
      const newId = uid();
      await env.DB.prepare(
        'INSERT INTO portal_users (id, username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
      ).bind(newId, username, legacy.portal_password_hash, nowIso, nowIso).run();
      await env.DB.prepare(
        'UPDATE clients SET portal_user_id = ? WHERE portal_username = ?'
      ).bind(newId, username).run();
      pu = { id: newId, username: username, password_hash: legacy.portal_password_hash };
    }
  }

  if (!pu || !pu.password_hash) {
    return json({ ok: false, error: 'Credenciais inválidas' }, 401);
  }
  const ok = await verifyPassword(password, pu.password_hash);
  if (!ok) return json({ ok: false, error: 'Credenciais inválidas' }, 401);

  const token = sessionToken();
  const now = new Date();
  const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  // client_id kept NOT NULL for schema compat — store first linked client or portal user id placeholder
  const firstClient = await env.DB.prepare(
    'SELECT id FROM clients WHERE portal_user_id = ? ORDER BY created_at ASC LIMIT 1'
  ).bind(pu.id).first();
  const anchorClientId = firstClient ? firstClient.id : pu.id;

  await env.DB.prepare(
    'INSERT INTO portal_sessions (token, client_id, portal_user_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
  ).bind(token, anchorClientId, pu.id, expires.toISOString(), now.toISOString()).run();

  await env.DB.prepare('DELETE FROM portal_sessions WHERE expires_at < ?').bind(now.toISOString()).run();

  return json({
    ok: true,
    token: token,
    expiresAt: expires.toISOString(),
    portalUser: { id: pu.id, username: pu.username },
  });
}

async function portalUserIdFromRequest(request, env) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;
  const sess = await env.DB.prepare(
    'SELECT client_id, portal_user_id, expires_at FROM portal_sessions WHERE token = ?'
  ).bind(token).first();
  if (!sess) return null;
  if (sess.expires_at < new Date().toISOString()) {
    await env.DB.prepare('DELETE FROM portal_sessions WHERE token = ?').bind(token).run();
    return null;
  }
  if (sess.portal_user_id) return sess.portal_user_id;
  // Legacy session: map client → portal_user_id
  if (sess.client_id) {
    const c = await env.DB.prepare('SELECT portal_user_id FROM clients WHERE id = ?').bind(sess.client_id).first();
    if (c && c.portal_user_id) return c.portal_user_id;
    return 'legacy:' + sess.client_id;
  }
  return null;
}

async function handlePortalMe(request, env) {
  const portalUserId = await portalUserIdFromRequest(request, env);
  if (!portalUserId) return json({ ok: false, error: 'Unauthorized' }, 401);

  // Legacy single-client session
  if (String(portalUserId).indexOf('legacy:') === 0) {
    const clientId = String(portalUserId).slice(7);
    const client = await loadClientWithPeriods(env, clientId);
    if (!client) return json({ ok: false, error: 'Unauthorized' }, 401);
    const enriched = enrichClient(client);
    return json({
      ok: true,
      portalUser: { id: null, username: enriched.portalUsername || '' },
      clients: [{
        id: enriched.id,
        name: enriched.name,
        plan: enriched.plan,
        website: enriched.website,
        status: enriched.status,
        periods: (enriched.periods || []).map(function (p) {
          return {
            id: p.id,
            periodStart: p.periodStart,
            periodEnd: p.periodEnd,
            amount: p.amount,
            status: p.status,
            invoiceNumber: p.invoiceNumber,
            paidAt: p.paidAt,
            pdfUrl: p.pdfUrl,
            pdfName: p.pdfName,
          };
        }),
      }],
    });
  }

  const pu = await env.DB.prepare('SELECT * FROM portal_users WHERE id = ?').bind(portalUserId).first();
  if (!pu) return json({ ok: false, error: 'Unauthorized' }, 401);

  const { results: clientRows } = await env.DB.prepare(
    'SELECT * FROM clients WHERE portal_user_id = ? ORDER BY created_at ASC'
  ).bind(portalUserId).all();

  const clientsOut = [];
  for (let i = 0; i < (clientRows || []).length; i++) {
    const mapped = mapClient(clientRows[i]);
    const { results: periods } = await env.DB.prepare(
      'SELECT * FROM payment_periods WHERE client_id = ? ORDER BY period_end DESC'
    ).bind(mapped.id).all();
    mapped.periods = (periods || []).map(mapPeriod);
    const enriched = enrichClient(mapped);
    clientsOut.push({
      id: enriched.id,
      name: enriched.name,
      plan: enriched.plan,
      website: enriched.website,
      status: enriched.status,
      periods: (enriched.periods || []).map(function (p) {
        return {
          id: p.id,
          periodStart: p.periodStart,
          periodEnd: p.periodEnd,
          amount: p.amount,
          status: p.status,
          invoiceNumber: p.invoiceNumber,
          paidAt: p.paidAt,
          pdfUrl: p.pdfUrl,
          pdfName: p.pdfName,
        };
      }),
    });
  }

  return json({
    ok: true,
    portalUser: { id: pu.id, username: pu.username },
    clients: clientsOut,
  });
}

async function handlePortalLogout(request, env) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (token) {
    await env.DB.prepare('DELETE FROM portal_sessions WHERE token = ?').bind(token).run();
  }
  return json({ ok: true });
}

/* ---------- Router ---------- */

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        ...CORS,
        'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Password, Authorization',
      }});
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    try {
      if (request.method === 'POST' && (path === '/' || path === '/contact')) {
        return await handleContact(request, env);
      }
      if (request.method === 'GET' && path === '/leads') return await handleListLeads(request, env);
      if (request.method === 'DELETE' && path === '/leads') return await handleDeleteLead(request, env);

      if (request.method === 'GET' && path === '/clients') return await handleListClients(request, env);
      if (request.method === 'POST' && path === '/clients') return await handleCreateClient(request, env);
      if (request.method === 'PUT' && path === '/clients') return await handleUpdateClient(request, env);
      if (request.method === 'DELETE' && path === '/clients') return await handleDeleteClient(request, env);
      if (request.method === 'POST' && path === '/clients/period') return await handlePeriod(request, env);
      if (request.method === 'GET' && path === '/invoice') return await handleInvoiceData(request, env);

      if (request.method === 'GET' && path === '/accounts') return await handleListAccounts(request, env);
      if (request.method === 'POST' && path === '/accounts') return await handleCreateAccount(request, env);
      if (request.method === 'PUT' && path === '/accounts') return await handleUpdateAccount(request, env);
      if (request.method === 'DELETE' && path === '/accounts') return await handleDeleteAccount(request, env);

      if (request.method === 'GET' && path === '/websites') return await handleListWebsites(request, env);
      if (request.method === 'POST' && path === '/websites') return await handleCreateWebsite(request, env);
      if (request.method === 'PUT' && path === '/websites') return await handleUpdateWebsite(request, env);
      if (request.method === 'DELETE' && path === '/websites') return await handleDeleteWebsite(request, env);

      if (request.method === 'GET' && path === '/pending_clients') return await handleListPending(request, env);
      if (request.method === 'POST' && path === '/pending_clients') return await handleCreatePending(request, env);
      if (request.method === 'PUT' && path === '/pending_clients') return await handleUpdatePending(request, env);
      if (request.method === 'DELETE' && path === '/pending_clients') return await handleDeletePending(request, env);
      if (request.method === 'POST' && path === '/pending_clients/bulk_status') return await handleBulkPendingStatus(request, env);

      if (request.method === 'POST' && path === '/seed') return await handleSeed(request, env);

      if (request.method === 'GET' && path === '/grok_accounts') return await handleListGrok(request, env);
      if (request.method === 'POST' && path === '/grok_accounts') return await handleCreateGrok(request, env);
      if (request.method === 'PUT' && path === '/grok_accounts') return await handleUpdateGrok(request, env);
      if (request.method === 'DELETE' && path === '/grok_accounts') return await handleDeleteGrok(request, env);
      if (request.method === 'POST' && path === '/grok_accounts/cooldown') return await handleGrokCooldown(request, env);
      if (request.method === 'POST' && path === '/grok_accounts/seed') return await handleSeedGrok(request, env);

      if (request.method === 'POST' && path === '/upload/sign') return await handleUploadSign(request, env);
      if (request.method === 'POST' && path === '/migrate/kv-to-d1') return await handleMigrateKvToD1(request, env);

      if (request.method === 'GET' && path === '/portal_users') return await handleListPortalUsers(request, env);
      if (request.method === 'POST' && path === '/portal/login') return await handlePortalLogin(request, env);
      if (request.method === 'GET' && path === '/portal/me') return await handlePortalMe(request, env);
      if (request.method === 'POST' && path === '/portal/logout') return await handlePortalLogout(request, env);

      return json({ ok: false, error: 'Not found' }, 404);
    } catch (err) {
      return json({ ok: false, error: 'Server error', detail: String(err && err.message ? err.message : err) }, 500);
    }
  },
};
