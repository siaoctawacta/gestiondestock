# Documents livrés avec l'application

| Document | Contenu | Public |
|---|---|---|
| [Guide technique](MM-Cosmetiques-Stock-Pro_Guide-technique.pdf) | Architecture, installation sur LWS, site de formation, exploitation et sauvegardes, sécurité, référence technique (code, données, API, règles métier, `.env`), dépannage | Responsable technique, prestataire |
| [Guide d'utilisation](MM-Cosmetiques-Stock-Pro_Guide-utilisateur.pdf) | Manuel de référence illustré, chapitre par chapitre et rôle par rôle | Toutes les équipes des boutiques |
| [Support de formation des utilisateurs](MM-Cosmetiques-Stock-Pro_Support-de-formation.pdf) | Programme et planning, déroulé des modules, exercices, cas pratique, évaluation, passage en production, fiches mémo, émargement, attestation | Formateurs et participants |
| [Dossier de livraison et de recette](MM-Cosmetiques-Stock-Pro_Dossier-de-livraison.pdf) | Bordereau de livraison, notes de version, fiche de mise en service, cahier de recette, suivi des anomalies, procès-verbal de réception, registre des comptes, support | Direction, responsable technique |

Les quatre PDF sont aussi fournis par le workflow GitHub **Archive LWS** (artifact `mm-stockpro-documentation`), avec les archives `mm-stockpro.zip` (production) et `mm-stockpro-formation.zip` (site de formation).

## Mettre à jour les PDF

Les sources sont en HTML dans `src/` (une feuille de style commune, `style.css`). Les captures d'écran du guide (`src/img/`) proviennent du site de formation (mode démo).

```bash
cd docs
npm install          # pdf-lib
npm run build        # régénère les quatre PDF (Playwright + Chromium requis)
node src/build-pdf.cjs guide-technique   # un seul document
```

Polices utilisées : Inter et JetBrains Mono, à installer sur le poste qui génère les PDF.
