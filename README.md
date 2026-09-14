# Print Manager

Enkel nettleserapp for å legge ut bilder på utskriftsark: velg arkstørrelse, samle bilder i Media, dra dem ut på arkene, sett størrelse og utsnitt, og skriv ut ett og ett ark eller alle.

**Bruk den her:** https://krth8.github.io/print-manager/

## Slik fungerer det

Når du starter, velger du standard arkstørrelse. Panelet har tre faner:

- **Media:** bildebanken. Bilder du drar hit eller velger, legges bare i Media. Dra et bilde ut på et ark, eller trykk + for å plassere det automatisk. Et merke viser om bildet er plassert (✓) og hvor mange ganger (×3).
- **Ark:** standard arkstørrelse, marg og avstand, liste over arkene med utskrift og PDF per ark, auto-arrangering, oppløsning og nytt prosjekt.
- **Innstillinger:** innstillingene for bildet du har valgt. Fanen åpnes når du trykker på et bilde: størrelse, utsnitt og beskjæring, rotering, flytting til et annet ark, duplisering og «Fyll arket».

Slipper du bilder rett på arkene, havner de både i Media og på arkene, plassert automatisk.

På mobil ligger fanene i en skuff nederst. Hold inne på et bilde i Media for å dra det ut på et ark.

## Funksjoner

- Hvert ark kan ha egen størrelse og har egne knapper for auto-arrangering, utskrift og PDF, så du får én jobb per ark
- Auto-arranger fyller arkene så tett som mulig og roterer bilder bare når det gir mer plass
- Dra bilder fritt rundt med snapping, også over til et annet ark eller et nytt ark
- Varsler om overlapp, bilder utenfor marg og lav oppløsning (DPI)
- Skriv ut direkte eller last ned PDF i 150/300/600 DPI, med ulike arkstørrelser i samme PDF
- Angre og gjør om, pluss hurtigtaster

Alt kjører lokalt i nettleseren, og bildene lastes ikke opp noe sted.

## Utskrift

Velg **faktisk størrelse / 100 % skalering** og samme papirformat i utskriftsdialogen, ellers blir målene feil.

## Utvikling

Ren HTML, CSS og JavaScript uten byggesteg. Kjør en statisk server i mappen:

```bash
npx serve .
```
