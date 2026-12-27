# Inventaire 2027

Site mobile temporaire pour compter un magasin à plusieurs. Site statique + Google Sheet (Apps Script).

- `config.js` : adresse `/exec` de l'application web Apps Script.
- `apps-script/Code.gs` : à coller dans le Google Sheet (Extensions > Apps Script).
- Le code d'accès et les données ne sont **jamais** dans ce dépôt : ils restent dans le compte Google.
- Lecture des codes-barres : [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) (licence MIT, copie dans `vendor/`).

## Installer le serveur
1. Google Sheet vide > Extensions > Apps Script : coller `Code.gs`, enregistrer.
2. Recharger le Sheet > menu « Inventaire » > « Installer / changer le code d'accès ».
3. Apps Script > Déployer > Nouveau déploiement > Application web ; exécuter en tant que « Moi », accès « Tout le monde ».
4. Copier l'adresse `/exec` dans `config.js`.

## Tout désactiver
1. Vérifier que chaque téléphone affiche « Tout est envoyé », puis exporter le tableau.
2. Sheet > menu « Inventaire » > « Fermer l'inventaire ».
3. Apps Script > Déployer > Gérer les déploiements > Archiver.
4. GitHub > Settings > Pages > Unpublish site (ou supprimer le dépôt).
