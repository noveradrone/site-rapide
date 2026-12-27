'use strict';
const $ = id => document.getElementById(id);
const PREFIXE = 'inv27.';
const MAX_QTE = 99999;

/* ---------- Mémoire du téléphone ---------- */
const lire = (cle, defaut) => { try { return JSON.parse(localStorage.getItem(PREFIXE + cle)) ?? defaut; } catch { return defaut; } };
const ecrire = (cle, v) => localStorage.setItem(PREFIXE + cle, JSON.stringify(v));

let session = lire('session', null);           // { prenom, code }
let equipe = lire('equipe', { base: '', serie: 0, articles: {} }); // articles : code -> [nom, total du serveur]
const scans = new Map();                       // mes scans ; chacun a sa propre clé pour ne jamais écraser les autres
for (let i = 0; i < localStorage.length; i++) {
  const k = localStorage.key(i);
  if (k.startsWith(PREFIXE + 'scan.')) { const s = lire(k.slice(PREFIXE.length), null); if (s) scans.set(s.id, s); }
}
function garderScan(s) { ecrire('scan.' + s.id, s); scans.set(s.id, s); }
function oublierScan(id) { localStorage.removeItem(PREFIXE + 'scan.' + id); scans.delete(id); }
function garderEquipe() { try { ecrire('equipe', equipe); } catch { /* sera rechargé depuis le serveur */ } }

const enAttente = s => s.version > s.versionRecue && !s.refuse;
const attente = () => [...scans.values()].filter(enAttente);

