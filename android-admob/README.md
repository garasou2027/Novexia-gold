# Intégration Google AdMob — NOVEXIA XAUUSD PRO AI (APK Android natif)

## Limite technique importante : Web App vs. APK Android
Ce projet est actuellement une **application web** (Vite + TypeScript + Express + Firebase).
Le véritable **Google Mobile Ads SDK** (`com.google.android.gms:play-services-ads`) **ne fonctionne pas directement dans un navigateur web** (Chrome, Safari, Firefox) — Google propose AdSense séparément pour le web.

Par conséquent :
- **Sur le navigateur web** : aucune fausse publicité ni bannière de démonstration n'est affichée. Les réglages Administrateur, le consentement RGPD/UMP, l'exclusion Premium et la protection pendant l'analyse XAUUSD restent actifs.
- **Dans l'APK Android natif** : le pont Kotlin fourni ici (`NovexiaAdMobBridge.kt`) active le véritable SDK Google Mobile Ads + Google UMP.

## Identifiants de test officiels Google utilisés en développement
Source officielle : `https://developers.google.com/admob/android/test-ads`

- App ID Android (test) : `ca-app-pub-3940256099942544~3347511713`
- Bannière adaptative (test) : `ca-app-pub-3940256099942544/9214589741`
- Interstitiel (test) : `ca-app-pub-3940256099942544/1033173712`
- Récompensée (test) : `ca-app-pub-3940256099942544/5224354917`

En mode **Production** depuis le panneau Administrateur (**AdMob & Publicités**), les identifiants de test sont automatiquement rejetés afin d'éviter toute erreur de publication.

## Étapes pour compiler l'APK Android avec le vrai SDK AdMob
1. Créez un projet Android Studio (WebView) ou Capacitor autour du site public Firebase Hosting.
2. Ajoutez les dépendances de `build.gradle.kts.snippet` et le `<meta-data>` de `AndroidManifest.xml.snippet`.
3. Copiez `NovexiaAdMobBridge.kt` dans `app/src/main/java/com/novexia/goldia/admob/`.
4. Placez un `FrameLayout` (`bannerContainer`) **en bas sous le WebView** afin que la bannière ne recouvre jamais les graphiques, signaux ou boutons de trading.
5. Enregistrez `webView.addJavascriptInterface(NovexiaAdMobBridge(this, webView, bannerContainer), "NovexiaAdMobNative")` et exposez le wrapper JS `window.NovexiaAdMobBridge` relié à ces méthodes.
6. Avant de publier sur Google Play ou en APK officiel, créez vos vrais blocs d'annonces dans la console Google AdMob, remplacez `APPLICATION_ID` dans `AndroidManifest.xml`, passez le panneau Admin sur **Production** avec vos vrais identifiants, puis publiez l'APK signé.

## Configuration Server-Side Verification (SSV) pour les publicités récompensées
Afin qu’aucun utilisateur ne puisse forger de tentatives depuis le client :
1. Dans la console **Google AdMob → Blocs d’annonces → Votre bloc Récompensé → Paramètres avancés → Vérification côté serveur (SSV)**, renseignez l’URL publique HTTPS :
   - Soit votre backend Express : `https://VOTRE_DOMAINE/api/saas/admob/ssv-callback`
   - Soit la Cloud Function Firebase v2 : `https://REGION-PROJECT_ID.cloudfunctions.net/adMobSsvCallback`
2. Le pont Android transmet `userId` via `ServerSideVerificationOptions`.
3. Google signe la requête avec ECDSA-SHA256 (`key_id` + `signature`) ; le serveur vérifie la signature avec les clés publiques officielles `https://www.gstatic.com/admob/reward/verifier-keys.json`, déduplique sur `transaction_id`, et crédite **exactement +1 tentative** dans `signal_credits/{userId}` / `ad_reward_events/{transaction_id}`.

