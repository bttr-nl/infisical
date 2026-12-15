# BTTR-fork van Infisical

`bttr-nl/infisical` is een fork van [Infisical/infisical](https://github.com/Infisical/infisical) met één eigen module: **pending secret changes**. We draaien er ons eigen Docker-image van.

## Branchmodel

- `main` = upstream op een release-tag (`v0.X.Y`) plus onze module.
- Upstream komt binnen via een merge van de release-tag in `main`, nooit via rebase. Daardoor blijven de upstream-releases bereikbaar vanaf `main`: de nieuwste upstream-tag die een voorouder van `main` is, is de huidige basis.
- Upstream-bestanden zo min mogelijk aanpassen. Upstream-workflows in `.github/workflows/` nooit aanpassen; uitzetten gaat via de repo-instellingen (zie onder). Onze eigen workflows beginnen met `bttr-`.

## Waar de module staat

Fork-bestanden staan in eigen mappen, zoals upstream dat met `ee/` doet:

- Backend: `backend/src/bttr/pending-secret-change/` (service, DAL, router, schema en de knex-tabeltypes)
- Migratie: `backend/src/db/migrations/20261210120000_pending-secret-changes.ts` (knex leest alleen die map)
- Frontend: `frontend/src/bttr/pending-secret-changes/` met `pages/` (pagina en redirect), `components/` en `hooks/`
- E2e-test: `backend/e2e-test/bttr/pending-secret-changes.spec.ts` met helpers in `pending-secret-changes-utils.ts` ernaast. Draaien:
  ```bash
  make test-api-e2e SPEC=pending-secret-changes
  ```

Autorisatie: klaarzetten, wijzigen en verwijderen vraagt Edit op het secret; apply vraagt van de aanroeper (de deploy-identity) alleen leesrechten (Describe Secret en Read Value).
Apply schrijft elke wijziging met de huidige rechten van wie hem het laatst klaarzette (Create/Edit of Delete); heeft die ze niet meer, of kan die niet meer inloggen (gebruiker niet geaccepteerd of vergrendeld, of geen actief lidmaatschap van de organisatie; dat laatste geldt ook voor een identity), dan faalt de hele apply met 403 en wordt niets geschreven.
Op een pad met een secret approval policy werkt de module niet: klaarzetten en apply falen daar met 400, en bij apply wordt niets geschreven.
Het audit log toont bij apply de aanroeper (de deploy-identity) als actor, omdat de metadata van upstream's audit-events vastligt; wie de wijziging klaarzette staat in de serverlog en in de versiegeschiedenis van het secret.

`npm run generate:schema` schrijft het schema van de tabel naar `backend/src/db/schemas/pending-secret-changes.ts`. Verplaats dat bestand daarna over `backend/src/bttr/pending-secret-change/pending-secret-change-schema.ts` en zet de import van `./models` terug op `@app/db/schemas/models`.

Wijzigingen in upstream-bestanden (hier ontstaan de merge-conflicten):

- `backend/src/server/routes/index.ts`, gemarkeerd met `// bttr: pending secret changes`
- `frontend/src/layouts/OrganizationLayout/components/OrgSidebar/SecretManagerNav.tsx` (menu-item)
- `frontend/src/routes.ts` (routes van de pagina en de redirect)
- `frontend/src/pages/secret-manager/OverviewPage/OverviewPage.tsx` (banner met pending changes boven de secrets-tabel: een import en een JSX-regel, gemarkeerd met `// bttr: pending secret changes`)
- `frontend/src/routeTree.gen.ts`, gegenereerd: los conflicten hierin niet met de hand op. Neem een van beide kanten en laat de TanStack Router Vite-plugin het bestand opnieuw genereren met `npm run build` of `npm run dev` in `frontend/`, en commit het resultaat.

Een PR die bestanden onder `frontend/src/pages/`, `components/`, `views/` of `hooks/api/` raakt (ook verwijderen of verplaatsen) heeft in de beschrijving een regel die begint met `No counterpart:` plus de reden op dezelfde regel nodig, anders faalt upstream's `check-v3-v4-parity.yml` (de v3/v4-pariteitscheck). Wijzigingen alleen onder `frontend/src/bttr/` slaat die check over.

## Release

1. Merge de upstream-PR (zie hieronder) in `main` met "Create a merge commit", nooit squash of rebase. Alleen een merge-commit houdt de upstream-release bereikbaar vanaf `main`; anders vindt de workflow de oude basis en opent hij elke week opnieuw een PR.
2. Tag `main` als `v<upstream>-bttr.<n>`, bijvoorbeeld `v0.167.23-bttr.1`. Volgnummer `n` begint per upstream-versie bij 1.
   ```bash
   git tag v0.167.23-bttr.1 && git push origin v0.167.23-bttr.1
   ```
3. `bttr-release-image.yml` bouwt `Dockerfile.standalone-infisical` voor linux/amd64 en pusht `ghcr.io/bttr-nl/infisical:<tag>` en `:latest`. Opnieuw bouwen kan via "Run workflow" met de tag als input. De workflow weigert een tag op een commit die niet in `main` zit.
4. Deploy het image en pin het op de server op digest (`ghcr.io/bttr-nl/infisical@sha256:...`), niet op de tag: een tag kan verplaatst worden.

Stel in de repo-instellingen een tag-ruleset in op `v*-bttr.*` die aanmaken, wijzigen en verwijderen beperkt tot beheerders. De workflow kan dat niet zelf afdwingen.

## Upstream bijwerken

`bttr-upstream-update.yml` draait elke maandag (06:00 UTC) en handmatig. Is er een nieuwere upstream-release dan de basis van `main`, dan opent hij een PR vanaf `chore/upstream-<tag>`. Upstream-tags haalt hij rechtstreeks bij upstream op in een eigen namespace (`refs/upstream-tags/`), los van de tags in de fork, en de PR vermeldt de commit-SHA van de tag:

- Schone merge: een gewone PR met de release notes, de nieuwe migraties en een checklist.
- Conflicten (of een merge die `.github/workflows` raakt, wat `GITHUB_TOKEN` niet mag pushen): een draft-PR met de bestanden en de commando's om lokaal te mergen.
- Oudere open `chore/upstream-*` PR's van de workflow zelf worden gesloten. PR's vanuit een fork of van een andere auteur tellen niet mee en blijven open.

Bestaat `chore/upstream-<tag>` al zonder open PR (bijvoorbeeld van een gesloten PR met handwerk), dan slaat de workflow over in plaats van de branch te overschrijven. Verwijder de branch of heropen de PR.

PR's die met `GITHUB_TOKEN` zijn geopend starten geen CI. Push een lege commit of sluit en heropen de PR.

`GITHUB_TOKEN` mag geen commits pushen die `.github/workflows` wijzigen. Raakt een upstream-release workflows, dan wordt het daarom altijd een draft-PR om lokaal te mergen. Een GitHub App-token met de `workflows`-permissie zou die fallback overbodig maken; dat is een optie, niet gebouwd.

## Repo-instellingen

- Settings, Actions, General: zet "Allow GitHub Actions to create and approve pull requests" aan, anders kan de workflow geen PR openen.
- Geplande workflows staan in een fork standaard uit: zet ze aan in de Actions-tab. GitHub pauzeert ze na 60 dagen zonder activiteit in de repo; zet ze dan opnieuw aan.
- De 13 upstream-workflows hieronder staan al uit.

## Let op: terug naar upstream

Na onze migratie staat er een migratie in de database die upstream niet kent. Een kaal upstream-image of het officiële `infisical-core`-pakket weigert dan te starten zodra het zelf migraties heeft om uit te voeren. Terug naar upstream kan alleen door eerst onze down-migratie te draaien (met ons image), en daarna pas het upstream-image te starten.

## Upstream-workflows die uit moeten

Staan uit via Actions, workflow, "Disable workflow". Ze draaien in de fork op push, PR of tag en zijn voor ons nutteloos of falen:

| Workflow | Waarom uit |
| --- | --- |
| `release-standalone-docker-img-postgres-offical.yml` | Tag-filter `v0.*.*` matcht ook onze `-bttr.N`-tags; pusht naar Docker Hub/Depot zonder secrets |
| `generate-release-changelog.yml` | Zelfde tag-filter; vraagt OpenRouter- en Slack-secrets |
| `helm-release-infisical-core.yml` | Push naar `main` met gewijzigde Chart.yaml (bij elke upstream-merge); publiceert Helm-charts |
| `publish-fips-toolchain.yml` | Push naar `main`; publiceert een FIPS-testimage dat we niet gebruiken |
| `publish-openapi-spec.yml` | Push naar `main` op `backend/**`; spec-publicatie voor upstream-docs |
| `publish-storybook-chromatic.yml` | PR; vraagt `CHROMATIC_PROJECT_TOKEN` |
| `validate-pr-title.yml` | Eist een beschrijving met kleine letter, botst met onze titels |
| `validate-pr-description.yml` | Eist upstream's PR-template met `## Type` |
| `run-helm-chart-tests-infisical-gateway.yml` | PR op Helm-charts; we gebruiken geen Helm |
| `run-helm-chart-tests-infisical-standalone-postgres.yml` | Idem |
| `validate-upgrade-impact.yml` | PR op upstream's upgrade-impact-data, die wij niet onderhouden |
| `check-docs-style.yml` | Lint op upstream-docs, die wij niet aanpassen |
| `issue-labeler.yml` | Labelt issues voor upstream-producten |

Alleen handmatig of via `workflow_call` te starten, dus onschadelijk: `bump-helm-infisical-core-app-version.yml`, `helm-docs.yml`, `helm-release-infisical-nkp.yml`, `release_helm_gateway.yaml`, `release-freeze-check.yml`.

Aan laten (checken ook onze code): `check-be-ts-and-lint.yml`, `check-fe-ts-and-lint.yml`, `run-backend-tests.yml`, `run-blackbox-tests.yml`, `validate-db-schemas.yml`, `check-migration-file-edited.yml`, `check-non-re2-regex.yml`, `check-dockerfile-pins.yml`, `check-api-for-breaking-changes.yml`, `check-v3-v4-parity.yml`, `check-v4-design-lint.yml`.
