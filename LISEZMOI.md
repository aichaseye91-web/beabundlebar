# Bea Bundle Bar — Guide

## 1. Ce qu'il y a dans le dossier

```
bea-bundle-bar/
├── server.js          ← le "cerveau" du site (ne pas renommer)
├── config.env         ← mot de passe + clés de paiement (SECRET)
├── data/
│   ├── site.json      ← nom du site, textes, produits (modifiés depuis /admin)
│   └── orders.json    ← les commandes
└── public/            ← les pages du site
    ├── index.html, style.css, app.js     (boutique)
    ├── admin.html, admin.css, admin.js   (espace modérateur)
    ├── merci.html                        (page après paiement)
    └── uploads/                          (photos envoyées)
```

Ouvre le dossier entier dans Sublime Text : **File → Open Folder**.

## 2. Lancer le site sur ton ordinateur

1. Installe **Node.js** (version 18 ou plus) : https://nodejs.org → bouton « LTS ».
2. Ouvre `config.env` et change `ADMIN_PASSWORD=changemoi` par ton propre mot de passe.
3. Ouvre un terminal dans le dossier :
   - Windows : dans l'Explorateur, clic dans la barre d'adresse du dossier, tape `cmd`, Entrée.
   - Mac : clic droit sur le dossier → « Nouveau terminal au dossier ».
4. Tape : `node server.js`
5. Ouvre **http://localhost:3000** (boutique) et **http://localhost:3000/admin** (modérateur).

Aucune installation de module n'est nécessaire.

## 3. Espace modérateur (/admin)

- **Page de garde** : choisis une photo → le fond est supprimé automatiquement (IA gratuite qui tourne dans ton navigateur). Tu compares avant/après, puis « Publier sans fond » ou « Publier l'original ». Jusqu'à 6 photos défilent comme un carrousel. ★ = mettre en premier.
- **Nom & textes** : change le nom du site quand tu veux (ex : « Bea Beauty »), le sous-titre, la couleur rose, les frais de livraison, les catégories, WhatsApp…
- **Produits** : ajoute / modifie / supprime. Les photos produits gardent leur fond.
- **Commandes** : liste des commandes, change le statut (payée, expédiée, livrée…).

## 4. Paiements

| Moyen | Passe par | Ce qu'il te faut |
|---|---|---|
| Wave | API Wave Business (direct) | Un compte **Wave Business** |
| Orange Money (+ Free Money) | CinetPay | Un compte marchand **CinetPay** |
| Carte Visa / Mastercard (Djamo inclus) | CinetPay | Le même compte CinetPay, option carte activée |
| À la livraison | — | Rien, fonctionne déjà |

Une carte Djamo est une carte Visa : elle passe donc par le paiement par carte, il n'y a pas d'API « Djamo » à brancher.

### Wave
1. Ouvre un compte Wave Business (business.wave.com) avec tes documents d'entreprise.
2. Portail Wave Business → **Développeurs** → crée une **clé API** avec l'accès « Checkout ».
3. Colle-la dans `config.env` : `WAVE_API_KEY=wave_sn_prod_...`
4. (Recommandé) Toujours dans Développeurs, ajoute un **webhook** vers `https://TON-SITE/api/webhook/wave`, événement `checkout.session.completed`, et copie le secret dans `WAVE_WEBHOOK_SECRET=`.

### CinetPay (Orange Money + cartes)
1. Inscris-toi sur cinetpay.com et fais valider ton compte marchand.
2. Dans le back-office → **Intégrations**, récupère ton **API KEY** et ton **SITE ID**.
3. Colle-les dans `config.env` (`CINETPAY_API_KEY=` et `CINETPAY_SITE_ID=`).
4. Mets `PAYS=SN` (Sénégal) ou `PAYS=CI` (Côte d'Ivoire).
5. Demande à CinetPay d'activer le paiement par carte si ce n'est pas fait.

> CinetPay propose aussi Wave : si tu ne veux qu'un seul compte, tu peux faire passer Wave par CinetPay. Demande-moi et j'adapte le code.

**Important :** les paiements ne marchent qu'une fois le site **en ligne** (Wave et CinetPay doivent pouvoir renvoyer le client vers ton site). En local, seul « À la livraison » fonctionne jusqu'au bout.

## 5. Mettre le site en ligne

Il faut un hébergeur qui accepte **Node.js** (un hébergement « HTML seulement » ne suffit pas) :
- **Render.com** ou **Railway.app** : simple. Choisis un « Web Service », commande de démarrage `node server.js`, et ajoute un disque persistant pour garder `data/` et `public/uploads/`.
- **Un VPS** (Hostinger, OVH, Contabo…) : le plus économique sur la durée.

Ensuite :
1. Mets `SITE_URL=https://ton-domaine.com` dans `config.env` (ou dans les « variables d'environnement » de l'hébergeur).
2. Utilise obligatoirement **HTTPS** (fourni gratuitement par Render / Railway).

## 6. Sécurité
- Ne publie jamais `config.env` (ni sur GitHub, ni ailleurs).
- Les prix sont recalculés par le serveur : un client ne peut pas modifier le prix dans son navigateur.
- Une commande n'est marquée « payée » qu'après vérification directe auprès de Wave / CinetPay.
- L'outil de suppression du fond (@imgly/background-removal) est sous licence AGPL : gratuit à utiliser, mais lis les conditions si ton site devient une grosse activité commerciale.
