# PLAN: računar mora da bude najbolji (korisnik, 2026-12-09)

> „Korisnici neće igrati ako je računar loš. Treba da bude najbolji.“ — cilj iznad svega ostalog u igri.

## Cilj i merilo
Računar dobija više poena od ljudi koji igraju protiv njega. Merilo su prave partije ljudi (local-hands.db,
partije online), ne računar protiv računara (tamo se Sans, Pik i odbrana pogrešno vrednuju).
Pripremljeno: igra protiv računara beleži svaku ruku; `tools/local-hands-report.mjs` poredi čoveka i računar.

## Metoda (važi za svaku fazu)
1. Uzmi prava deljenja ljudi, odigraj svaku mogućnost (igru, licitaciju, skart…), uporedi poene.
2. Uzmi izbor koji je bolji, ugradi ga, proveri na istim deljenjima i u pravoj partiji nedelju dana kasnije.
3. Proveri da li je simulirana odbrana ista kao ljudska (Sans i Pik nisu bili).

## Šta je gotovo
- Licitacija: prva licitacija sa 4 štiha, Betl posle talona (30.11).
- Izbor igre simulacijom: +15 poena po ruci, kazne Sans 50 i Pik 60 (6.12, Pik kazna 9.12).
- Licitacija pretragom bez plafona (+2,6 po deljenju na zapisanim rukama, 6.12).
- Igranje karata: isto kao ljudi; dolazak: pravilo optimalno (30.11).

## Redosled rada (otvoreno)
1. **Prava provera licitacije i izbora igre** (oko 16.12): poeni računara kao nosioca, stare i nove ruke.
   Ako je gore nego pre: plafon licitacije +1 nivo.
2. **Odbrana kao ljudska u simulaciji**: ljudi prate više od računara (Pik 70%, ostale igre ~50%), a brane
   Sans bolje. Simulacija mora da koristi to, inače računar precenjuje igre.
3. **Skart simulacijom** (+3,5 po ruci na zapisima): pretraga bira skart i igru zajedno.
4. **Igra (Igra-X)**: izbor igre i odluka da se kaže Igra još po pravilima — proveriti na zapisima.
5. **Kontra i dolazak** po simulaciji, ne po pravilima, gde zapisi pokažu razliku.
6. **Igranje karata bolje od ljudi**: više uzoraka u pretrazi (sad 150–300), bolja odbrana u simulaciji.
7. **Računar na napuštenom mestu (aiSeat.ts)**: isti izbori kao ostali (sad stara pravila).
8. Svake nedelje: ponoviti izveštaj, pročitati „Utisci“ (vrsta Odlazak = zašto odlaze).

## Pravila koja se ne diraju
- Džentlmenska igra: nikad „dalje“ kad ruka opravdava licitaciju ili Igru.
- Sans nikad sa praznom bojom; Betl pravila sigurnosti (korisnikova).
- Svaka izmena: test na zapisanim rukama pre puštanja, pa provera u pravoj partiji.
