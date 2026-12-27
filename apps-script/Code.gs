/**
 * INVENTAIRE 2027 - partie serveur (Google Apps Script lié au Google Sheet).
 * Le code d'accès est demandé par le menu « Inventaire > Installer » et rangé
 * dans les propriétés du script : il n'apparaît jamais dans ce fichier.
 */
var TITRE = 'INVENTAIRE 2027';
var ENTETES_SCANS = ['Identifiant', 'Date', 'Prénom', 'Code', 'Nom', 'Quantité', 'Version', 'Série'];
var ENTETES_INVENTAIRE = ['N°', 'Code produit', 'Nature produit', 'Quantité inventoriée'];
var FORMATS_SCANS = ['@', 'dd/MM/yyyy HH:mm:ss', '@', '@', '@', 'General', '0', '0'];
var FORMATS_INVENTAIRE = ['0', '@', '@', 'General'];
// Un scan supprimé garde sa ligne avec la quantité 0 : son identifiant ne peut pas revenir.

/* ---------- Menu du Google Sheet ---------- */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Inventaire')
    .addItem('Installer / changer le code d’accès', 'installer')
    .addItem('Mettre à jour le tableau maintenant', 'forcerInventaire')
    .addSeparator()
    .addItem('Tout effacer (après les essais)', 'toutEffacer')
    .addItem('Fermer l’inventaire', 'fermer')
    .addToUi();
}

function installer() {
  var ui = SpreadsheetApp.getUi();
  var rep = ui.prompt('Code d’accès', 'Choisissez le code que l’équipe tapera (8 caractères minimum) :', ui.ButtonSet.OK_CANCEL);
  if (rep.getSelectedButton() !== ui.Button.OK) return;
  var code = rep.getResponseText().trim();
  if (code.length < 8) { ui.alert('Code trop court : 8 caractères minimum. Recommencez.'); return; }
  preparer_(code);
  ui.alert('C’est prêt. Les onglets « Scans » et « Inventaire » sont créés.');
}

function preparer_(code) {
  var props = PropertiesService.getScriptProperties();
  props.setProperty('CLASSEUR', SpreadsheetApp.getActiveSpreadsheet().getId());
  props.setProperty('CODE', code);
  if (!props.getProperty('BASE')) props.setProperty('BASE', Utilities.getUuid());
  var scans = onglet_('Scans');
  scans.getRange(1, 1, 1, 8).setValues([ENTETES_SCANS]).setFontWeight('bold');
  scans.setFrozenRows(1);
  var inv = onglet_('Inventaire');
  inv.getRange(1, 1).setValue(TITRE).setFontWeight('bold').setFontSize(16);
  inv.getRange(2, 1, 1, 4).setValues([ENTETES_INVENTAIRE]).setFontWeight('bold');
  inv.setFrozenRows(2);
  inv.setColumnWidth(1, 50); inv.setColumnWidth(2, 140); inv.setColumnWidth(3, 380); inv.setColumnWidth(4, 150);
  supprimerDeclencheurs_();
  ScriptApp.newTrigger('majInventaire').timeBased().everyMinutes(1).create();
  forcerInventaire();
}

function toutEffacer() {
  var ui = SpreadsheetApp.getUi();
  var rep = ui.prompt('Tout effacer', 'Tous les scans seront supprimés définitivement. Tapez EFFACER pour confirmer :', ui.ButtonSet.OK_CANCEL);
  if (rep.getSelectedButton() !== ui.Button.OK || rep.getResponseText().trim() !== 'EFFACER') return;
  viderScans_();
  ui.alert('Tout est effacé. L’inventaire peut commencer.');
}

function viderScans_() {
  avecVerrou_(function () {
    var f = onglet_('Scans');
    if (f.getLastRow() > 1) f.getRange(2, 1, f.getLastRow() - 1, 8).clearContent();
    PropertiesService.getScriptProperties().setProperty('BASE', Utilities.getUuid());
    SpreadsheetApp.flush();
    ecrireInventaire_();
  });
}

function fermer() {
  forcerInventaire();
  PropertiesService.getScriptProperties().deleteProperty('CODE');
  supprimerDeclencheurs_();
  SpreadsheetApp.getUi().alert('Inventaire fermé : plus aucun téléphone ne peut lire ni envoyer. Le tableau reste dans ce fichier.');
}

