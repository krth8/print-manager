# Print Manager

Enkel nettleserapp for å legge ut bilder på utskriftsark: velg arkstørrelse, samle bilder i Media, dra dem ut på arkene, sett størrelse og utsnitt, og skriv ut ett og ett ark eller alle.

**Bruk den her:** https://krth8.github.io/print-manager/

## Slik fungerer det

Når du starter, velger du standard arkstørrelse. Panelet har fire faner:

- **Media:** bildebanken. Bilder du drar hit eller velger, legges bare i Media. Dra et bilde ut på et ark, eller trykk + for å plassere det automatisk. Et merke viser om bildet er brukt (✓) og hvor mange ganger (×3).
- **Ark:** standard arkstørrelse, marg og avstand, liste over arkene, auto-arrangering og nytt prosjekt.
- **Innstillinger:** innstillingene for bildet du har valgt. Fanen åpnes når du trykker på et bilde:
  - størrelse og passepartout, som legger til ekstra per akse slik at 10×15 blir 10,5×15,5 cm
  - utsnitt med navigator: dra rammen i miniatyren for å panorere, og zoom med glidebryteren
  - rotering, flytting til et annet ark, duplisering og «Fyll arket»
- **Utskrift:** oppløsning, skjærelinjer, skriv ut eller PDF av alle ark, eller én jobb per ark.

Slipper du bilder rett på arkene, havner de både i Media og på arkene, plassert automatisk.

På mobil ligger fanene i en skuff nederst:
- Hold inne på et bilde i Media for å dra det ut på et ark.
- Knip med to fingre for å zoome.
- Dra over arket for å panorere.
- Trykk på et bilde for å velge det. Et valgt bilde kan flyttes.

## Funksjoner

- Hvert ark kan ha egen størrelse og egne knapper for auto-arrangering, utskrift og PDF
- Auto-arranger fyller arkene så tett som mulig og roterer bilder bare når det gir mer plass
- Dra bilder fritt rundt med snapping, også over til et annet ark eller et nytt ark
- Varsler om overlapp, bilder utenfor marg og lav oppløsning (DPI)
- Skriv ut direkte eller last ned PDF i 150/300/600 DPI, med ulike arkstørrelser i samme PDF
- Angre og gjør om, pluss hurtigtaster

Alt kjører lokalt i nettleseren, og bildene lastes ikke opp noe sted.

## App (PWA)

Print Manager kan installeres som app og virker uten nett etter første besøk.

- **Chrome / Edge / Android:** trykk «Installer Print Manager» under Ark, eller bruk installer-ikonet i adressefeltet.
- **iPhone / iPad:** Del → «Legg til på Hjem-skjerm».
- **Android:** når appen er installert, kan du dele bilder fra galleriet rett til Media.
- **Desktop:** når appen er installert, kan du høyreklikke et bilde og velge «Åpne med» Print Manager.

## Utskrift

Velg **faktisk størrelse / 100 % skalering** og samme papirformat i utskriftsdialogen, ellers blir målene feil.

## Utseende

Alle farger, pastelltoner, radier, skygger og fonter ligger som variabler i `theme.css`. `style.css` bruker bare disse variablene, så hele utseendet kan endres fra én fil.

## Utvikling

Ren HTML, CSS og JavaScript uten byggesteg:

- `index.html` – struktur
- `theme.css` – designvariabler
- `style.css` – komponenter
- `icons.js` – SVG-ikoner
- `app.js` – logikk

Kjør en statisk server i mappen:

```bash
npx serve .
```
