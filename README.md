# Print Manager

Enkel nettleserapp for å legge ut bilder på et utskriftsark: velg arkstørrelse, dra inn bilder, sett størrelse og utsnitt på hvert bilde, og få plass til så mange som mulig.

**Bruk den her:** https://krth8.github.io/print-manager/

## Funksjoner

- Standard arkformat (A3/A4/A5/A6, Letter, fotopapir eller egendefinert), marg og avstand mellom bilder
- Hvert ark kan overstyre størrelsen og har egne knapper for auto-arrangering, utskrift og PDF, så du får én jobb per ark
- Legg til tomme ark med egen størrelse og dra bilder over dit
- Dra inn, velg eller lim inn bilder
- Størrelse per bilde (10×15, 13×18, passbilde osv. eller egendefinert), bildet beskjæres automatisk til å fylle rammen
- Beskjæring: dobbeltklikk bildet, dra for å flytte utsnittet og scroll for å zoome
- Auto-arranger fyller arkene så tett som mulig og kan rotere bilder for å få plass til flere
- Dra bilder fritt rundt med snapping, også over til et annet ark
- «Fyll arket» legger inn kopier av et bilde til arket er fullt
- Varsler om overlapp, bilder utenfor marg og lav oppløsning (DPI)
- Skriv ut direkte eller last ned PDF i 150/300/600 DPI
- Angre og gjør om, pluss hurtigtaster

Alt kjører lokalt i nettleseren, og bildene lastes ikke opp noe sted.

## Utskrift

Velg **faktisk størrelse / 100 % skalering** og samme papirformat i utskriftsdialogen, ellers blir målene feil.

## Utvikling

Ren HTML, CSS og JavaScript uten byggesteg. Åpne `index.html` eller kjør en statisk server:

```bash
npx serve .
```