function supprimerDeclencheurs_() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
}

/* ---------- Appels des téléphones ---------- */

function doGet() { return json_({ ok: true, message: 'Service inventaire en ligne' }); }

function doPost(e) {
  try {
    var req = JSON.parse(e.postData.contents);
    var props = PropertiesService.getScriptProperties();
    var attendu = props.getProperty('CODE');
    if (!attendu) return json_({ ok: false, erreur: 'ferme' });
    if (String(req.code || '').trim() !== attendu) {
      Utilities.sleep(1000); // freine les essais au hasard
      return json_({ ok: false, erreur: 'code' });
    }
    if (req.action === 'tableau') return json_({ ok: true, lignes: totaux_(lireScans_()) });
    return json_(synchroniser_(req, props));
  } catch (err) {
    console.error(err && err.stack || err);
    return json_({ ok: false, erreur: 'serveur' });
  }
}

function synchroniser_(req, props) {
  var envois = Array.isArray(req.envois) ? req.envois.slice(0, 200) : [];
  var bilan = { recus: [], refus: [] };
  var lignes = envois.length
    ? avecVerrou_(function () { return enregistrer_(envois, bilan); })
    : lireScans_();
  var base = props.getProperty('BASE');
  var serie = serieMax_(lignes);
  var depuis = Number(req.depuis) || 0;
  var complet = !depuis || req.base !== base || depuis > serie;
  var changes = {};
  // ">=" et non ">" : une lecture faite pendant une écriture sera ainsi complétée au tour suivant.
  if (!complet) lignes.forEach(function (l) { if (l.serie >= depuis) changes[cle_(l.code)] = true; });
  var articles = totaux_(lignes, true).filter(function (a) { return complet || changes[cle_(a[0])]; });
  return { ok: true, base: base, serie: serie, complet: complet, recus: bilan.recus, refus: bilan.refus, articles: articles };
}

function enregistrer_(envois, bilan) {
  var f = onglet_('Scans');
  var lignes = lireScans_();
  var serie = serieMax_(lignes) + 1;
  var parId = {}, noms = {}, modifiees = {}, nouvelles = [];
  lignes.forEach(function (l) { parId[cle_(l.id)] = l; if (l.nom) noms[cle_(l.code)] = l.nom; });

  envois.forEach(function (brut) {
    var s = verifier_(brut);
    if (!s) { bilan.refus.push(String(brut && brut.id)); return; }
    bilan.recus.push({ id: s.id, version: s.version });
    var l = parId[cle_(s.id)];
    if (l && l.version >= s.version) return; // déjà reçu : rien à refaire
    var k = cle_(l ? l.code : s.code);
    var connu = noms[k];
    var nom = connu && !s.renommer ? connu : s.nom;
    if (l) {
      l.qte = s.qte; l.version = s.version; l.nom = nom; l.serie = serie;
      modifiees[cle_(l.id)] = l;
    } else {
      s.nom = nom; s.serie = serie;
      parId[cle_(s.id)] = s; lignes.push(s); nouvelles.push(s);
    }
    noms[k] = nom;
    if (connu && connu !== nom) lignes.forEach(function (x) {
      if (cle_(x.code) === k && x.nom !== nom) { x.nom = nom; x.serie = serie; modifiees[cle_(x.id)] = x; }
    });
  });

  Object.keys(modifiees).forEach(function (k) {
    if (modifiees[k].ligne) ecrire_(f, modifiees[k].ligne, [modifiees[k]]);
  });
  if (nouvelles.length) ecrire_(f, Math.max(f.getLastRow(), 1) + 1, nouvelles);
  SpreadsheetApp.flush();
  return lignes;
}

function verifier_(b) {
  if (!b || typeof b !== 'object') return null;
  var id = String(b.id || ''), code = String(b.code || '').trim(), qte = Number(b.qte), version = Number(b.version);
  var nom = propre_(b.nom, 120), prenom = propre_(b.prenom, 40), date = new Date(b.date);
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id) || !code || code.length > 140 || /^[='\u0000-\u001f]/.test(code)) return null;
  if (!nom || !isFinite(qte) || qte < 0 || qte > 99999 || !(version >= 1)) return null;
  if (isNaN(date.getTime())) date = new Date();
  return { id: id, date: date, prenom: prenom, code: code, nom: nom, qte: arrondi_(qte), version: version, renommer: !!b.renommer };
}

