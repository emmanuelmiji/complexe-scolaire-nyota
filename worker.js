// Serveur du site du Complexe Scolaire Nyota : contenu ajouté depuis l'Espace gestion.
const JSONH = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: JSONH });
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const MAX = 3 * 1024 * 1024;

async function lire(env, k) { return (await env.NYOTA.get(k, 'json')) || []; }

function decodeImage(dataUrl) {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  const bin = atob(m[2]);
  if (bin.length > MAX) return null;
  const b = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  return { type: 'image/' + m[1], bytes: b };
}

// Code de démonstration pour la présentation. Pour la mise en service, créer le secret
// ADMIN_CODE dans Cloudflare (ou remplacer par une vraie connexion par e-mail) : il remplace 0000.
const codeGestion = env => env.ADMIN_CODE || '0000';

async function codeOk(req, env) {
  const ip = req.headers.get('cf-connecting-ip') || 'x';
  const kb = 'essais:' + ip;
  const essais = parseInt((await env.NYOTA.get(kb)) || '0', 10);
  if (essais >= 8) return 'Trop d’essais. Réessayez dans 15 minutes.';
  const code = req.headers.get('x-code') || '';
  const a = new TextEncoder().encode(code), b = new TextEncoder().encode(codeGestion(env));
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] || 0) ^ (b[i] || 0);
  if (diff !== 0) { await env.NYOTA.put(kb, String(essais + 1), { expirationTtl: 900 }); return 'Code incorrect.'; }
  return null;
}

async function contenu(env) {
  const [evenements, promo] = await Promise.all([lire(env, 'liste:evenements'), lire(env, 'liste:promo')]);
  return { evenements, promo };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname, m = req.method;
    if (!p.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      if (m === 'GET' && p === '/api/contenu') return json(await contenu(env));
      if (m === 'GET' && p.startsWith('/api/img/')) {
        const id = p.slice(9).replace(/[^a-z0-9]/g, '');
        const r = await env.NYOTA.getWithMetadata('img:' + id, 'arrayBuffer');
        if (!r.value) return new Response('Introuvable', { status: 404 });
        return new Response(r.value, { headers: { 'content-type': (r.metadata && r.metadata.type) || 'image/jpeg', 'cache-control': 'public, max-age=31536000, immutable' } });
      }
      if (m === 'POST' || m === 'DELETE') {
        const err = await codeOk(req, env);
        if (err) return json({ erreur: err }, err === 'Code incorrect.' ? 401 : err.startsWith('Trop') ? 429 : 503);
      }
      if (m === 'POST' && p === '/api/connexion') return json({ ok: true });
      if (m === 'POST' && p === '/api/evenements') {
        const d = await req.json();
        const img = decodeImage(d.img), titre = clean(d.titre, 60);
        if (!img || !titre) return json({ erreur: 'Photo ou titre manquant.' }, 400);
        const id = uid();
        await env.NYOTA.put('img:' + id, img.bytes, { metadata: { type: img.type } });
        const l = await lire(env, 'liste:evenements');
        l.unshift({ id, titre, date: clean(d.date, 12), desc: clean(d.desc, 90), t: Date.now() });
        await env.NYOTA.put('liste:evenements', JSON.stringify(l.slice(0, 60)));
        return json({ ok: true, ...(await contenuApres(env, 'liste:evenements', l)) });
      }
      if (m === 'POST' && p === '/api/promo') {
        const d = await req.json();
        const img = decodeImage(d.img);
        if (!img) return json({ erreur: 'Photo illisible ou trop lourde.' }, 400);
        const id = uid();
        await env.NYOTA.put('img:' + id, img.bytes, { metadata: { type: img.type } });
        const l = await lire(env, 'liste:promo');
        l.push({ id, t: Date.now() });
        await env.NYOTA.put('liste:promo', JSON.stringify(l.slice(-40)));
        return json({ ok: true, ...(await contenuApres(env, 'liste:promo', l)) });
      }
      const del = /^\/api\/(evenements|promo)\/([a-z0-9]+)$/.exec(p);
      if (m === 'DELETE' && del) {
        const k = 'liste:' + del[1];
        const l = (await lire(env, k)).filter(x => x.id !== del[2]);
        await env.NYOTA.put(k, JSON.stringify(l));
        await env.NYOTA.delete('img:' + del[2]);
        return json({ ok: true, ...(await contenuApres(env, k, l)) });
      }
      return json({ erreur: 'Adresse inconnue.' }, 404);
    } catch (e) {
      return json({ erreur: 'Erreur du serveur. Réessayez.' }, 500);
    }
  }
};

// Renvoie le contenu à jour sans relire la liste qu'on vient d'écrire.
async function contenuApres(env, k, l) {
  const autre = k === 'liste:evenements' ? 'liste:promo' : 'liste:evenements';
  const o = await lire(env, autre);
  return k === 'liste:evenements' ? { evenements: l, promo: o } : { evenements: o, promo: l };
}