/* ---------- Petits outils ---------- */
const arrondi = n => Math.round(n * 1000) / 1000;
const nombre = n => String(arrondi(n)).replace('.', ',');
const propre = t => t.normalize('NFC').replace(/\s+/g, ' ').replace(/^[\s=+\-@']+/, '').trim().slice(0, 120);
const SANS = 'SANS:';
const plier = t => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').replace(/\s+/g, ' ').trim();
const codeLisible = c => c.startsWith(SANS) ? 'SANS CODE' : c;
const uuid = () => crypto.randomUUID ? crypto.randomUUID()
  : [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
const el = (balise, texte, classe) => { const e = document.createElement(balise); if (texte != null) e.textContent = texte; if (classe) e.className = classe; return e; };

let minuterieToast;
function toast(t) { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(minuterieToast); minuterieToast = setTimeout(() => { $('toast').hidden = true; }, 2500); }
function alerte(t) { $('alerte').textContent = t || ''; $('alerte').hidden = !t; }

/* ---------- Codes-barres ---------- */
function cleValide(c) { // chiffre de contrôle EAN / UPC
  let s = 0;
  for (let i = c.length - 2, p = 3; i >= 0; i--, p = 4 - p) s += +c[i] * p;
  return (10 - s % 10) % 10 === +c.at(-1);
}
function upcE(c) { // UPC-E (8 chiffres) -> UPC-A (12 chiffres)
  const [n, a, b, d, e, f, g, k] = c;
  if (g <= '2') return n + a + b + g + '0000' + d + e + f + k;
  if (g === '3') return n + a + b + d + '00000' + e + f + k;
  if (g === '4') return n + a + b + d + e + '00000' + f + k;
  return n + a + b + d + e + f + '0000' + g + k;
}
/* Un UPC de 12 chiffres et le même code lu en EAN-13 (0 devant) sont le même article : on garde 13 chiffres. */
function normaliser(c) {
  c = c.trim();
  if (/^\d{12}$/.test(c) && cleValide(c)) return '0' + c;
  if (/^[01]\d{7}$/.test(c) && !cleValide(c) && cleValide(upcE(c))) return '0' + upcE(c);
  return c;
}
const codeAccepte = c => c.length > 0 && c.length <= 80 && !/^[=']|^SANS:|[\u0000-\u001f]/.test(c);

/* ---------- Articles : ce que l'équipe sait + mes envois en attente ---------- */
function nomConnu(code) {
  let nom = equipe.articles[code]?.[0] || '';
  for (const s of attente()) if (s.code === code && (s.renommer || !nom)) nom = s.nom;
  return nom;
}
function totalConnu(code) {
  let t = equipe.articles[code]?.[1] || 0;
  for (const s of attente()) if (s.code === code) t += s.qte - s.qteRecue;
  return arrondi(t);
}
const existeDeja = code => totalConnu(code) > 0;

/* ---------- Échanges avec Google ---------- */
async function appeler(corps) {
  const stop = new AbortController(), t = setTimeout(() => stop.abort(), 40000);
  try {
    // Corps en texte simple : Apps Script n'accepte pas les requêtes CORS « préparées ».
    const r = await fetch(window.API_URL, { method: 'POST', body: JSON.stringify(corps), signal: stop.signal });
    return await r.json();
  } finally { clearTimeout(t); }
}

let enCours = false, refaire = false, echecs = 0, minuterieSync, horsLigne = false;
function planifier(ms) { clearTimeout(minuterieSync); minuterieSync = setTimeout(synchroniser, ms); }

async function synchroniser() {
  if (!session || !window.API_URL) return;
  if (enCours) { refaire = true; return; }
  enCours = true; refaire = false; clearTimeout(minuterieSync);
  const envois = attente().slice(0, 100).map(s => ({
    id: s.id, version: s.version, date: s.date, prenom: s.prenom, code: s.code, nom: s.nom, qte: s.qte, renommer: s.renommer }));
  let suite = 20000;
  try {
    const r = await appeler({ code: session.code, base: equipe.base, depuis: equipe.serie, envois });
    if (r.ok) {
      appliquer(r, envois);
      echecs = 0; horsLigne = false; alerte('');
      if (attente().length) suite = 1500;
    } else if (r.erreur === 'code') {
      $('erreurConnexion').textContent = 'Code d’accès refusé. Vos scans restent gardés sur ce téléphone.';
      session = null; localStorage.removeItem(PREFIXE + 'session'); montrer('connexion');
    } else if (r.erreur === 'ferme') {
      horsLigne = true; suite = 60000;
      alerte('L’inventaire est fermé.' + (attente().length ? ' Des scans n’ont pas été envoyés : prévenez le responsable.' : ''));
    } else throw new Error(r.erreur);
  } catch (e) {
    horsLigne = true;
    suite = Math.min(3000 * 2 ** echecs++, 30000);
  }
  enCours = false;
  afficherEtat();
  if (vue === 'accueil') afficherListe();
  if (vue === 'fiche') completerFiche();
  if (session) planifier(refaire ? 300 : suite);
}

function appliquer(r, envois) {
  if (equipe.base && r.base !== equipe.base) { // tout a été effacé dans le Google Sheet
    for (const s of [...scans.values()]) if (!enAttente(s) && !envois.some(e => e.id === s.id)) oublierScan(s.id);
  }
  if (r.complet) equipe.articles = {};
  for (const [code, nom, total] of r.articles) equipe.articles[code] = [nom, total];
  equipe.base = r.base; equipe.serie = r.serie;
  const envoye = new Map(envois.map(e => [e.id, e]));
  // Les totaux reçus comptent déjà ces scans : les marquer reçus dans la même étape.
  for (const { id } of r.recus) {
    const s = scans.get(id), e = envoye.get(id);
    if (!s || !e) continue;
    s.versionRecue = e.version; s.qteRecue = e.qte;
    if (s.version === e.version) s.renommer = false;
    if (s.qte === 0 && !enAttente(s)) oublierScan(id); else garderScan(s);
  }
  for (const id of r.refus) { const s = scans.get(id); if (s) { s.refuse = true; garderScan(s); } }
  garderEquipe();
}

function afficherEtat() {
  const n = attente().length;
  $('etat').textContent = n ? `${n} en attente` : horsLigne ? 'Hors ligne' : 'Tout est envoyé';
  $('etat').classList.toggle('attente', n > 0);
}

/* ---------- Écrans ---------- */
let vue = '';
const TITRES = { accueil: 'Inventaire 2027', scan: 'Scanner', manuel: 'Taper un code', fiche: 'Article', tableau: 'Tableau final' };
function montrer(v) {
  const avant = vue; vue = v;
  for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== 'v-' + v;
  $('barre').hidden = v === 'connexion';
  $('retour').hidden = v === 'accueil';
  $('titreBarre').textContent = TITRES[v] || '';
  // Le bouton « retour » d'Android ramène à l'accueil au lieu de quitter le site.
  if (v !== 'accueil' && v !== 'connexion' && !history.state?.dedans) history.pushState({ dedans: true }, '');
  if (v !== 'scan' && v !== 'fiche') arreterCamera();
  if (v === 'accueil') { $('quiPrenom').textContent = session.prenom; afficherListe(); }
  if (avant !== v) scrollTo(0, 0);
  afficherEtat();
}
addEventListener('popstate', () => { if (session) montrer('accueil'); });
$('retour').onclick = () => history.state?.dedans ? history.back() : montrer('accueil');

function afficherListe() {
  const miens = [...scans.values()].filter(s => s.qte > 0).sort((a, b) => a.date < b.date ? 1 : -1).slice(0, 30);
  $('liste').replaceChildren(...miens.map(s => {
    const b = el('button'), n = el('span', nomConnu(s.code) || s.nom, 'n');
    const heure = new Date(s.date).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    n.append(el('small', `${codeLisible(s.code)} · ${heure}${s.refuse ? ' · refusé, à refaire' : enAttente(s) ? ' · en attente' : ''}`));
    b.append(n, el('b', nombre(s.qte)));
    b.onclick = () => ouvrirFiche({ code: s.code, scan: s });
    const li = el('li'); li.append(b); return li;
  }));
  if (!miens.length) $('liste').append(el('li', 'Aucun scan pour le moment.', 'vide'));
}

/* ---------- Connexion ---------- */
$('formConnexion').onsubmit = async e => {
  e.preventDefault();
  const prenom = propre($('prenom').value).slice(0, 40), code = $('acces').value.trim(), b = e.submitter || $('formConnexion').querySelector('button');
  const err = $('erreurConnexion');
  if (!prenom) { err.textContent = 'Indiquez votre prénom.'; return; }
  if (!window.API_URL) { err.textContent = 'Le site n’est pas encore relié au Google Sheet.'; return; }
  err.textContent = ''; b.disabled = true; b.textContent = 'Vérification…';
  try {
    const r = await appeler({ code, base: equipe.base, depuis: equipe.serie, envois: [] });
    if (r.ok) {
      appliquer(r, []);
      session = { prenom, code }; ecrire('session', session); $('acces').value = '';
      navigator.storage?.persist?.().catch(() => {});
      horsLigne = false; montrer('accueil'); planifier(100);
    } else err.textContent = r.erreur === 'code' ? 'Code d’accès incorrect.' : r.erreur === 'ferme' ? 'L’inventaire est fermé.' : 'Problème côté Google, réessayez.';
  } catch { err.textContent = 'Pas de connexion. Il faut du réseau pour la première entrée.'; }
  b.disabled = false; b.textContent = 'Entrer';
};
$('changer').onclick = () => { $('prenom').value = session.prenom; $('acces').value = session.code; $('erreurConnexion').textContent = ''; montrer('connexion'); };

/* ---------- Caméra et lecture ---------- */
let flux = null, tour = 0, sonnerie = null, dernier = { code: '', vu: 0 };
const toile = document.createElement('canvas'), dessin = toile.getContext('2d', { willReadFrequently: true });
ZXingWASM.prepareZXingModule({ overrides: { locateFile: f => 'vendor/' + f }, fireImmediately: true })?.catch?.(() => {});
const OPTIONS = { formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'Code128'], tryHarder: true, tryInvert: false, maxNumberOfSymbols: 1 };

function preparerSon() { // iPhone : le son doit être débloqué par un appui
  try { sonnerie ||= new (window.AudioContext || window.webkitAudioContext)(); if (sonnerie.state !== 'running') sonnerie.resume(); } catch { /* sans son */ }
}
function bip() {
  navigator.vibrate?.(70);
  try {
    const o = sonnerie.createOscillator(), g = sonnerie.createGain(), t = sonnerie.currentTime;
    o.frequency.value = 1500; g.gain.setValueAtTime(.35, t); g.gain.exponentialRampToValueAtTime(.001, t + .15);
    o.connect(g).connect(sonnerie.destination); o.start(t); o.stop(t + .15);
  } catch { /* sans son */ }
}
function arreterCamera() { tour++; flux?.getTracks().forEach(t => t.stop()); flux = null; $('video').srcObject = null; }

async function ouvrirScan() {
  preparerSon();
  montrer('scan');
  const moi = ++tour;
  $('cadre').classList.remove('lu');
  $('aideScan').textContent = 'Placez le code-barres dans le cadre';
  try {
    if (!flux || flux.getVideoTracks()[0]?.readyState !== 'live') {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('absente');
      const f = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
      if (moi !== tour) { f.getTracks().forEach(t => t.stop()); return; }
      flux = f;
      const piste = f.getVideoTracks()[0];
      if (piste.getCapabilities?.().focusMode?.includes('continuous')) piste.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      $('video').srcObject = f;
    }
    await $('video').play();
  } catch (e) {
    if (moi !== tour) return;
    $('aideScan').textContent = e.name === 'NotAllowedError'
      ? 'Caméra refusée. Autorisez-la dans les réglages du navigateur, ou tapez le code.'
      : 'Caméra indisponible. Fermez les autres applications qui l’utilisent, ou tapez le code.';
    return;
  }
  lireImages(moi);
}

async function lireImages(moi) {
  let candidat = '', ratés = 0;
  while (moi === tour) {
    const image = photographier();
    let lu = '';
    if (image) {
      try {
        const r = (await ZXingWASM.readBarcodes(image, OPTIONS)).find(x => x.isValid);
        lu = r ? normaliser(r.text) : '';
        ratés = 0;
      } catch { if (++ratés === 5) $('aideScan').textContent = 'Lecture impossible sur ce navigateur. Tapez le code.'; }
    }
    if (moi !== tour) return;
    const t = performance.now();
    if (lu && lu === dernier.code && t - dernier.vu < 1000) { // l'article validé est encore devant la caméra
      dernier.vu = t;
      $('aideScan').textContent = 'Déjà validé. Éloignez-le avant de le rescanner.';
    } else if (lu && lu === candidat) { // deux lectures identiques de suite = lecture sûre
      if (codeAccepte(lu)) {
        tour++; bip(); $('cadre').classList.add('lu');
        await new Promise(ok => setTimeout(ok, 180));
        if (vue === 'scan') ouvrirFiche({ code: lu });
        return;
      }
      $('aideScan').textContent = 'Code non pris en charge : utilisez « Sans code-barres ».';
    } else if (!lu && dernier.code && t - dernier.vu >= 1000) {
      dernier.code = ''; $('aideScan').textContent = 'Placez le code-barres dans le cadre';
    }
    candidat = lu;
    await new Promise(ok => setTimeout(ok, image ? 40 : 120));
  }
}

function photographier() { // seulement la partie visible au centre : plus rapide et plus précis
  const v = $('video'), L = v.videoWidth, H = v.videoHeight, c = $('cadre');
  if (!L || v.readyState < 2) return null;
  const echelle = Math.max(c.clientWidth / L, c.clientHeight / H);
  const l = Math.min(L, c.clientWidth / echelle), h = Math.min(H, c.clientHeight / echelle) * .6;
  const r = Math.min(1, 1280 / l);
  toile.width = Math.round(l * r); toile.height = Math.round(h * r);
  dessin.drawImage(v, (L - l) / 2, (H - h) / 2, l, h, 0, 0, toile.width, toile.height);
  return dessin.getImageData(0, 0, toile.width, toile.height);
}

$('btnScanner').onclick = ouvrirScan;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { arreterCamera(); return; }
  if (vue === 'scan') ouvrirScan();
  planifier(100);
});

/* ---------- Saisie manuelle ---------- */
let codeDouteux = '';
$('btnManuel').onclick = $('btnManuel2').onclick = () => {
  preparerSon(); $('codeManuel').value = ''; $('erreurManuel').textContent = ''; codeDouteux = ''; montrer('manuel'); $('codeManuel').focus();
};
$('formManuel').onsubmit = e => {
  e.preventDefault();
  const brut = $('codeManuel').value.trim();
  const compact = /^[\d ]+$/.test(brut) ? brut.replace(/ /g, '') : brut, code = normaliser(compact);
  if (!codeAccepte(code)) { $('erreurManuel').textContent = 'Ce code n’est pas valable.'; return; }
  if (/^(\d{8}|\d{12,13})$/.test(code) && !cleValide(code) && codeDouteux !== code) {
    codeDouteux = code; $('erreurManuel').textContent = 'Vérifiez les chiffres : il y a sans doute une erreur. Appuyez encore sur « Continuer » si le code est bon.'; return;
  }
  ouvrirFiche({ code });
};
$('btnSansCode').onclick = $('btnSansCode2').onclick = () => { preparerSon(); ouvrirFiche({ code: '' }); };

/* ---------- Fiche article ---------- */
let fiche = null, saisie = '';
function ouvrirFiche({ code, scan = null }) {
  tour++; // la lecture s'arrête, la caméra reste prête
  document.activeElement?.blur?.();
  fiche = { code, scan, touche: false, recherche: false, sansCode: !code, initial: '' };
  saisie = scan ? nombre(scan.qte) : '';
  fiche.vierge = true; // le premier chiffre tapé remplace la valeur affichée
  $('ficheCode').textContent = code ? codeLisible(code) : 'Article sans code-barres';
  $('nom').value = ''; $('infoNom').textContent = ''; $('suggestions').replaceChildren();
  $('libelleQte').textContent = scan ? 'Quantité de ce scan' : 'Quantité à ajouter';
  $('valider').textContent = scan ? 'Enregistrer' : 'Valider';
  $('supprimer').hidden = !scan;
  montrer('fiche');
  if (scan) { fiche.initial = $('nom').value = nomConnu(code) || scan.nom; }
  completerFiche(); afficherQte();
  if (fiche.sansCode) $('nom').focus();
  else if (!fiche.initial) { chercherNom(fiche); synchroniser(); }
}

function completerFiche() { // appelé aussi quand l'équipe envoie du nouveau
  const f = fiche;
  if (f.code && !f.touche) {
    const n = nomConnu(f.code);
    if (n && n !== f.initial) { f.initial = $('nom').value = n; f.recherche = false; $('infoNom').textContent = ''; }
  }
  const code = f.code || codeSansCode($('nom').value);
  const montrerTotal = !f.scan && code && existeDeja(code);
  $('dejaCompte').hidden = !montrerTotal;
  if (montrerTotal) $('dejaCompte').textContent = `Déjà compté : ${nombre(totalConnu(code))}. La quantité sera ajoutée.`;
}

async function chercherNom(f) {
  if (!/^\d{8,14}$/.test(f.code) || !navigator.onLine) { $('infoNom').textContent = 'Article inconnu : tapez son nom.'; return; }
  f.recherche = true; $('infoNom').textContent = 'Recherche du nom…';
  const stop = new AbortController(), t = setTimeout(() => stop.abort(), 2000);
  let nom = '';
  try {
    const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${f.code}.json?fields=product_name,product_name_fr,product_name_tr,brands,quantity`, { signal: stop.signal });
    const p = (await r.json()).product;
    const base = p && (p.product_name_fr || p.product_name || p.product_name_tr);
    if (base) {
      const marque = (p.brands || '').split(',')[0].trim();
      nom = propre([marque && !plier(base).includes(plier(marque)) ? marque : '', base, p.quantity && !base.includes(p.quantity) ? p.quantity : ''].filter(Boolean).join(' '));
    }
  } catch { /* trop long ou absent : saisie à la main */ }
  clearTimeout(t);
  if (fiche !== f || !f.recherche) return;
  f.recherche = false;
  if (f.touche) { $('infoNom').textContent = ''; return; }
  $('nom').value = nom;
  $('infoNom').textContent = nom ? 'Nom trouvé sur Open Food Facts : corrigez-le si besoin.' : 'Article inconnu : tapez son nom.';
}

/* Sans code-barres : même nom (accents et majuscules ignorés) = même ligne, sur tous les téléphones. */
function articlesSansCode() {
  const m = new Map();
  for (const c of new Set([...Object.keys(equipe.articles), ...[...scans.values()].map(s => s.code)])) if (c.startsWith(SANS)) m.set(c, nomConnu(c));
  return m;
}
function codeSansCode(nom) {
  const p = plier(propre(nom));
  if (!p) return '';
  for (const [c, n] of articlesSansCode()) if (n && plier(n) === p) return c;
  return SANS + p;
}

$('nom').oninput = () => {
  fiche.touche = true; $('infoNom').textContent = '';
  if (fiche.sansCode) {
    const p = plier($('nom').value);
    const trouves = p.length < 2 ? [] : [...articlesSansCode().values()].filter(n => n && plier(n).includes(p) && plier(n) !== p).slice(0, 4);
    $('suggestions').replaceChildren(...trouves.map(n => {
      const b = el('button', n); b.onclick = () => { $('nom').value = n; $('suggestions').replaceChildren(); completerFiche(); }; return b;
    }));
  }
  completerFiche();
};
$('nom').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };

for (const t of ['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', '⌫']) {
  const b = el('button', t); b.type = 'button';
  if (t === '⌫') b.setAttribute('aria-label', 'Effacer');
  if (t === ',') b.setAttribute('aria-label', 'Virgule');
  b.onclick = () => {
    if (t === '⌫') saisie = fiche.vierge ? '' : saisie.slice(0, -1);
    else {
      const base = fiche.vierge ? '' : saisie, essai = t === ',' && !base ? '0,' : base + t;
      if (/^\d{1,5}(,\d{0,3})?$/.test(essai)) saisie = essai.replace(/^0+(?=\d)/, '');
    }
    fiche.vierge = false; afficherQte();
  };
  $('clavier').append(b);
}
function afficherQte() { $('qte').textContent = saisie || '1'; $('qte').classList.toggle('defaut', !saisie); }

$('valider').onclick = () => {
  const f = fiche, nom = propre($('nom').value), qte = saisie ? arrondi(parseFloat(saisie.replace(',', '.'))) : 1;
  if (!nom) {
    if (f.recherche) { toast('Recherche du nom, un instant…'); return; }
    $('infoNom').textContent = 'Indiquez le nom de l’article.'; $('nom').focus(); return;
  }
  if (!(qte > 0 && qte <= MAX_QTE)) { toast(f.scan ? 'Pour retirer ce scan, utilisez « Supprimer ».' : 'La quantité doit être supérieure à 0.'); return; }
  const code = f.code || codeSansCode(nom), connu = nomConnu(code);
  const renomme = !!connu && !f.sansCode && f.touche && nom !== connu;
  let ok;
  if (f.scan) ok = enregistrer({ ...scans.get(f.scan.id) || f.scan, qte, nom: renomme ? nom : connu || nom }, renomme);
  else ok = enregistrer({ id: uuid(), version: 0, versionRecue: 0, qteRecue: 0, date: new Date().toISOString(), prenom: session.prenom, code, nom: connu && !renomme ? connu : nom, qte }, renomme);
  if (!ok) return;
  if (f.scan) { toast('Modification enregistrée'); $('retour').click(); return; }
  toast(`${nom} : +${nombre(qte)}, total ${nombre(totalConnu(code))}`);
  dernier = { code, vu: performance.now() + 500 };
  ouvrirScan();
};
$('supprimer').onclick = () => {
  const s = scans.get(fiche.scan.id);
  if (!s || !confirm(`Supprimer ce scan ?\n${s.nom} (${nombre(s.qte)})`)) return;
  if (enregistrer({ ...s, qte: 0 }, false)) { toast('Scan supprimé'); $('retour').click(); }
};

function enregistrer(s, renomme) {
  s.renommer = renomme || (enAttente(s) && !!s.renommer);
  s.version++; delete s.refuse;
  try { garderScan(s); }
  catch { alert('Le téléphone n’a pas pu garder ce scan (mémoire pleine ou navigation privée). Il n’est PAS enregistré.'); return false; }
  afficherEtat(); planifier(800);
  return true;
}
$('etat').onclick = () => { echecs = 0; synchroniser(); };
addEventListener('online', () => { echecs = 0; planifier(300); });

/* ---------- Tableau final ---------- */
let lignes = [];
$('btnTableau').onclick = async () => {
  montrer('tableau');
  lignes = []; $('pages').replaceChildren(); $('imprimer').disabled = $('csv').disabled = true;
  $('infoTableau').textContent = 'Chargement…';
  await synchroniser();
  try {
    const r = await appeler({ code: session.code, action: 'tableau' });
    if (!r.ok) throw new Error(r.erreur);
    lignes = r.lignes.map(([code, nom, total], i) => [i + 1, codeLisible(code), nom, total]);
  } catch { $('infoTableau').textContent = 'Tableau indisponible : vérifiez le réseau, puis réessayez.'; return; }
  const n = attente().length;
  $('infoTableau').textContent = `${lignes.length} article${lignes.length > 1 ? 's' : ''}.` + (n ? ` Attention : ${n} scan(s) de ce téléphone pas encore envoyé(s).` : '') + ' Vérifiez que chaque téléphone affiche « Tout est envoyé ».';
  const ENTETES = ['N°', 'Code produit', 'Nature produit', 'Quantité inventoriée'];
  for (let i = 0; i < Math.max(lignes.length, 1); i += 50) {
    const p = el('div', null, 'page'), t = el('table'), h = el('tr'), th = el('thead'), tb = el('tbody');
    ENTETES.forEach((e, k) => h.append(el('th', e, 'c' + (k + 1)))); th.append(h);
    for (const l of lignes.slice(i, i + 50)) {
      const tr = el('tr'); l.forEach((v, k) => tr.append(el('td', k === 3 ? nombre(v) : v, (k === 2 && v.length > 55) || (k === 1 && v.length > 18) ? 'long' : ''))); tb.append(tr);
    }
    t.append(th, tb); p.append(el('h1', 'INVENTAIRE 2027'), t); $('pages').append(p);
  }
  $('imprimer').disabled = $('csv').disabled = !lignes.length;
};
$('imprimer').onclick = () => print();
$('csv').onclick = () => {
  const q = t => '"' + String(t).replace(/"/g, '""') + '"';
  // ="0123" : Excel garde ainsi le code en texte, avec ses zéros. Le BOM (\uFEFF) préserve les lettres turques.
  const csv = '\uFEFF' + ['INVENTAIRE 2027', 'N°;Code produit;Nature produit;Quantité inventoriée',
    ...lignes.map(([n, c, nom, t]) => [n, q('=' + q(c)), q(nom), nombre(t)].join(';'))].join('\r\n') + '\r\n';
  const a = el('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = 'inventaire-2027.csv';
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};

/* ---------- Démarrage ---------- */
if (history.state?.dedans) history.replaceState(null, '');
if (session) { montrer('accueil'); planifier(100); } else montrer('connexion');
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