// Un texte commençant par = + - @ ' pourrait être pris pour une formule.
function propre_(t, max) {
  return String(t || '').normalize('NFC').replace(/\s+/g, ' ').replace(/^[\s=+\-@']+/, '').trim().slice(0, max);
}

/* ---------- Lecture / écriture des onglets ---------- */

function lireScans_() {
  var f = onglet_('Scans'), n = f.getLastRow() - 1;
  if (n < 1) return [];
  var res = [];
  f.getRange(2, 1, n, 8).getValues().forEach(function (v, i) {
    if (v[0] === '' || v[3] === '') return;
    res.push({ ligne: i + 2, id: String(v[0]), date: v[1], prenom: String(v[2]), code: String(v[3]), nom: String(v[4]),
      qte: Number(v[5]) || 0, version: Number(v[6]) || 0, serie: Number(v[7]) || 0 });
  });
  return res;
}

function ecrire_(f, ligne, scans) {
  assezDeLignes_(f, ligne + scans.length - 1);
  // Le format texte est posé AVANT les valeurs, sinon les zéros du début seraient perdus.
  f.getRange(ligne, 1, scans.length, 8)
    .setNumberFormats(scans.map(function () { return FORMATS_SCANS; }))
    .setValues(scans.map(function (s) { return [s.id, s.date, s.prenom, s.code, s.nom, s.qte, s.version, s.serie]; }));
}

/** [[code, nom, total]...] dans l'ordre du premier scan. */
function totaux_(lignes, avecZeros) {
  var ordre = [], par = {};
  lignes.forEach(function (l) {
    var k = cle_(l.code);
    if (!par[k]) { par[k] = [l.code, l.nom, 0]; ordre.push(par[k]); }
    par[k][1] = l.nom || par[k][1];
    par[k][2] = arrondi_(par[k][2] + l.qte);
  });
  return avecZeros ? ordre : ordre.filter(function (a) { return a[2] > 0; });
}

/** Déclencheur : chaque minute, ne réécrit le tableau que si des scans ont changé. */
function majInventaire() {
  avecVerrou_(function () {
    var p = PropertiesService.getScriptProperties();
    if (p.getProperty('INVENTAIRE_A_JOUR') !== p.getProperty('BASE') + '/' + serieMax_(lireScans_())) ecrireInventaire_();
  });
}

function forcerInventaire() { avecVerrou_(ecrireInventaire_); }

function ecrireInventaire_() {
  var scans = lireScans_(), f = onglet_('Inventaire');
  var lignes = totaux_(scans).map(function (a, i) {
    return [i + 1, a[0].indexOf('SANS:') === 0 ? 'SANS CODE' : a[0], a[1], a[2]];
  });
  if (f.getLastRow() > 2) f.getRange(3, 1, f.getLastRow() - 2, 4).clearContent();
  if (lignes.length) {
    assezDeLignes_(f, lignes.length + 2);
    f.getRange(3, 1, lignes.length, 4)
      .setNumberFormats(lignes.map(function () { return FORMATS_INVENTAIRE; }))
      .setValues(lignes);
  }
  SpreadsheetApp.flush();
  var p = PropertiesService.getScriptProperties();
  p.setProperty('INVENTAIRE_A_JOUR', p.getProperty('BASE') + '/' + serieMax_(scans));
}

function assezDeLignes_(f, n) {
  var max = f.getMaxRows();
  if (n > max) f.insertRowsAfter(max, n - max + 200);
}

function onglet_(nom) {
  var c = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('CLASSEUR'));
  return c.getSheetByName(nom) || c.insertSheet(nom);
}

function avecVerrou_(action) {
  var verrou = LockService.getScriptLock();
  verrou.waitLock(25000);
  try { return action(); } finally { verrou.releaseLock(); }
}

function serieMax_(lignes) { return lignes.reduce(function (m, l) { return Math.max(m, l.serie); }, 0); }
function cle_(t) { return 'k' + t; }
function arrondi_(n) { return Math.round(n * 1000) / 1000; }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
