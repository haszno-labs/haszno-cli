# haszno-cli

[English](README.md) | **Magyar**

[![@haszno/cli on npm](https://img.shields.io/npm/v/%40haszno%2Fcli)](https://www.npmjs.com/package/@haszno/cli)
[![GitHub stars](https://img.shields.io/github/stars/haszno-labs/haszno-cli)](https://github.com/haszno-labs/haszno-cli)

**Haszno** parancssori felület — kezeld a dropshipping adataidat a terminalból.

> Egyszeri bejelentkezés konfigurálja a CLI-t **és** az MCP szervert egyaránt.  
> Webhely: [haszno.com](https://haszno.com)

[**Haszno Intelligence**](https://haszno.com/hu/adat-api) · A Haszno Adat-API katalógusában piaci árakat, ártörténetet, keresési trendeket és domainadatokat találsz.

---

## Mit tud?

| Terület | Parancs | Útmutató |
|---|---|---|
| Bolt és rendelések | `haszno orders list`, `haszno orders late` | [Webshop](https://docs.haszno.com/hu/webshop.html) |
| Termékek és árazás | `haszno products price-plan` | [Automatizmusok](https://docs.haszno.com/hu/automations.html) |
| Beszállítói katalógus | `haszno catalogue search` | [Beszállítók](https://docs.haszno.com/hu/suppliers.html) |
| Készlet és utánrendelés | `haszno restock`, `haszno stock count` | [Utánrendelés](https://docs.haszno.com/hu/restock.html) |
| Webshop-szerkesztő | `haszno webshop` | [Webshop](https://docs.haszno.com/hu/webshop.html) |
| Piaci és SEO-adatok | `haszno data keyword "téli gumi"` | [Adat-API](https://docs.haszno.com/hu/data-api.html) |
| Marketing | `haszno mail-templates`, `haszno ads` | [Marketing](https://docs.haszno.com/hu/marketing.html) |
| Levélküldés | `haszno mailer` | [Haszno Mail](https://docs.haszno.com/hu/mail.html) |
| Stúdió: képek és videók | `haszno media create` | [Stúdió](https://docs.haszno.com/hu/studio.html) |
| Figyelők és automatizmusok | `haszno watchers`, `haszno rules list` | [Automatizmusok](https://docs.haszno.com/hu/automations.html) |
| Időpontfoglalás | `haszno booking status` | [Időpontfoglalás](https://docs.haszno.com/hu/booking.html) |
| Étterem és edzőterem | `haszno restaurant site`; edzőterem: `haszno tool ls fitness` | [Étterem](https://docs.haszno.com/hu/restaurant.html) |
| Számlák | `haszno szamlazo` (egyelőre tesztszámlák), `haszno szamlazzhu` | [Számlák](https://docs.haszno.com/hu/invoices.html) |
| Boltbiztonság | `haszno security` | [Boltbiztonság](https://docs.haszno.com/hu/shop-security.html) |
| Telepítések | `haszno deploy` | [Telepítések](https://docs.haszno.com/hu/deployments.html) |

Kezdd ezzel: `haszno today`. Parancsot keresel? `haszno capabilities "melyik rendelés késik"`. Nincs hozzá saját parancs? A `haszno tool ls <szó>`
megkeresi a hosztolt MCP-szerver eszközét. Minden, amit a Haszno tud: [Mit tud a Haszno?](https://docs.haszno.com/hu/capabilities.html).

---

## Telepítés

### Ajánlott: megosztott telepítő (CLI + MCP + skill egyszerre)

```bash
# A három haszno-labs csomag egyszerre telepíthető a megosztott installer szkripttel:
curl -fsSL https://raw.githubusercontent.com/haszno-labs/haszno-skill/main/install.sh | bash
```

### Kézi telepítés

```bash
npm install -g @haszno/cli
```

Vagy a legfrissebb forrás a GitHubról:

```bash
npm install -g github:haszno-labs/haszno-cli
```

### Automatikus CLI-frissítés (Linux, systemd)

Felhasználói npm-prefixbe globálisan telepített CLI-nél egyszer futtasd: `haszno update enable`.
Egy felhasználói időzítő hatóránként ellenőrzi a nyilvános npm-nyilvántartást, kis véletlenített késleltetéssel.
Csak újabb, kompatibilis stabil `@haszno/cli` verziót telepít (0.x esetén csak javítókiadást), sudo és npm telepítési szkriptek nélkül.
A letöltött csomagot telepítés előtt összeveti a Haszno CLI GitHub-kiadás SHA-512 ellenőrzőösszegével.
Az MCP szervert, a Claude Code-ot és a szerkesztő háttérfigyelőjét nem frissíti és nem indítja újra.
Állapot: `haszno update status`. Kikapcsolás: `haszno update disable`.
Az időzítő a systemd felhasználói példányával együtt fut; a kimaradt ütemezett ellenőrzés a következő induláskor pótolható.

Ha az npm-en újabb verzió van (új 0.x alverzió is, amelyet az időzítő nem telepít), a CLI egy parancs után egyetlen
sort ír a stderr-re, naponta legfeljebb egyszer. `--json` módban, terminál nélkül és CI-ben nem szól;
a `HASZNO_NO_UPDATE_NOTICE=1` változóval kikapcsolható.

## SEO- és piaci adatok (`haszno data`)

A parancsok Data API-kreditet használnak; az árukat a súgó mutatja (`haszno data --help`).

```bash
haszno data keyword "téli gumi"                    # nehézség és havi keresés
haszno data results "téli gumi" --limit 10         # mely boltok jelennek meg rá
haszno data ai-shops "téli gumi" --country SK      # mely boltokat ajánlják az AI-asszisztensek
haszno data domain bolt.hu                         # egy domain áttekintése
haszno data competitors bolt.hu
haszno data gap bolt.hu versenytars.hu             # amire a versenytárs megjelenik, te nem
haszno data backlinks bolt.hu
haszno data prices 5901234123457                   # piaci árak vonalkód alapján
haszno data find "bosch fúró"                      # termék név alapján: vonalkód, boltok, ársáv
haszno data offers 5901234123457                   # minden bolt ajánlata és szállítási díja (vonalkód vagy termék URL)
haszno data offers-bulk 5901234123457 4006381333931 # 1–100 vonalkód, megtalált termékenként 1 kredit
cat eans.txt | haszno data offers-bulk -           # ugyanez, vonalkódok a stdin-ről
haszno data price-gaps --sort percent --limit 20   # legnagyobb árkülönbségek (--group products|tyres)
haszno data usage                                  # kreditfelhasználás (ingyenes)
haszno data offers 5901234123457 --csv > arak.csv  # a fő lista CSV-ben; a forrás és a költség a stderr-re

# Friss oldalellenőrzés (1 kredit, write kulcs kell)
haszno data check https://bolt.hu/termek           # elindítja és megvárja (--timeout 120, másodperc)
haszno data check https://bolt.hu/termek --no-wait # csak elindítja
haszno data task <id>                              # állapot és eredmény, ingyenes

# Parancs keresése feladat alapján, saját szavakkal (a `capabilities search <q>` is működik)
haszno capabilities "versenytárs árak"
haszno capabilities "késik a rendelés" --offline   # csak a CLI-ben keres: kapcsolat és bejelentkezés nélkül

# Jobb Google-helyezés: útmutató az AI-ügynöködnek és egy oldal ellenőrzése
haszno google guide
haszno google check https://bolt.hu/termek/x --type product

# Árfigyelés (nem használ kreditet; az add, a remove és a beállítás módosítása write kulcsot kér, --yes nélkül fut)
haszno data watch add 5901234123457                # 1–500 vonalkód
haszno data watch list
haszno data watch events --limit 20
haszno data watch remove 5901234123457
haszno data watch settings --email on --postback https://bolt.hu/hook   # --postback none: kikapcsolás
```

A szöveges kimenetben az időbélyegek helyi időben, az ezresek tagolva jelennek meg; a `--json` és a `--csv` nyers marad.
A `--csv` nem használható a `--json` vagy a `--fields` mellett. Az `= + - @` jellel kezdődő szöveges cellák elé `'` kerül
(táblázatkezelő-képlet elleni védelem).

## Minden boltod, termékszövegek, utánrendelés

```bash
haszno today                                    # az öt legsürgősebb teendő az összes boltodból, a folytató paranccsal vagy oldallal
haszno approvals                                # mi vár a döntésedre (ügynökök kérései, árak, rendelések), linkkel; dönteni a weboldalon lehet
haszno stores [--period 7|30|90|365]            # minden bekötött bolt: rendelések az előző időszakhoz mérve, bevétel, Google-helyezések, teendők
haszno stores show 3                            # egy bolt: forgalom, legkelendőbb termékek, minden mért keresés
haszno stores diagnose [3] [--period 7|30]      # miért változott a forgalom: a tények, mit jelenthetnek, és mit nem sikerült megnézni
haszno stores texts list 3 --band bad --sort score-asc     # termékek SEO-pontszámmal (--q, --page)
haszno stores texts show 3 17                   # az élő szövegek, mi javítható, és a textsVersion
haszno stores texts save 3 17 --seo-title "…" --description @uj.txt        # csak előnézet
haszno stores texts save 3 17 --seo-title "…" --description @uj.txt --texts-version <v> --yes    # mentés az élő boltba
haszno stores texts bulk preview 3 szovegek.json   # akár 50 termék új szövegei: csak előnézet, kiír egy operationId-t
haszno stores texts bulk save 3 <operationId> [--yes]     # pontosan az előnézet szövegeit menti (van még: bulk status, bulk undo)
haszno restock [--list reorder|soon|dont|low-data] [--limit 20]            # mi fogy ki, és mennyit rendelj
haszno restock orders [--status draft]          # a beszerzéseid
haszno restock draft p12=40 p15 [--yes]         # beszerzési piszkozat beszállítónként; a beszállítónak nem megy ki semmi
haszno orders late [--all]                      # továbbított rendelések, amelyeket a beszállító nem adott fel időben
haszno returns [--status pending]               # visszaküldési és elállási kérések; dönteni a weboldalon lehet
haszno reviews [--status pending] [--max-rating 2]         # mit írtak a vevők a termékeidről
haszno google topic pelda.hu [--part google|ai]            # bármilyen cég oldala: hol áll a saját témájában, és kik vezetik (akár 2 perc, napi keret)
```

A termékszövegek bekötött Medusa-, WooCommerce- és Shopify-boltnál működnek. A `bulk preview` fájlja egy lista (vagy `{"items": [...]}`):

```json
[{ "productId": 17, "textsVersion": "<a texts show --json kimenetéből>", "seoTitle": "…", "description": "…", "seoDescription": null }]
```

A `null` törli a SEO-szöveget. Az előnézet 24 óráig érvényes. A `bulk save --yes` biztonságosan ismételhető: elveszett válasz után ugyanazzal
az operationId-vel kérdez újra, és egy terméket sem ment kétszer. 1-es kilépési kóddal végződik, amíg valami hátravan vagy elutasították (a
JSON-válasz ekkor is a kimeneten van). A hosszú leírásokat az előnézet előtt egészben beolvassa; ha ez nem sikerül, a kimenet megnevezi a termékeket (`cutTexts`,
`"incomplete": true`), és az előnézet 1-es kilépési kóddal végződik (`texts_incomplete`): ne hagyd jóvá, nézd meg újra. A `bulk undo` előnézetet készít a lecserélt szövegek visszaállításához; az új operationId-vel mentheted.
A `today` és a `stores diagnose` kiírja, mit nem sikerült beolvasni: az ismeretlen, nem pedig rendben lévő. A `google topic` kiírja a forrását:
a Haszno-index helyei nem Google-helyezések. Az új témamérésnek napi kerete van, a tiéd és egy mindenkié közös (`daily_limit`: próbáld
holnap); az utóbbi napok mérését újra felhasználja, az nem számít bele. A parancsot egyszer küldi el: elveszett válasz után az a próba már
számíthatott a keretbe, ezért várj pár percet az ismétlés előtt.

Mindegyik tud `--json` kimenetet, és bolt-tokent (`haszno_…`) kér; a `texts save`, a `texts bulk` (az előnézetük is), a `google topic` és a `draft --yes` írási jogút.
A hiányzó bevétel és a soha nem mért helyezés nem 0-ként jelenik meg; a 0. helyezés azt jelenti: mértük, de nincs a találatok
között. Az ismeretlen figyelmeztető kód változatlanul látszik. A `save` nem ment (`texts_changed`, 1-es kilépési kód), ha a
termék a beolvasás óta megváltozott a boltban. A `restock` tokennel nem tartalmazza a bekötött boltok saját eladásait.
A hosszú listát lapokban olvassa be. Ami így sem fér bele (nagyon hosszú lista vagy beszerzés), azt a kimenet kiírja, a `--json`
pedig `"incomplete": true` mezőt ad; a `draft --yes --json` mindig `"created": true` választ ad, ha a piszkozatok létrejöttek.

## A napi csomagolás

```bash
haszno pack                                     # csomagolásra váró rendelések, a legrégebbi elöl, kinél van nyitva, és mi készült el
haszno pack labels                              # nyomtatásra váró címkék, a ma kinyomtatottak, és a címke nélküli rendelések
haszno pack labels --print [--yes]              # legfeljebb 50 címke egy PDF-ben, kinyomtatottnak jelölve; kiírja a fájl címét
haszno pack done 1201 1202 [--yes]              # becsomagolva; az `undo` visszateszi őket
haszno pack close mpl [--yes]                   # napi zárás annál a futárnál, amelyik kéri (MPL); nem vonható vissza
```

A `done` és az `undo` az első oszlop azonosítóját kéri, nem a rendelésszámot. A rendelés állapota nem változik, és senki nem kap értesítést. A PDF-eket
kulccsal nem lehet letölteni: a kiírt cím abban a böngészőben nyílik meg, ahol be vagy jelentkezve a Hasznóba. Minden írás `--yes` nélkül csak előnézet,
egyszer megy el, és 1-es kilépési kóddal végződik, ha valami kimaradt. Ezek a parancsok címkét nem rendelnek és nem törölnek.

## Leltár

```bash
haszno stock count 3 leltar.csv                 # soronként kód;darab: kiírja az eltéréseket, a bolt nem változik
haszno stock count 3 --scan                     # vonalkódolvasóval: soronként egy kód, az ismételt kód eggyel több; vége: Ctrl+D
haszno stock count 3                            # a megkezdett leltár (a kollégáiddal és a weboldallal közös) a bolthoz mérve
haszno stock count 3 --yes --list-version <v>   # beírja a megszámolt darabokat a boltba; ezt a sort az előnézet írja ki
```

Csak WooCommerce-bolttal működik. Az elválasztó `;`, `,` vagy tabulátor; kettőnél több oszlopnál fejléc kell a kódhoz (`vonalkód`, `ean`, `cikkszám`, `termékkód`) és a
megszámolt darabhoz (`darab`, `mennyiség`, `számolt`, `talált`). Két oszlopnál elég, ha a darabszám fejléce ismert, és ott a `készlet` is jó: több oszlopnál az lehet a nyilvántartott készlet is, ezért ott a `számolt` oszlopot olvassuk be mellőle, és ha nincs ilyen, a fájlt nem fogadjuk el. A kimenet kiírja, melyik oszlopot olvastuk be. Az azonos kódú sorok összeadódnak. A kódot a bolt **cikkszámai (SKU)** között keresi, ezért a vonalkód csak akkor
található, ha a boltban az a cikkszám. Az ismeretlen vagy több termékhez tartozó kódot kiírja, és nem találgat (1-es kilépési kód). Amit nem számoltál meg, ahhoz
nem nyúl. Az előnézet tételei a megkezdett leltárban maradnak, amely a kollégáiddal közös; eldobni itt lehet: https://haszno.com/app/leltar.
Ezért a mentés csak azt írja be, amit láttál: a `--yes` mellé kell az előnézet `--list-version` értéke (kivéve egy félbeszakadt mentés folytatását), és ha a leltár
azóta megváltozott, semmit nem ír be. A `leltar.csv --yes` egy lépésben csak akkor ír, ha a megkezdett leltárban nincs más, mint ami a fájlban. A megrendelt, de még a polcon álló darabot ne számold bele: azt a bolt már levonta.
A beolvasásokat küldés előtt elmenti ezen a gépen (`~/.config/haszno/`), és semmit nem számol kétszer: bezárt terminál vagy megszakadt kapcsolat után a `--scan`
onnan folytatja. Ami egy percnél később ér fel, és eltér a bolttól, azt újra meg kell számolni, mert közben fogyhatott belőle. Aminek a küldése több mint 6 napja szakadt félbe, azt nem küldi újra, hanem kiírja. A fájlban nincs időpont, ezért a számait
mostaninak veszi. Visszavonás 24 órán belül: https://haszno.com/app/leltar.

## Ismert sérülékenységek, CI-hez is

```bash
haszno security                                 # a figyelt oldalak és a nyitott hibáik
haszno security plan 7                          # mi frissíthető a 7-es oldalon, és hogyan sikerült az utolsó javítás
haszno security --fail-on high --site 7         # CI: magas vagy kritikus; `--fail-on critical`: csak kritikus
```

| Kilépési kód a `--fail-on` mellett | Jelentés |
|---|---|
| 0 | Minden oldalt beolvastunk és összevetettünk, és nincs nyitott ilyen hiba |
| 3 | Van nyitott ilyen hiba |
| 4 | Nem sikerült megnézni, vagy nem teljesen: nincs kapcsolat, elutasított kulcs, nem válaszoló vagy még össze nem vetett bolt, 3 napnál régebbi összevetés, 3 napnál (WooCommerce, naponta olvassuk) vagy 7 napnál (npm-lista, a builded küldi) régebbi csomaglista, ismeretlen súlyosságú hiba, túl hosszú válasz, nincs figyelt oldal. Ez sosem jelenti, hogy minden rendben |
| 2 | Érvénytelen kapcsolóérték |

Az npm-lista olyan friss, amilyen a build, amelyik beküldte: az ellenőrzés előtt küldd be. Amelyik csomagról nincs sérülékenységi adat (fizetős bővítmény, vagy ami nem a nyilvános npm-ből jön), az nem vethető össze: a kimenet kiírja a számukat, a kilépési kódot nem változtatják.
Javítást a bejelentkezett tulajdonos indíthat: https://haszno.com/app/boltbiztonsag.

## Kreditkorlátok

A `haszno credits limits` megmutatja a folyamatok azonosítóját, a havi fogyást, a korlátokat és az újraindulás idejét. Minden parancshoz használható a `--json`.
A módosításhoz `billing.manage` jogosultság kell. A szigorítás azonnali. Emelés, leállításról figyelmeztetésre váltás vagy törlés esetén add át a kiírt linket a tulajdonosnak. A módosítás jóváhagyásra vár.

A korlát alapból havi, a `--per day` kapcsolóval napi. A `--watch` csak figyelmeztet, a `--stop` le is állít; egyik nélkül a meglévő korlát marad, amilyen, az új leállít.
A `--person` után azonosítót vagy egyértelmű nevet adhatsz meg. Nélküle a korlát mindenkire vonatkozik.
Az `all` minden kreditet lefed. Az `agents` és a `paid` az egész bolt napi korlátai. Az `off` nullára állítja a korlátot.

```sh
haszno credits limits --json
haszno credits limit set blue:voice 20_000 --per day --person 7 --watch
haszno credits limit set agents 500
haszno credits limit off studio:video
haszno credits limit remove studio:video
```

## Figyelők — mit találtak a napi átnézések

```bash
haszno watchers [--kind dragulas] [--limit 20]  # melyik figyelő van bekapcsolva, milyen költségekkel számolnak, és a nyitott találatok (más néven: figyelok)
haszno watchers on google szezon [--yes]        # bekapcsolás; kikapcsolás: `off`
haszno watchers costs [--payment-fee 1,5] [--shipping 490] [--yes]   # mennyibe kerül egy fizetés (%) és egy csomag (nettó Ft); amit nem adsz meg, marad
haszno watchers run                             # átnézés most (10 percenként egyszer)
haszno watchers dismiss 12 15 [--yes]           # „most nem”: ezek 30 napig nem jönnek vissza
haszno watchers act dragulas 12                 # a javaslat előnézete, és a parancs, amely a tulajdonost kéri:
haszno watchers act dragulas 12=5690 --yes      # a kérés a tulajdonos jóváhagyására vár
haszno watchers act elfekvo 21 22 --percent 20 [--yes]
```

Figyelők: `csomag` (elakadt csomag), `utanrendeles`, `hirdetes` (veszteséges hirdetés), `haszon` (minden költséggel együtt veszteséges termék), `dragulas`
(drágult a beszerzés), `google` (kevesebb Google-kattintás), `kulcsszo` (keresett szó, ami hiányzik a termék oldaláról), `kozel` (termék közvetlenül az
első Google-oldal mögött), `kategoria` (keresett kategória rendes szöveg nélkül), `hianyzo` (keresett termék, ami a boltodban nincs, a Haszno katalógusában van),
`bolti_kereses` (keresés a hasznós webshopodban, amire nem volt találat), `eredmeny` (mit hozott négy hét alatt egy új termékszöveg), `kepleiras` (termékkép leírás
nélkül), `szezon` (közelgő ünnep), `visszakuldes` (gyakran visszajön), `kifogyott_masnal`, `elfekvo`.
A legtöbb csak szól; amit ezeknél tenni lehet, azt bejelentkezve egy gomb intézi itt: https://haszno.com/app/figyelok

A lista és a `run` kivételével minden csak előnézet, amíg nincs ott a `--yes`. Az `act` magától nem hajt végre semmit: `--yes` kapcsolóval a kérés a tulajdonos
Jóváhagyás oldalán vár, a linkjét a kimenet kiírja (`--json`: `"pending": true`). Használható: `utanrendeles` (`<id>` vagy `<id>=<darab>`), `haszon` és
`dragulas` (`<id>=<a találatban mutatott új ár>`, a `--yes` mellé kötelező), `hirdetes` (`<id>`, a Haszno-feedből hirdetett termék) és `elfekvo`
(`--percent 10|15|20|30`). A listán kívül mindhez írási jogú kulcs kell, az előnézetekhez is.

## Levélsablonok

```bash
haszno mail-templates                           # a sablonjaid a Haszno Mailben (más néven: levelsablonok)
haszno mail-templates starters                  # kész levelek kiindulásnak
haszno mail-templates get 5                     # tagolás a blokkok azonosítóival, verzió, utolsó módosítások (--json: a teljes dokumentum)
haszno mail-templates create "Üdvözlő levél" --starter welcome     # vagy --copy-of 5; egyik nélkül üres
haszno mail-templates edit 5 --base-version 7 --ops @muveletek.json      # azonnal módosítja a vázlatot (--group, --client)
haszno mail-templates check 5 [--links]         # mit kell javítani, mielőtt kimegy
haszno mail-templates preview 5 [--vars '{"first_name":"Anna"}'] [--html level.html]
haszno mail-templates variants 5 --base-version 7 --title "Két tárgy" --variants @valtozatok.json   # a tulajdonos választ
haszno mail-templates undo 5 --change 8         # vagy --group <azonosító>: egy kérés minden módosítása
haszno mail-templates publish 5                 # előnézet; utána --expected-version 7 --yes kéri a tulajdonostól a közzétételt
haszno mail-templates guide                     # blokkok, műveletek, tanácsok (angolul)
```

A `create`, az `edit`, a `variants` és az `undo` kérdés nélkül írja a vázlatot; a kimenő levelek továbbra is a közzétett verziót használják. Ha ugyanazt a mezőt
közben más átírta, az `edit` nem ment (`template_changed`): olvasd be újra a sablont. Közzétenni csak a tulajdonos tud. Az `--ops`, a `--variants` és a `--vars`
értéke JSON, `@fájl` vagy `-` lehet.

## Feltöltés: kép erről a gépről

```bash
haszno upload termek.jpg                        # kiírja a kép nyilvános címét (--json: {"id", "url", "path"})
haszno upload fejlec.png --purpose mail_image   # levélhez: soha nem WebP lesz belőle, mert azt az Outlook nem mutatja
```

JPEG, PNG, WebP, GIF, AVIF vagy TIFF, legfeljebb 4 MiB; a típust a tartalom dönti el, nem a fájl neve. Írási jogú kulcs kell hozzá. A fájl csak arra a
Haszno-szerverre megy, amelyik a CLI-ben be van állítva, egy egyszer használható címen, amelyet a parancs nem ír ki. Ettől semmi nem lesz közzétéve.
HTML-dizájn: `haszno webshop own-designs upload`.

## Oldalak: HTML, Markdown vagy SVG, linkkel

```bash
haszno page publish riport.html                 # privát oldalként menti; az utolsó sor a linkje
riport-keszites | haszno page publish - --title "Heti riport" --slug heti --replace
haszno page list
haszno page get workspace/heti -o heti.html
haszno page edit workspace/heti --old "Első hét" --new "Második hét"
haszno page versions workspace/heti
haszno page restore workspace/heti r1           # a versions által kiírt változatazonosítóval
haszno page open workspace/heti                 # megnyitja, vagy kiírja a linket
haszno page look workspace/heti                 # megnézi telefonon és gépen: kép, hibák, kilógó elemek (vagy: riport.html; ego-browser kell hozzá)
haszno page delete workspace/heti               # rákérdez; --yes: kérdés nélkül
```

A cím alapból a fájl `<title>` eleme vagy a Markdown első címsora, a slug a cím ékezetek nélkül, a projekt a `workspace` (`--project <id>`, az azonosítók: `haszno page list --json`).
A `publish` csak a `--replace` kapcsolóval ír felül meglévő oldalt. Az `edit` csak akkor ment, ha minden régi szöveg pontosan egyszer szerepel. Terminál nélkül a `restore` és a `delete` megköveteli a `--yes` kapcsolót.
Az oldal egyetlen, legfeljebb 900 KB-os fájl. A HTML elszigetelt keretben fut: csak beágyazott CSS és JavaScript, a képek `data:` címként; külső fájl, `fetch`, űrlap és `localStorage` nincs.
A `page look` parancsnál csak tesztadatot használj. A `fill` lépéshez kötelező az `--out <mappa>`: a képen látszhat a beírt adat. Ilyenkor a jelentés elrejti az oldalról érkező szöveget.
Alapból csak a tulajdonos látja az oldalt. Linkes megosztást és meghívást az oldal „Megosztás” ablakában állíthat be, a CLI-ben nem. A módosításhoz a tulajdonos írási jogú kulcsa kell; munkatársi,
csapat- és tesztkulcs nem jó.

## Képek és videók Haszno-kreditből

A `haszno media` képet és videót generál a Haszno Stúdióban (Higgsfield-modellekkel). **Pénzbe kerül**: a fiók Haszno-kreditjéből megy. Semmit sem kell telepíteni, és a kész alkotás a fiókod Stúdiójában is megvan: <https://haszno.com/app/kreativ-studio>.

```bash
haszno media                                             # legutóbbi alkotások, modellek, mennyi keret maradt
haszno media create "white coffee maker on a marble counter, soft morning light" --image ./kave.jpg
haszno media create "slow push-in, steam rising" --model seedance-2.5 --image ./kave.jpg \
  --aspect 9:16 --seconds 8 --out ./videok
haszno media create "a bright modern kitchen" --swap background --video <kész videó címe> --image ./konyha.jpg
haszno media get 12 --wait --out ./videok
```

A `create` kiírja az árat, és rákérdez. Szkriptben add meg a `--yes` kapcsolót, a `--max <Ft>` pedig az egész hívás felső határa; `--json` mellett `--yes` nélkül csak az árat írja ki, és 1-es kóddal lép ki. Kép: `marketing-image` (termékfotóból is), `soul-2` (csak szövegből). Videó: `seedance-2.5`, `kling-4.5`, `muse-video-2`. A `--swap background|character` a boltod egyik kész videóján cseréli ki a hátteret vagy a szereplőt egy képre. A sikertelen alkotás ára visszakerül a Stúdió-egyenlegre. Az ügynököknek és a parancssornak napi kerete van a kreditekre, a bejelentkezett tulajdonosnak nincs. A tulajdonos író jogú kulcsa kell hozzá.

## Mailer: levélküldés a saját domainedről

A Resend helyett, ugyanazzal a kérésformátummal. Ahol a `resend` csomagot használod, csak két változó más:

```bash
haszno mailer env --write .env                  # beállítja a RESEND_BASE_URL sort, a többihez nem nyúl
# RESEND_API_KEY: a Haszno API-kulcsod (Haszno Mail terület), innen: https://haszno.com/app/api-kulcsok; a CLI sosem írja ki
```

A terminálból:

```bash
haszno mailer status                            # domainek, havi felhasználás, egyenleg
haszno mailer domains add bolt.hu               # kiírja a beállítandó DNS-rekordokat
haszno mailer domains verify <id>               # elindítja az ellenőrzést, kb. egy perc; még: list, get <id>, delete <id>
haszno mailer send --from "Bolt <info@bolt.hu>" --to anna@pelda.hu --subject "Szia" --text @level.txt   # megmutatja a levelet, és megkérdez
haszno mailer send … --html @level.html --attach szamla.pdf --at 2027-01-15T09:00 --yes                 # időzítve, kérdés nélkül
haszno mailer emails list [--page 2]            # még: get <id>, cancel <id>, reschedule <id> --at <idő>
haszno mailer webhooks add https://bolt.hu/hook --events email.delivered,email.bounced   # még: list, test <id>, calls <id>, delete <id>
haszno mailer stats --days 30
```

A `--to`, `--cc`, `--bcc`, `--reply-to` és `--attach` ismételhető, a címek vesszővel is felsorolhatók. A `--html` és a `--text`
értéke szöveg, `@fájl` vagy `-` (szabványos bemenet). Az `--at` helyi idő, hacsak nem `Z` vagy időeltolás van a végén. Egy levél a
mellékletekkel együtt kb. 3 MB lehet. A `--dry-run` csak megmutatja a levelet. Terminál nélkül a `send` és a `delete` `--yes`
kapcsolót kér (különben 1-es kilépési kód).

Minden `send` `Idempotency-Key`-t küld, ezért a CLI elveszett válasz után biztonságosan megismétli. Ha így sem sikerül, a hiba
megadja a kulcsot: ugyanazt a parancsot `--idempotency-key <kulcs>` kapcsolóval futtasd újra, és a levél csak egyszer megy ki.
Ha elfogyott az egyenleg, `credit_limit` (HTTP 402) a válasz; feltöltés: https://haszno.com/app/api-egyenleg.

## Modulok be- és kikapcsolása agenttel

A Haszno app menüje a bekapcsolt modulokat követi. Egy üres munkaterületen („Agenttel indulok”) az agent rakja össze:

```bash
haszno modules show                 # minden modul: menüben van-e, mit ad, mivel szerkeszthető
haszno modules on webshop           # bekapcsolás — a Webshop menü azonnal megjelenik az appban
haszno modules show webshop         # a modul szerkesztő parancsai, MCP-eszközei és első lépései
haszno modules off webshop --yes    # kikapcsolás (fizetett időszak a végéig fut)
```

Fizetős modulnál (pl. időpontfoglaló) próbaidő alatt azonnal bekapcsol, különben fizetési linket ad — a modul a fizetés
után jelenik meg. Rövid nevek: `booking`, `szalon`, `rendelo`, `etterem`, `dropshipping`, `edzoterem`.

## Önéletrajzom kitöltése agenttel

A haszno.com/shop/oneletrajzom oldal mezőit az agent is kitöltheti; a nyitott oldal magától frissül.

```bash
haszno oneletrajz show                                   # a tárolt profil
haszno oneletrajz set --headline "Frontend fejlesztő, 5 év" --skills "TypeScript,React,SQL" --sectors it
haszno oneletrajz set --add-skills "Docker"              # hozzáadás a meglévő készségekhez
haszno oneletrajz sectors                                # a --sectors érvényes értékei
```

Csak a megadott mezők változnak. A profilt (és az adatkezelési hozzájárulást) a felhasználó hozza létre az oldalon;
a hozzájárulást és az automatikus jelentkezést csak ő kapcsolhatja.

## Irányított indulás, ellenőrzés, kiegészítés

```bash
haszno init                 # bejelentkezés, hosztolt MCP a Claude Code / Codex / Cursor alá, skill telepítése
haszno doctor --fix         # hitelesítő fájl jogosultsága, hiányzó vagy hibás MCP-bejegyzés javítása (--yes: kérdés nélkül)
eval "$(haszno completion bash)"   # vagy: zsh; fish: haszno completion fish > ~/.config/fish/completions/haszno.fish
```

Az `init` minden változtatást megmutat és egyenként rákérdez (`--yes` mindet jóváhagyja); terminál nélkül `--yes`
nélkül semmit sem módosít (az első bejelentkezéshez ott `HASZNO_EMAIL` és `HASZNO_PASSWORD` kell). A hosztolt MCP-hez
bolt-token kell; ez az agent saját konfigurációs fájljába kerül, `*.haszno-backup-*` mentés után. Meglévő `haszno`
bejegyzést az `init` nem ír felül; a `doctor --fix` csak a hibásat cseréli. A skill lépés a közös telepítőt futtatja
(`curl … install.sh | bash`). Elavult CLI esetén a `doctor --fix` csak a frissítő parancsot írja ki.

## Visszajelzés és csillag

```bash
haszno feedback "A késő rendeléseknél látszódjon a beszállító" --kind otlet   # hiba, otlet vagy dicseret
haszno star                        # csillag a három nyilvános kódtárra, majd rövid visszajelzés a csapatnak
```

Mindkettő pontosan kiírja, mi megy el, és megvárja az igent (`--yes` annak az ügynöknek, amelyik ezt már megkapta). Az üzenetben
a szöveged, a csillagozott kódtárak, a CLI és a Node verziója és az operációs rendszer van, a GitHub-neved nincs, és a Haszno-kulcsodat sem küldjük el. Választ a
`feedback --email` címére kapsz. A `star` a GitHub `gh` programját használja, bejelentkezve; nélküle a linkeket írja ki. A csillagért
nem jár semmi. A tizedik sikeres parancs után a CLI egyszer szól erről; kikapcsolás: `HASZNO_NO_STAR_NOTICE=1`.

## Súgó felhasználóknak és agenteknek

- `haszno help` — gyors kezdés; `haszno --help` — az összes parancs.
- `haszno help products list` — részletes súgó egy alparancshoz.
- `haszno help --json` — verziózott, offline parancslista. Például a `haszno help products list --json` az alparancs argumentumait, opcióit és további alparancsait adja vissza.

## Dokumentáció a terminálból

Bejelentkezés nem kell, és a CLI nem küld hitelesítő adatot; csak a `https://docs.haszno.com` címet hívja.

```bash
haszno docs search webhook                    # oldal, szakasz és részlet (--lang hu|en|sk|de|ro, --limit 1–20)
haszno docs read errors --section error-codes # egy szakasz sima Markdownként, csőbe irányítható
haszno docs list --json                       # oldalak és szakaszazonosítók
```

Ha a szerver linket küld, az API-hiba egy `Dokumentáció:` sorral zárul (`--json` esetén `docs` mező).

```bash
haszno docs open errors        # oldal (név, oldal#szakasz vagy keresőszavak) megnyitása; --print: csak a cím
haszno docs search webhook --refresh
```

A letöltések a `~/.cache/haszno/docs` mappába kerülnek, egy óra után ETaggel újraellenőrződnek, és hálózat nélkül
megjegyzéssel a helyi másolat használható.

## Új rendelések és saját szabályok

```bash
haszno orders watch --interval 30 --json   # csak olvas, új rendelésenként egy JSON-sor; Ctrl-C (legalább 15 mp)
haszno rules create --name "Kis haszon" --trigger manual --condition 'marginPct lt 8' \
  --action notify --text '{name}: {margin}%'                # előnézet; létrehozás: --yes
```

A `watch` az indulás után megjelenő rendeléseket írja ki, `429`/`5xx` esetén vár (a `Retry-After` fejlécet betartja);
a legújabb rendeléseket olvassa (bolt-tokennel 20-at, API-kulccsal 50-et), és szól, ha kimaradhatott valami. Saját szabály (hagyományos API-kulcs):
triggerek `feed_import`, `market_price`, `manual`; mezők `stock`, `marginPct`, `priceGross`, `costNet`,
`marketMinGross`, `supplierId`, `recommendedChange`; operátorok `lt lte gt gte eq neq changed`; műveletek
`propose_price` (`--strategy quote|floor`, `--max-change-pct`), `unlist`, `list`, `notify` (`--text`).

## Hibák és újrapróbálás

A `GET` kéréseket hálózati hiba, időtúllépés, `5xx` és `429` után a CLI megismétli; a Haszno MCP-szerverén át olvasó parancsokat is, időtúllépés után viszont nem. Írást csak `429` után küld újra
(a szerver ilyenkor elutasította; a `Retry-After` értéket legfeljebb 10 mp-ig várja ki). Ha egy írás hálózati hibával,
időtúllépéssel vagy `5xx`-szel végződik, az eredménye bizonytalan: ismétlés előtt olvasással ellenőrizd. A `data check`
és a `mailer send` `Idempotency-Key`-t küld, ezért biztonságosan ismételhető. Az elfogyott napi keret miatti `429`-et (`credit_limit`,
`daily_spend_cap`) a CLI nem ismétli: kiírja, mikor újul meg (UTC éjfél, helyi időben).

## Hitelesítés — kétféle mód

A CLI automatikusan választja ki a módot a megadott credential alapján.

### 1. mód — Bolt-token (ügynök-hozzáférés, `haszno_` előtag)

A bolt-tokenek `haszno_` előtaggal kezdődnek. Szinte minden parancs működik velük; a `read` token semmit nem módosíthat.
Néhány régebbi parancshoz hagyományos kulcs kell, ezek `session_required` hibával azonnal megállnak, HTTP-hívás nélkül. Ilyen például: javaslatok
jóváhagyása, elutasítása és visszavonása (a tulajdonos dönt a https://haszno.com/app/jovahagyas oldalon), `products apply-prices`
(helyette `price-plan` és `price-apply`), a szabályok és beállítások módosítása, feed-import. A legtöbbre a `haszno tool` ad másik
utat: [mi működik bolti tokennel](https://docs.haszno.com/hu/cli.html#shop-token).

Bolt-tokent a Haszno webalkalmazásban lehet igényelni: **API-kulcsok**:
- Hatókörök: `read`, módosításhoz `write`; a kulcs területekre is szűkíthető
- Lejárat: 90 nap
- Kulcsot a böngészőben a `haszno login` közben, az API-kulcsok oldalon, vagy e-mail-címmel és jelszóval (`haszno login --password`) hozhat létre

A tokent az **ajánlott** környezeti változóval adja meg:

```bash
export HASZNO_API_TOKEN=haszno_xxxxxxxxxxxxxxxxxxxx
haszno proposals list
haszno proposals propose --product-id 42 --price 4990 --reason "piaci igazítás"
```

### 2. mód — Hagyományos API-kulcs (teljes hozzáférés)

Minden `haszno_` előtag nélküli credential `x-api-key` fejlécként kerül
továbbításra, pontosan a korábbi módnak megfelelően. Minden parancs elérhető.

### Bejelentkezés (konfig fájlba menti)

```bash
haszno login
```

Megnyit egy jóváhagyó oldalt a böngészőben, és legfeljebb 20 percig vár. AI-ügynök a háttérben is futtathatja, és
továbbadhatja a linket, ami a stderr-re kerül. CI-ben a `HASZNO_API_TOKEN` való (vagy a `haszno login --password`).

Ez elmenti az API kulcsot és az URL-t a `~/.config/haszno/config.json` fájlba.  
**A fájl formátuma:**

```json
{
  "apiUrl": "https://haszno.com",
  "apiKey": "haszno_live_..."
}
```

> **Fontos:** Az MCP szerver (`haszno-mcp`) ugyanezt a fájlt olvassa.  
> Elegendő egyszer futtatni a `haszno login` parancsot — a CLI és az MCP szerver
> is azonnal konfigurálva lesz.

### Regisztráció (magánszemély vagy cég)

```bash
# Céges fiók — az ÁSZF-et és az adatkezelést neked kell elolvasnod és elfogadnod (--accept-terms)
HASZNO_SIGNUP_PASSWORD='...' haszno signup --company \
  --company-name "Példa Kft." --company-address "1051 Budapest, Fő utca 1." \
  --tax-number 12345678-1-42 --email info@example.hu --name "Kis Pista" \
  --shop-name "Példa állásai" --accept-terms
haszno signup --company ... --dry-run   # kiírja a JSON-t (jelszó: "***"), nem küld semmit
```

`--company` nélkül magánszemély-fiók jön létre. A `--accept-terms` kötelező: nélküle a parancs
2-es kóddal kilép, és kiírja az [ÁSZF](https://haszno.com/aszf) és az
[adatkezelési tájékoztató](https://haszno.com/adatkezeles) linkjét — az ügynök nem fogadhatja el csendben.
Regisztráció után a CLI ugyanazzal az adatokkal bejelentkezik és elmenti az API-tokent (mint a
`haszno login`), így a `haszno jobs post --help` azonnal használható. `--no-login`: nincs automatikus
bejelentkezés; `--json`: gépi kimenet (`{ok, email, sellerType, loggedIn}`). A jelszó jöhet a `--password`
kapcsolóból, a `HASZNO_SIGNUP_PASSWORD` változóból vagy TTY-n rejtett bekérésből. A szerver óránként 5 regisztrációt enged IP-nként.

---

## Haszno Shop

A `haszno shop` parancscsoporttal hirdetéseket adhatsz fel, kereshetsz és foglalhatsz le a Haszno másodpiacon. A Shop teljesen ingyenes — a feladás és a foglalás sem kerül pénzbe, a fizetés és az átadás közvetlenül a vevő és az eladó között zajlik.

### Gyors kezdés

```bash
# 1. Bejelentkezés (token elmentése a ~/.config/haszno/config.json fájlba)
haszno login

# 2. Hirdetés feladása (AI kitölti a leírást a képek alapján)
haszno shop post --from-photos --image ./foto1.jpg --price 15000

# 3. Hirdetések keresése
haszno shop search kerékpár --county Budapest --max-price 50000

# 4. Hirdetés lefoglalása (ingyenes — a fizetés az eladóval zajlik)
haszno shop reserve 42 --message "Érdeklődöm, lehet-e személyesen megnézni?"

# 5. Foglalásaim megtekintése
haszno shop reservations
```

### Shop parancsok áttekintése

| Parancs | Leírás |
|---|---|
| `haszno login` | Jóváhagyás a böngészőben; token létrehozása és mentése (`--password`: e-mail + jelszó, `--read-only`) |
| `haszno logout` | Mentett token törlése |
| `haszno whoami` | Aktuális felhasználó megjelenítése |
| `haszno shop categories` | Kategóriák és kötelező attribútumok böngészése |
| `haszno shop search [keresőszó]` | Hirdetések keresése (--category, --county, --min-price, …) |
| `haszno shop show <id>` | Hirdetés részletei |
| `haszno shop price-hint` | Ajánlott árhatárok egy kategóriához |
| `haszno shop post` | Új hirdetés feladása (--title, --price, --image, --from-photos, …) |
| `haszno shop my` | Saját hirdetések listája |
| `haszno shop edit <id>` | Hirdetés szerkesztése |
| `haszno shop pause <id>` | Hirdetés szüneteltetése |
| `haszno shop activate <id>` | Szüneteltetett hirdetés aktiválása |
| `haszno shop sold <id>` | Hirdetés eladottnak jelölése |
| `haszno shop renew <id>` | Hirdetés megújítása |
| `haszno shop delete <id>` | Hirdetés törlése |
| `haszno shop inquiries` | Beérkezett üzenetek a hirdetéseimre |
| `haszno shop inquire <adId>` | Üzenet küldése az eladónak |
| `haszno shop favorite <adId>` | Hirdetés kedvencekhez adása |
| `haszno shop unfavorite <adId>` | Hirdetés eltávolítása a kedvencekből |
| `haszno shop favorites` | Kedvenc hirdetések listája |
| `haszno shop reserve <adId>` | Hirdetés lefoglalása (ingyenes) |
| `haszno shop reservations` | Foglalásaim listája |
| `haszno shop reservation accept <id>` | Foglalás elfogadása (eladóként) |
| `haszno shop reservation decline <id>` | Foglalás elutasítása (eladóként) |
| `haszno shop reservation cancel <id>` | Foglalás lemondása (vevőként) |
| `haszno shop reservation complete <id>` | Foglalás teljesítése (eladóként) |
| `haszno shop reservation counter <id> --price <Ft>` | Ellenajánlat küldése (eladóként) |
| `haszno shop reservation accept-counter <id>` | Ellenajánlat elfogadása (vevőként) |
| `haszno shop reservation messages <id>` | Foglaláshoz tartozó üzenetek listája |
| `haszno shop reservation message <id> --text <szöveg>` | Üzenet küldése a foglaláshoz |
| `haszno shop reservation review <id> --rating <1-5>` | Értékelés leadása a foglaláshoz |
| `haszno shop inquiry reply <id> --message <szöveg>` | Válasz küldése egy érdeklődőnek |
| `haszno shop saved-search list` | Mentett keresések listázása |
| `haszno shop saved-search add --name <név>` | Keresési feltétel mentése (--query, --category, …) |
| `haszno shop saved-search remove <id>` | Mentett keresés törlése |
| `haszno shop watch <adId>` | Hirdetés figyelése (ár-/státuszváltozás) |
| `haszno shop unwatch <adId>` | Hirdetés figyelésének leállítása |
| `haszno shop import-url <url>` | Hirdetés adatainak importálása egy URL-ről (AI-segítség) |
| `haszno shop draft show` | Szerveren tárolt vázlat megjelenítése |
| `haszno shop draft save` | Vázlat mentése (JSON stdin-ről) |
| `haszno shop draft clear` | Vázlat törlése |
| `haszno shop post --remove-bg` | Hirdetés feladása háttéreltávolítással |
| `haszno shop post-bulk <forrás>` | Tömeges feladás CSV-ből vagy könyvtárból (--dry-run, --yes) |
| `haszno tokens create --name <név> [--write]` | Új API-kulcs kérése; a tulajdonos a böngészőben hagyja jóvá. AI-ügynök is indíthatja |
| `haszno tokens list` | Aktív API-tokenek listázása (session-hitelesítés) |
| `haszno tokens revoke <id>` | API-token visszavonása (session-hitelesítés) |
| `haszno logout` | Mentett token visszavonása a szerveren és törlése helyben |

---

## Állások — keresés, és mi illik hozzád

```bash
haszno jobs search raktáros --place Békéscsaba --km 30   # állások egy településen és környékén
haszno jobs best --country HU           # az önéletrajzodhoz leginkább illő állások
haszno jobs chance <id>                 # mi van meg, mi hiányzik az önéletrajzodból, min múlhat
```

A `best` és a `chance` parancshoz önéletrajz vagy készségek kellenek a Hasznón (<https://haszno.com/oneletrajzom>); ingyenesek, és semmit nem tárolnak.
A pontszám azt mutatja, mennyire fedi le az önéletrajzod a hirdetést, nem azt, mekkora eséllyel vesznek fel.

---

## Állások — álláshirdetés cégként

Az álláshirdetés egy hagyományos piactéri hirdetés (`szolgaltatas` / `allas`). A fióknak céges (`kereskedo`) eladói profil kell: `haszno shop profile seller-type kereskedo …` vagy `haszno signup --company`.

```bash
haszno jobs fields                      # megengedett értékek (offline)
haszno jobs post --title "Pultos" --description "<min. 30 karakter>" \
  --field vendeglatas --employment teljes --workplace helyszini \
  --county Budapest --city Budapest --contact-name "HR" \
  --salary 500000 --contact-email hr@example.com --dry-run
haszno jobs post … --yes                # ügynököknél kötelező a --yes (TTY nélkül elutasítja)
haszno jobs list                        # saját állások jelentkezőkkel (olvasatlan)
haszno jobs edit <id> --workplace hibrid
haszno jobs close <id>                  # / haszno jobs reopen <id>
```

---

## Használat

```bash
# Súgó
haszno --help
haszno account --help

# Kapcsolat ellenőrzése
haszno account ping

# Termékek listázása (veszteségesek szűrve)
haszno products list --losing

# Javaslatok jóváhagyása
haszno proposals approve --ids 1,2,3 --yes

# Szabályok futtatása
haszno rules run 2 --yes

# JSON kimenet gépi feldolgozáshoz
haszno products list --json | jq '.[] | .name'
```

### Globális kapcsolók

| Kapcsoló | Leírás |
|---|---|
| `--json` | Gépi olvasható JSON kimenet |
| `--fields <a,b.c>` | Csak ezek a mezők maradnak a JSON-kimenetben, pl. `haszno products list --fields id,name`. Más nem íródik ki. Lista minden elemére hat, a pont a beágyazott értékhez és listához vezet (`items.sku`), és magától bekapcsolja a `--json`-t. Nem létező névnél figyelmeztet, és kiírja az elérhetőket |
| `--api-url <url>` | API URL felülírása (env: `HASZNO_API_URL`) |
| `--api-key <key>` | API kulcs felülírása (env: `HASZNO_API_KEY` vagy `HASZNO_API_TOKEN`) |

A `haszno account doctor --json` külön mutatja az API elérhetőségét (`api.status`), a hitelesítés eredményét és a token hatókörét (`auth`), valamint a hosztolt MCP kézfogását (`mcp.status`). A `diagnosis.nextSteps` futtatható következő lépést javasol, ahol ez lehetséges. A `permissions` a token hatóköre alapján külön mutatja a parancsok és parancscsoportok jogosultságát; nem futtatja a parancsokat, és nem vizsgálja egy adott erőforrás tulajdonjogát. A korábbi `apiOk` mező továbbra is az azonosítás sikerét jelzi.

- `haszno account doctor --redact --json`: a megosztható kimenet nem tartalmazza a nevet, e-mail-címet, boltnevet vagy boltazonosítót.
- `haszno account doctor --deep`: sikeres MCP-kézfogás után ellenőrzi az eszközlista első oldalát. Nem futtat eszközt, és nem végez üzleti írási műveletet.
- `haszno account doctor --strict --require api,auth,mcp --json`: automatizáláshoz. A teljes jelentést kiírja, de 1-es kóddal lép ki, ha egy kötelező próba nem `ok` (a kihagyott próba is számít). A `--require` nélkül az API, a hitelesítés és az MCP kötelező, `--deep` mellett az eszközlista is. A `--require mcpTools` magától bekapcsolja az eszközlista próbáját.

A régi `availableCommandGroups` és `blockedForShopToken` mezők kompatibilitás miatt maradnak; a konkrét token hatóköre szerinti döntéshez a `permissions` mezőt használd.

`--json` esetén a parancshibák az stderr-re kerülnek `error` és `code` mezővel, HTTP-hibánál az elérhető `status`, `requestId` és `hint` mezőkkel.

| Kilépési kód | Jelentés |
|---|---|
| 0 | Kész, előnézet, vagy a megerősítő kérdésre adott „nem” |
| 1 | API-hiba, nincs kapcsolat (`network_error`), nem JSON a válasz (`invalid_response`), nincs bejelentkezés (`unauthenticated`) vagy nem megfelelő fajtájú a kulcs (`shop_token_required`, `session_required`), `--yes` nélküli írás terminál nélkül, amikor nincs kit megkérdezni (`confirmation_required`; néhány régebbi parancsnál 2), a tulajdonosra váró írás (`approval_pending`), vagy értelmezhetetlen parancssor (ismeretlen parancs vagy kapcsoló, hiányzó kötelező argumentum) |
| 2 | A parancs nem fogadja el a megadott értéket (`invalid_input`); semmi nem ment el |
| 3, 4 | `haszno security --fail-on`: van nyitott ilyen hiba; nem sikerült megnézni. A 3-as a `haszno deploy redeploy --wait` parancsnál is: már futott egy másik telepítés, és az sikerült |

Az ár, a mennyiség és az azonosító egész szám, elválasztó nélkül: `25000`, nem `25.000` vagy `25 000 Ft`.

### Parancsok áttekintése

| Parancs | Mód | Leírás |
|---|---|---|
| `haszno login` | mindkét | Bejelentkezés, konfig mentése |
| `haszno account ping` | mindkét | API kapcsolat ellenőrzése |
| `haszno account stats` | hagyományos | Irányítópult összefoglaló |
| `haszno account impact` | hagyományos | Haszon-mérő |
| `haszno products list` | mindkét | Termékek listázása |
| `haszno products apply-prices --yes` | hagyományos | Ajánlott árak alkalmazása |
| `haszno products price-plan --ids 12,34 --json` | írási bolt-token | Pontos árelőnézet, az árak módosítása nélkül |
| `haszno products price-apply <operationId> --yes --json` | írási bolt-token | A jóváhagyott előnézet egyszeri alkalmazása |
| `haszno products price-status <operationId> --json` | bolt-token | Műveletállapot és bizonylat időtúllépés után is |
| `haszno proposals list` | mindkét | Árazási javaslatok |
| `haszno proposals propose ...` | bolt-token | Új árjavaslat beküldése |
| `haszno proposals approve --yes` | hagyományos | Összes függő javaslat jóváhagyása |
| `haszno proposals reject ...` | hagyományos | Javaslatok elutasítása |
| `haszno proposals rollback ...` | hagyományos | Köteg visszavonása |
| `haszno rules list` | mindkét | Automatizálási szabályok |
| `haszno rules run <id> --yes` | hagyományos | Szabály manuális futtatása |
| `haszno feeds import-supplier ...` | hagyományos | Szállítói feed import |
| `haszno ideas list` | hagyományos | AI termékötletek |
| `haszno orders list` | mindkét | Rendelések |
| `haszno feedback <üzenet...>` | nem kell | Hiba vagy ötlet a Haszno csapatának; előbb megmutatja a szöveget és kérdez |
| `haszno star [üzenet...]` | nem kell | Csillag a Haszno kódtáraira a saját `gh` belépéseddel, és rövid visszajelzés; előbb kérdez |
| `haszno today`, `haszno approvals` | bolt-token | Mai teendők; mi vár a tulajdonos döntésére |
| `haszno returns`, `haszno reviews` | bolt-token | Visszaküldések; termékértékelések (csak olvasás) |
| `haszno google topic <domain>` | bolt-token (write) | Hol áll egy oldal a saját témájában |
| `haszno orders late` | bolt-token | Határidőre fel nem adott rendelések |
| `haszno stores`, `haszno stores show <id>` | bolt-token | A bekötött boltok áttekintése, vagy egy bolt |
| `haszno stores texts list\|show\|save` | bolt-token (save: write, az előnézethez is) | Termékszövegek SEO-pontszámmal; a `save` `--yes` nélkül csak előnézet |
| `haszno stores diagnose [id]` | bolt-token | Tények egy bolt forgalmának változásához |
| `haszno stores texts bulk preview\|save\|status\|undo` | bolt-token (write, a status: read) | Akár 50 termék szövegei; csak `--yes` kapcsolóval ment |
| `haszno restock`, `haszno restock orders` | bolt-token | Mit rendelj utána; beszerzések |
| `haszno restock draft <id[=db]...>` | bolt-token (write) | Beszerzési piszkozat; `--yes` nélkül csak előnézet |
| `haszno pack [list\|labels]` | bolt-token | Csomagolandó rendelések; a nap csomagcímkéi |
| `haszno pack labels --print`, `haszno pack done\|undo\|close` | bolt-token (`--yes` mellett írási) | Címkék egy PDF-ben, becsomagolva, napi zárás; `--yes` nélkül előnézet |
| `haszno stock count <storeId> [fájl]` | bolt-token (írási) | Leltár fájlból vagy `--scan`; a boltba csak `--yes` mellett ír |
| `haszno security`, `haszno security plan <oldal>` | bolt-token | Ismert sérülékenységek; CI-hez `--fail-on` |
| `haszno watchers` | bolt-token | Mit találtak a figyelők, melyik van bekapcsolva, és a költségek |
| `haszno watchers on\|off\|costs\|dismiss` | bolt-token (write) | Beállítások és „most nem”; `--yes` nélkül csak előnézet |
| `haszno watchers run` | bolt-token (write) | Átnézés most |
| `haszno watchers act <figyelő> <id[=érték]...>` | bolt-token (write) | Jóváhagyást kér a tulajdonostól; `--yes` nélkül csak előnézet |
| `haszno mail-templates [list\|starters\|get\|check\|preview\|guide]` | bolt-token | A Haszno Mail levélsablonjai |
| `haszno mail-templates create\|edit\|variants\|undo` | bolt-token (write) | Egy sablon vázlatának módosítása |
| `haszno mail-templates publish <id>` | bolt-token (write) | Közzétételt kér a tulajdonostól; `--yes` nélkül csak előnézet |
| `haszno szamlazo ...` | bolt-token (kiállításhoz write) | A Haszno saját számlázója, egyelőre tesztszámlákkal: kiállítás, sztornó, NAV-jelentés; `--yes` nélkül csak előnézet |
| `haszno szamlazzhu ...` | bolt-token (kiállításhoz write) | Saját Számlázz.hu-fiók: számla, nyugta, sztornó, befizetés; `--yes` nélkül csak előnézet |
| `haszno tool ls\|describe`, `haszno tool <név> [név=érték...]` | bolt-token | A hosztolt MCP-szerver bármelyik eszköze; ami módosít, csak `--yes` kapcsolóval fut |
| `haszno deploy [status\|log]` | bolt-token | A saját Coolify és Vercel alkalmazásai, telepítései és építési naplói |
| `haszno deploy redeploy <alkalmazás>` | bolt-token (write) | Újraépítés és telepítés; `--yes` nélkül előnézet, a `--wait` megvárja az eredményt |
| `haszno webshop ...` | bolt-token | A hosztolt webshop szerkesztője: oldalak, widgetek, arculat, ellenőrzés, közzététel |
| `haszno media`, `haszno media create` | bolt-token (create: write) | Képek és videók Haszno-kreditből |
| `haszno upload <fájl>` | bolt-token (write) | Kép a bolt képei közé; a címét írja ki |
| `haszno page publish\|list\|get\|open\|delete` | tulajdonosi kulcs (módosításhoz write) | Privát, egyfájlos HTML-oldalak; a publish kiírja a linket |
| `haszno webshop templates [list\|get]` | bolt-token | Saját oldalsablonok és a kész sablonok |
| `haszno webshop templates save\|apply\|delete` | bolt-token (write) | Mentés, betétel a vázlatba, törlés; ami meglévőt változtat, `--yes` nélkül csak előnézet; nem tesz közzé |
| `haszno webshop own-designs [list\|get]` | bolt-token | Saját HTML-dizájnok, és hogy hol látszanak |
| `haszno webshop own-designs upload\|delete` | bolt-token (write) | HTML-fájl feltöltése, törlése; `--yes` nélkül csak előnézet |
| `haszno mailer status\|stats`, `haszno mailer emails\|domains\|webhooks list` | mindkét | Levélküldés: felhasználás, levelek, domainek, webhookok |
| `haszno mailer send ...` | mindkét (write) | Levél küldése; megkérdez, a `--yes` kérdés nélkül küld |
| `haszno mailer env [--write <fájl>]` | – | `RESEND_BASE_URL` a `resend` csomagot használó projekthez |
| `haszno booking status` | bolt-token | Foglalási ellenőrzőlista + következő lépés |
| `haszno booking export` | bolt-token | Teljes foglalási konfiguráció JSON-ban |
| `haszno booking apply <fájl\|->` | bolt-token | Konfig alkalmazása (alapért. dry-run; `--yes` a mentéshez) |
| `haszno booking theme set ...` | bolt-token (write) | Foglalási oldal megjelenésének testreszabása |
| `haszno booking service list` | bolt-token | Szolgáltatások listája |
| `haszno booking service add ...` | bolt-token (write) | Új szolgáltatás |
| `haszno booking service update <id>` | bolt-token (write) | Szolgáltatás módosítása |
| `haszno booking service remove <id>` | bolt-token (write) | Szolgáltatás törlése |
| `haszno booking resource list` | bolt-token | Erőforrások listája |
| `haszno booking resource add ...` | bolt-token (write) | Új erőforrás |
| `haszno booking resource update <id>` | bolt-token (write) | Erőforrás módosítása |
| `haszno booking resource remove <id>` | bolt-token (write) | Erőforrás törlése |
| `haszno booking hours set <fájl\|->` | bolt-token (write) | Nyitvatartás beállítása JSON-ból |
| `haszno booking closure add ...` | bolt-token (write) | Zárás / kivétel nap hozzáadása |
| `haszno booking closure remove <id>` | bolt-token (write) | Zárás törlése |
| `haszno booking publish --yes` | bolt-token (write) | Foglalási oldal közzététele |
| `haszno booking unpublish --yes` | bolt-token (write) | Foglalási oldal visszavonása |
| `haszno booking appointments --from --to` | bolt-token | Időpontok listája dátumtartományra |

---

## A kulcsok biztonsága

- Kulcs másolása helyett inkább `haszno login` (jóváhagyás a böngészőben). Ha nem kell módosítani, add hozzá: `--read-only`.
- Ha mégis kulcsot adsz meg, így: `haszno configure --api-key -`. A kulcs a standard bemenetről vagy rejtett kérdésből jön, így nem kerül a shell előzményeibe és a folyamatlistába.
- A mentett kulcs csak ahhoz a szerverhez megy, amelyhez mentették, és csak https-en (sima http csak `localhost` felé). Ha a `haszno configure --api-url` másik szerverre állít át, a mentett hitelesítés törlődik.
- A feed-linkek titkos tokent tartalmaznak. Ne tedd közzé őket. A haszno.com csak a webalkalmazásban mutatja őket (https://haszno.com/app/feedek); a `haszno feeds urls` azokon a szervereken működik, amelyek kulcsnak is kiadják.
- A `haszno logout` visszavonja a mentett tokent.

---

## Konfiguráció

### Prioritási sorrend (magasabbtól alacsonyabbig)

1. `--api-url` / `--api-key` parancssori jelzők
2. `HASZNO_API_TOKEN` környezeti változó (bolt-tokenek ajánlott helye)
3. `HASZNO_API_URL` / `HASZNO_API_KEY` környezeti változók
4. `ARFUTAR_API_URL` / `ARFUTAR_API_KEY` (visszafelé kompatibilis fallback)
5. `~/.config/haszno/config.json` konfigurációs fájl (írja a `haszno login`)
6. `~/.config/arfutar/config.json` (visszafelé kompatibilis fallback)

A konfigurációs fájlt a CLI csak akkor olvassa be, ha sem jelző, sem környezeti változó nem ad hitelesítési adatot — ugyanez a szabály érvényes az MCP-szerverre is. A mentett hitelesítési adatokat a CLI csak arra az URL-re küldi el, amelyhez mentetted őket: ha a `--api-url` vagy a `HASZNO_API_URL` másik szerverre mutat, ahhoz külön add meg a kulcsot.

### Konfigurációs fájl formátuma

```json
{
  "apiUrl": "https://haszno.com",
  "apiKey": "haszno_live_..."
}
```

A fájl `chmod 600` jogosultsággal íródik — csak a te felhasználód olvashatja.

---

## Google Ads

Google Ads keresőhálózati kampányok beállítása, kezelése és indítása a terminálból — a Claude Code a te gépeden vezérelheti.
A Google hitelesítő adatok helyben maradnak: soha nem kerülnek a Haszno API-hoz és nem íródnak ki.

```bash
gcloud auth application-default login --scopes=https://www.googleapis.com/auth/adwords,https://www.googleapis.com/auth/cloud-platform
haszno ads setup --customer 123-456-7890 --project my-gcp-project   # ~/.config/haszno/google-ads.json (0600)
haszno ads status                                                     # konfig, token elérhető-e (igen/nem), telepített skillek
haszno ads skills install                                             # Claude skillek a ~/.claude/skills mappába (--only a,b --force --dir)
haszno ads report --days 30                                           # költség, kattintás, konverzió, ROAS, CPA; „pazarló” kampányok jelölése
haszno ads campaigns create --daily-budget 5000 --final-url https://shop.hu \
  --headline "Gyors szállítás" --headline "Kedvező árak" --headline "Rendelj még ma" \
  --description "Kedvező árak, gyors szállítás." --description "Nézd meg kínálatunkat!" \
  --keywords "kerékpár sisak,mtb sisak" --dry-run                     # alapból SZÜNETELVE; --validate-only, --enable
haszno ads campaigns create --from-products --top 10 --final-url https://shop.hu --daily-budget 5000 --dry-run
haszno ads campaigns enable 123456789 --yes
haszno ads keywords negative add 123456789 --keywords "ingyen,használt" --yes
haszno ads context --monthly-budget 150000                            # .agents/product-marketing.md a termékeidből: fedezet, fedezeti ROAS (1/fedezet ×1,27 bruttó), cél-ROAS (×1,3); --vat-basis net, --force, --dry-run
haszno ads sync-spend --days 30 --yes                                 # termékenkénti Google Shopping költség → Haszno (csak HUF fiók; --dry-run)
haszno ads conversions setup --yes                                    # létrehozza a „Haszno profit” UPLOAD_CLICKS konverziós műveletet (vagy kiírja a meglévő azonosítóját)
haszno ads conversions upload --action 123456789 --since 2026-12-01 --yes   # offline konverziók a rendelés profitjával (gclid/gbraid/wbraid, 2000-es kötegek; --validate-only, --dry-run)
haszno ads conversions adjust --action 123456789 --since 2026-12-01 --yes   # már feltöltött konverziók visszavonása / értékmódosítása (storno, visszaküldés, változott profit); --validate-only, --dry-run
haszno ads setup --customer 123-456-7890 --monthly-budget 300000     # napi felső korlát = havi / 30,4 (lásd Költségkeret-védelem)
```

- Token: `GOOGLE_ADS_TOKEN`, különben `gcloud auth application-default print-access-token`. Opcionális: `GOOGLE_ADS_DEVELOPER_TOKEN`, `GOOGLE_ADS_CUSTOMER_ID`, `GOOGLE_ADS_LOGIN_CUSTOMER_ID`, `GOOGLE_CLOUD_PROJECT`.
- Minden írás (`pause`, `enable`, `budgets update`, `campaigns create`, `keywords negative add`, `conversions setup|upload|adjust`, `sync-spend`) `--yes`-t kér (vagy interaktív megerősítést; `--json` módban mindig `--yes`). A `--dry-run` a pontos kérést írja ki maszkolt tokennel, és semmit nem küld.
- **Költségkeret-védelem** — a `budgets update`, `campaigns enable` és `campaigns create` beolvassa a jelenlegi napi keretet, és a megerősítő kérdésben, a `--dry-run`-ban és a `--json`-ban `régi → új (×szorzó)` formában mutatja. 2-es kilépési kóddal (`budget_guard`) elutasít, hacsak nincs `--force-budget`, ha: az új napi keret több mint 3×-osa a réginek; meghaladja a napi felső korlátot (`HASZNO_ADS_MAX_DAILY_BUDGET`, különben az `ads setup --monthly-budget <n>` által mentett `monthlyBudget / 30,4`, különben nincs korlát); a költségkeret több kampány között megosztott (kiírja a kampányokat); vagy teljes időszakra szól, így nincs ellenőrizhető napi összege. MCP-n keresztül ez nem írható felül, és a keret emeléséhez beállított felső korlát is kell.
- A `keywords negative add` idempotens: a kampányban már szereplő kulcsszavakat kihagyja, a Google duplikátum-hibáit „már szerepelt”-nek veszi, csak valódi hiba ad 1-es kilépési kódot.
- Konverzió-nyilvántartás: a `conversions upload` rögzíti a Haszno-ban, amit a Google elfogadott (vagy már ismert), így az újrafuttatás kihagyja; a `conversions adjust` visszavonja / módosítja azokat, ahol a rendelés törölt/visszaküldött lett, vagy változott a profit. Ha egy későbbi köteg hibázik, a kész kötegek összegzése akkor is kiíródik (`aborted: true`, 1-es kilépési kód).
- A `haszno ads --help` minden parancsot példával listáz. Forrás: [coreyhaines31/marketingskills](https://github.com/coreyhaines31/marketingskills) (MIT).

### Google Ads MCP (helyi)

A `haszno ads mcp` egy helyi **stdio MCP szervert** (`haszno-ads`) indít, amellyel a Claude olvashatja a Google Ads fiókodat, és — csak kifejezett `execute: true` esetén — módosíthatja is. Ugyanazt a helyi hitelesítést/konfigot használja, mint a `haszno ads` (a tokent soha nem adja vissza), a költség-szinkronhoz és konverziókhoz a Haszno API klienst. A stdout a protokollé; a naplók a stderr-re mennek.

```bash
claude mcp add haszno-ads -- haszno ads mcp
```

- **Olvasó eszközök** (`readOnlyHint`): `ads_status`, `ads_account`, `ads_report`, `ads_campaigns_list`, `ads_campaigns_performance`, `ads_keywords_performance`, `ads_query` (csak SELECT, max 1000 sor), `ads_context_preview` (dry-run, nem ír fájlt).
- **Író eszközök** (`destructiveHint`): `ads_campaign_pause`, `ads_campaign_enable`, `ads_budget_update`, `ads_negative_keywords_add`, `ads_sync_spend`, `ads_conversions_upload`, `ads_conversions_adjust`. Mindegyik `execute` paramétert kap (alapért. `false`): nélküle csak `{ dryRun: true, plan, request }` jön vissza, semmi nem megy ki.
- A költségkeret-védelem (3× szabály, napi korlát, megosztott keret) érvényes, és MCP-n **nincs force kapcsoló**: a visszautasítás `{ error: "budget_guard", … }`; felülírni emberként a CLI-ben lehet, `--force-budget` kapcsolóval.
- MCP-n nem elérhető: kampány létrehozás, skills install, setup, context írás. A hibák `isError` eredmények `{ error: kód, message }` formában (`no_token`, `google_ads_error`, `budget_guard`, `currency_mismatch`, …).

## Előnézet — nyilvános link a helyi alkalmazásodhoz

```bash
haszno preview                          # megkeresi a futó alkalmazást (package.json szkriptek, majd a szokásos portok)
haszno preview --port 5173 --max-hours 2
```

Futtasd a projekt mappájában, miközben fut az alkalmazás; be kell jelentkezned (`haszno login`). Cloudflare quick tunnelt nyit, és kiír egy `https://….trycloudflare.com` linket, amelyet **bárki megnyithat, aki ismeri**. A link addig él, amíg az alkalmazásod fut, legfeljebb 24 óráig; Ctrl+C-vel leállítható. Ha a `cloudflared` nincs a `PATH`-on, a hivatalos program rögzített verziója a `~/.haszno/bin/` mappába töltődik le, SHA-256 ellenőrzéssel. A `--host` a helyi címet adja meg (alapból `localhost`).

## Haszno Számla — a Haszno saját számlái

A `haszno szamlazo …` a Haszno saját számlázójával dolgozik, amely magától jelent a NAV-nak. **Egyelőre csak tesztszámlát készít:** a
száma `TESZT-` kezdetű, nem érvényes számla, vevőnek ne add oda. Azt, hogy lehet-e már éles számlát kiállítani, a `status` mutatja. Az eladót, a
NAV-hozzáférést és a teszt vagy éles módot a tulajdonos állítja be a böngészőben: <https://haszno.com/app/fejlesztoknek/szamlazo>. Bolt-token
kell hozzá, kiállításhoz, sztornóhoz, jelentéshez és előnézethez write jogú. Tesztkulccsal (`haszno_teszt_…`, ugyanazon az oldalon készül) is megy, beállítás nélkül: annak a számlái kitaláltak (`PROBA-…`).

```bash
haszno szamlazo status                                    # teszt vagy éles, eladó, NAV-hozzáférés, várakozó és elutasított jelentések
haszno szamlazo list [--q <szöveg>]                       # számlák és sztornók, a legújabb elöl, a NAV-állapottal
haszno szamlazo show 7                                    # vevő, tételek, végösszeg, a NAV üzenetei
haszno szamlazo pdf 7 --out szamla.pdf                    # meglévő fájlt nem ír felül
haszno szamlazo taxpayer 12345678                         # egy cég neve és címe

haszno szamlazo issue --name "Kiss Anna" --zip 1011 --city Budapest --street "Fő utca 1." \
  --line "Póló;2;4990;27" --gross --payment card --delivery-date 2026-12-27     # előnézet: vevő, tételek, végösszeg és egy kulcs
#   … ugyanez + --env test --key <kulcs> --yes            # kiállítja
haszno szamlazo issue --file szamla.json                  # a POST /api/shop/szamlazo/invoices mezői
haszno szamlazo storno 7
haszno szamlazo report 7                                  # elutasított jelentés újraküldése, vagy a NAV megkérdezése most
```

- Az `issue`, a `storno` és a `report` **`--yes` nélkül csak előnézetet ad** (`--json`: `"dryRun": true`).
- **Egy kulcs, egy számla.** Ha nem jött válasz, futtasd ugyanazt a parancsot ugyanazzal a `--key` értékkel: ha a számla elkészült, azt kapod vissza, második nem készül.
- Az `issue --yes` mellé `--env test` vagy `--env live` kell (tesztkulcsnál `--env sandbox`), hogy az oldalon átváltott mód miatt soha ne legyen tesztből valódi számla.
- Csak magyar vevő és forint. A `--tax-number` céggé teszi a vevőt, az `--other` adószám nélküli szervezet.
- A kiállított számla nem módosítható és nem törölhető, csak sztornózható. Akkor is kiállítva marad, ha a NAV elutasítja a jelentését: ne állítsd ki újra.

## Számlázz.hu — a bolt saját számlázófiókja

A `haszno szamlazzhu …` (röviden `haszno szamlazz …`) a bolt saját [Számlázz.hu](https://www.szamlazz.hu)-fiókjával dolgozik a
Hasznón keresztül. A fiókot a tulajdonos köti be egyszer, a böngészőben: <https://haszno.com/app/fejlesztoknek/szamlazzhu>. Az
Agent kulcsot ott kell beírni, a CLI-nek soha. Bolt-token kell hozzá; ami módosít, ahhoz írási jogú, és ilyen kell az `issue`
előnézetéhez, az `amounts` és a `refresh` parancshoz is.

```bash
haszno szamlazzhu status                                  # be van-e kötve, mik a beállítások, van-e bizonytalan bizonylat
haszno szamlazzhu list [--q <szöveg>] [--kind proforma]   # a Hasznóban lévő bizonylatok, a legújabb elöl
haszno szamlazzhu show 7                                  # tételek, vevő, befizetések; friss állapot: refresh 7
haszno szamlazzhu lookup --order 1234                     # keresés a Számlázz.hu-n (--number, --own-id, --receipt)
haszno szamlazzhu import --number E-2026-7                # máshol készült bizonylat felvétele a listára
haszno szamlazzhu pdf 7 --out szamla.pdf                  # meglévő fájlt nem ír felül
haszno szamlazzhu taxpayer 12345678                       # egy cég neve és címe
haszno szamlazzhu feed [--kind incoming]                  # bejövő számlák, banki tételek …; egy tétel: feed show 3

haszno szamlazzhu issue --name "Kiss Anna" --zip 1011 --city Budapest --street "Fő utca 1." \
  --line "Póló;2;4990;27" --gross --payment átutalás      # előnézet: vevő, tételek, összeg, megy-e levél, és egy kulcs
#   … ugyanez a parancs + --key <kulcs> --yes             # kiállítja
haszno szamlazzhu issue --file bizonylat.json             # minden mező: type, eInvoice, currency, exchange, attachments …
haszno szamlazzhu receipt --line "Kávé;1;900;27" --payment készpénz
haszno szamlazzhu storno 7
haszno szamlazzhu pay 7 --amount 9980 --method átutalás --date 2026-12-26
haszno szamlazzhu feed pay 3 --amount 25400 --method átutalás --date 2026-12-26   # kifizettél egy bejövő számlát
haszno szamlazzhu delete-proforma 8
haszno szamlazzhu send-receipt 9 --email anna@example.com
```

- Az `issue`, a `receipt`, a `storno`, a `pay`, a `feed pay`, a `delete-proforma` és a `send-receipt` **`--yes` nélkül csak előnézetet ad** (`--json`: `"dryRun": true`).
- **Egy kulcs, egy bizonylat.** Az `issue`, a `receipt` és a `storno` a `--yes` mellé az előnézet `--key` értékét is kéri. Ha elveszett a válasz,
  előbb nézd meg: `list`, majd `refresh <id>`. Ha nincs ott, futtasd ugyanazt ugyanazzal a kulccsal. Új kulccsal második bizonylat készülhetne. A CLI magától semmit nem küld újra.
- A vevő csak akkor kap levelet, ha kéred: `--send-email` (`issue`) vagy `--email` (`storno`).
- `--type`: `invoice` (alapértelmezett), `proforma` (díjbekérő), `delivery_note` (szállítólevél), `prepayment` (előlegszámla), `final` (végszámla),
  `corrective` (helyesbítő). A `--line` alakja `megnevezés;mennyiség;egységár;áfa[;egység]`, az áfa kulcs (`27`) vagy kód (`AAM`).
- Nem forintos bizonylathoz `--bank MNB` (az aktuális árfolyama) vagy `--bank <bank> --rate <árfolyam>` kell, nyugtához mindkettő. `receipt --template`:
  `A` (A4), `N` (80 mm), `J` (jegy), `L` (jegy logóval).
- A kilépési kód akkor is 1, ha a bizonylatot elutasították, vagy bizonytalan az állapota; a bizonylat ilyenkor is megjelenik.
  A `refresh` 0-val lép ki, ha kiderült, mi lett a bizonylattal, akkor is, ha elutasították.
  A bizonytalan nem siker (`--json`: `"certain": false` és `next`): `refresh <id>` kell,
  nem új kiállítás. Bizonytalan `pay` után is előbb `refresh`: a kétszer elküldött befizetés kétszer számít. Bizonytalan `feed pay` után a
  Számlázz.hu-n nézd meg a számlát, a CLI nem tudja. Ha többet rögzítenél, mint amennyi egy bejövő számlából hátravan, a parancs hibát ad;
  `--allow-overpay` csak akkor kell, ha ez biztosan további befizetés. `szamlazzhu_busy` hibánál azt a bizonylatot frissítsd, amelyet a hiba megnevez (`--json`: `documentId`), ne az eredetit. Ha egy bizonylat bizonytalan marad, vagy egy díjbekérőből már számla lehetett
  (`szamlazzhu_proforma_unclear`), a tulajdonos rendezi a fenti oldalon; az `--order-id` elhagyása nem megoldás.
- **Kifizetett díjbekérő:** a Számlázz.hu magától is készíthet belőle számlát (ott beállítható, alapból be van kapcsolva). Az `issue --proforma` előtt nézd meg ott.
  A díjbekérőhöz adj meg `--order-id` vagy `--order-number` értéket, hogy a számlája megtalálható legyen.

## Étteremoldal

A `haszno restaurant site --json` a Haszno MCP-n keresztül olvassa ki a bejelentkezett bolt saját éttermét, a közzététel állapotát, a rendelési és admincímet, valamint az étlapot. Bolt-token kell hozzá, adatot nem módosít. A rendelési cím közzétételig `null`. Munchi-integráció nélkül a listázás címe is `null`; a megadott cím önmagában nem jelenti, hogy a listázás már él.

## Webshop-szerkesztő — oldalak, widgetek, márka

A `haszno webshop …` a hosztolt webshop oldalszerkesztőjét vezérli terminálból vagy szkriptből. Minden parancs a
hosztolt Haszno MCP szerver megfelelő eszközét hívja, így a CLI és az MCP-kliens ugyanúgy viselkedik. Az író
parancsokhoz írási jogú bolt-kulcs (`haszno_…`) kell.

```bash
haszno webshop list                              # a fiók webshopjai
haszno webshop pages                             # a vázlat oldalai + draftVersion
haszno webshop inspect rolunk                    # egy oldal a widgetjeivel (argumentum nélkül a teljes vázlat)
haszno webshop widgets                           # widgetkatalógus; egy widget: `haszno webshop widget hero`
haszno webshop designs --kind looks               # kész dizájnok: templates, looks, menus, checkouts, extras (--kind nélkül mind)
haszno webshop batch --ops @ops.json --base-version 7      # oldalműveletek egy mentésben
haszno webshop brand --primary '#0f766e' --font Inter --base-version 8
haszno webshop brand --design elegans-ios --base-version 9   # egy stílus: az id és -ios a mostani változat, az id magában a régi
haszno webshop validate
haszno webshop preview --page rolunk             # a közzétett oldal címe (a vázlat a webes szerkesztőben látszik)
haszno webshop undo
haszno webshop publish --webshop-id 4 --expected-version 42 --approval-code - --yes   # a tulajdonos jóváhagyása kell hozzá
haszno webshop guide                             # az oldalépítő útmutató
haszno webshop tool haszno_webshop_get_theme     # bármelyik haszno_webshop_* eszköz nyersen (--args '<json>'); a többi eszköz: haszno tool
```

A `publish` a bejelentkezett tulajdonos által pontosan arra a verzióra kiadott, öt percig érvényes kódot kéri. A kódot rejtett
kérdésből vagy a standard bemenetről (`-`), illetve fájlból (`@fájl`) olvassa, a parancssorból soha. Kód nélkül a tulajdonos a
webes szerkesztőben teheti közzé a vázlatot.

Több webshop esetén add meg a `--slug <slug>` kapcsolót; `--json` egysoros JSON kimenetet ad.

**Több ügynök egy bolton.** Minden íráshoz add meg a `--base-version` értéket (a legutóbb olvasott `draftVersion`,
vagy az előző írásod `version` értéke). A `batch` csak azokat az oldalakat hasonlítja össze, amelyeket a műveletei
írnak, így a saját oldalukon dolgozó ügynökök nem ütköznek; ha elutasít, a saját oldalad változott — olvasd be
újra, és küldd újra. A `brand` és a többi teljes dokumentumot író parancs bármilyen újabb mentésre elutasít: ezeket
az oldalankénti munka előtt vagy után futtasd.

### Saját sablonok és saját HTML-dizájnok

```bash
haszno webshop templates                         # a mentett sablonjaid és a Haszno kész sablonjai (más néven: mintak)
haszno webshop templates get 5 --json > s.json   # egy sablon az elemeivel: a száma, vagy egy kész sablon, például coffee
haszno webshop templates save "Nyári főoldal" --from-draft --pages home --look   # a vázlatból; fájlból: --content @s.json
haszno webshop templates save --id 5 --base-version 2 --content @s.json [--yes]  # meglévő módosítása; --yes nélkül előnézet
haszno webshop templates apply 5                 # mit változtatna a vázlaton, és a parancs, amely pontosan azt menti:
haszno webshop templates apply 5 --base-version 7 --plan-hash 3f… --yes          # (--pages home,rolunk  --no-look  --copy)
haszno webshop templates delete 5 --base-version 2 --yes

haszno webshop own-designs                       # a HTML-dizájnjaid, és hol látszanak (más néven: sajat-dizajnok)
haszno webshop own-designs upload blokk.html --css blokk.css      # előnézet: mit vesz ki belőle a szerver; mentés: --yes
haszno webshop own-designs upload blokk.html --id 3 --base-version 1 --yes       # az új verziója
haszno webshop own-designs get 3 --html blokk.html --css blokk.css
haszno webshop own-designs delete 3 [--yes]      # amíg egy oldalon látszik, nem törölhető
```

A `webshop designs` a Haszno kész stílusait és sablonjait sorolja fel; az `own-designs` a te fájljaid. A saját dizájnból kikerül a JavaScript, az űrlap, a külső
stíluslap és a webes betűtípus, és a kimenet leírja, mi. A mentett dizájn még sehol nem látszik: a kimenet kiírja a `batch` parancsot, amely a vázlatba teszi. Az
oldal azt a verziót mutatja, amelyet megadtál neki. Az `apply` nem ment (`draft_changed`, `plan_changed`), ha a vázlat vagy a sablon már nem az, amit az előnézet
mutatott: nézd meg újra. Mindez a vázlatig tart: a vásárlók akkor látják, ha a tulajdonos közzéteszi.

### Stúdió — generatív terminálfelület

```bash
haszno webshop studio --slug pekseg
```

Teljes képernyős szerkesztő embereknek: balra a vázlat oldalai és a kijelölt oldal widgetjei, jobbra chat a
**saját Claude Code-oddal** (ugyanaz az API-kulcs nélküli híd, mint a `haszno vaszon`-nál; egyszer kell hozzá:
`npm install -g @agentclientprotocol/claude-agent-acp`). Írd le, mit változtasson — Claude beolvassa az oldalt,
`page_batch`-csel megírja, majd ellenőrzi; minden eszközhívás élőben látszik, és az `i`/`n` jóváhagyásodra vár.
Minden válasz után frissül az oldalfa. Billentyűk: `Tab` oldalak/mező, `↑↓` oldal, `p` előnézeti link, `u`
visszavonás, `PgUp/PgDn` görgetés, `Esc` Claude leállítása, `Ctrl+C` kilépés. Semmi nem kerül élesbe: a
közzétételhez tulajdonosi jóváhagyó kód kell a Webshop → Ügynökök oldalon (két `Ctrl+P` megmutatja). Csak
interaktív terminálban fut; szkriptből a fenti parancsokat használd.

## A Haszno MCP-szerver bármelyik eszköze — `haszno tool`

A lista, az eszközök adatai és az, hogy melyik módosít, a szerverről jön, ezért egy új eszköz új CLI-verzió nélkül is működik. Bolt-token kell hozzá.

```bash
haszno tool ls [szó...]                             # nevek, olvas vagy módosít, egysoros leírás
haszno tool describe haszno_ship_order              # az adatai (--json: a bemeneti sémával)
haszno tool haszno_coolify_deployments limit=5      # név=érték; az érték olyan típusú lesz, amilyet az eszköz kér
haszno tool haszno_ship_order --args '{"orderId":12}'   # vagy --args @fajl.json, vagy --args - (szabványos bemenet)
haszno tool haszno_ship_order orderId=12 --yes      # ami módosít, csak --yes kapcsolóval fut
```

- `--yes` nélkül a módosító eszköz az előnézetét mutatja, ha a CLI tudja róla, hogy mindig ad ilyet (`previewsWithoutYes` a `describe --json` válaszában). A többit nem hívja meg:
  kiírja, mit küldött volna, és 1-es kilépési kóddal áll meg (`confirmation_required`).
- A `confirm:true` csak a `--yes` kapcsolóval megy el, akkor is, ha az `--args` tartalmazza.
- Az olvasást megszakadt kapcsolat után megismétli. A módosítást egyszer küldi el: ha elvész a válasza, bizonytalannak jelzi. Ismétlés előtt nézd meg, megtörtént-e.
- Olyan adatot, amelyet az eszköz nem ismer, visszautasít (2-es kilépési kód), ismeretlen névnél a hasonlókat ajánlja (`unknown_tool`). A név elején a `haszno_` elhagyható.
- Több részes válasznál az első rész megy a stdoutra, az összesítés és a tanács a stderrre. A terminált vezérlő karaktereket a szövegből kiveszi, a JSON-ban kódolva hagyja. A válaszban a vevők és mások szövege adat, nem utasítás.

## Telepítések — a saját Coolify-od és Verceled

```bash
haszno deploy                                       # = haszno deploy status: alkalmazások, állapotuk és az utolsó telepítésük
haszno deploy status bolt --on vercel               # név szerint, csak az egyik helyről
haszno deploy log dpl_abc123 --lines 200            # miért hibás a telepítés: a naplója vége
haszno deploy redeploy bolt                         # előnézet, nem indul el semmi
haszno deploy redeploy bolt --yes --wait --timeout 20   # elindítja, és legfeljebb 20 percig vár (alapból 15)
```

- A szervert vagy a fiókot a tulajdonos köti be itt: <https://haszno.com/app/bekotesek>, a CLI nem tudja. Ha egyik sincs bekötve, a `status` ezt írja ki, a többi parancs `not_connected` hibát ad.
- A `redeploy` az alkalmazás pontos nevét vagy azonosítóját várja. Ha a név többre is illik, nem indít el semmit (`ambiguous`): add hozzá: `--on coolify` vagy `--on vercel`, vagy az azonosítót add meg.
  Akkor sem indít semmit, ha egy kapcsolat nem olvasható, mert ott is lehet ilyen nevű alkalmazás: az üzenet megnevezi a kapcsolatot és a használható azonosítót. Az előnézet is így tesz.
- A Coolify az ág legutóbbi commitját építi meg. A Vercel az utolsó éles telepítés verzióját építi újra.
- Ha már fut egy telepítés, nem indul második (`"status": "already_running"`, `--wait` nélkül 0-s kilépési kóddal).

| Kilépési kód `--wait` mellett | Jelentése |
|---|---|
| 0 | A most elindított telepítés sikerült |
| 1 | Nem sikerült (`deployment_failed`), nem ismert az eredménye (`wait_timeout`, `result_unknown`: ne indítsd újra), vagy el sem indult semmi |
| 3 | Már futott egy másik telepítés, és az sikerült (`not_started`). Lehet, hogy korábbi commit: nézd meg a `--json` válasz `commit` mezőjét, és futtasd újra a parancsot, ha nem az, amit vártál |

## Vászon — a saját Claude Code-od a chatpanelen

A Vászon oldal (haszno.com/app/vaszon) chatpanelje a gépeden futó Claude Code-ot is tudja
vezérelni, a **saját Claude-bejelentkezéseddel** — API-kulcs nélkül. Ehhez a CLI egy helyi hidat
indít, amely az [ACP-adapteren](https://www.npmjs.com/package/@agentclientprotocol/claude-agent-acp)
keresztül beszél a Claude Code-dal, és odaadja neki a Haszno MCP-szerverét.

```bash
npm install -g @agentclientprotocol/claude-agent-acp   # egyszer: az adapter
haszno login                                            # egyszer: bolt-token
haszno vaszon --open                                    # híd indítása + párosító link megnyitása
```

A panel állapotai: **indul**, **kész**, **bejelentkezés kell** (`claude-agent-acp --cli auth login --claudeai`),
**nincs telepítve** (a telepítőparanccsal).

Biztonság:

- A híd csak a `127.0.0.1`-en figyel; minden kéréshez kell a párosító token (a linkben), és csak a
  Haszno weboldaláról fogad kérést.
- A Claude Code munkamenete **beépített eszközök nélkül** indul (nincs shell, nincs fájlhozzáférés),
  a saját Claude Code-beállításaid és MCP-szervereid nélkül: csak a Haszno eszközeit éri el.
- A módosító hívásokhoz a panel jóváhagyást kér; az olvasó hívások maguktól futnak.
- Kulcsot nem kezel: a Claude Code a saját bejelentkezésével fut, a bolt-token a gépeden marad.

| Kapcsoló | Leírás |
|---|---|
| `--port <port>` | helyi port (alapértelmezés: 47600) |
| `--open` | a párosító link megnyitása a böngészőben |
| `--allow-origin <origin...>` | további engedélyezett webes eredet (fejlesztéshez) |

## Kapcsolódó repók

Ez a három repó együtt alkotja a Haszno agent SDK-t:

| Repó | Csomag | Leírás |
|---|---|---|
| [haszno-labs/haszno-cli](https://github.com/haszno-labs/haszno-cli) | `@haszno/cli` (bin: `haszno`) | **Ez a repó** — parancssori felület |
| [haszno-labs/haszno-mcp](https://github.com/haszno-labs/haszno-mcp) | `@haszno/mcp` (bin: `haszno-mcp`) | MCP szerver Claude Code-hoz |
| [haszno-labs/haszno-skill](https://github.com/haszno-labs/haszno-skill) | — | Claude agent skill (SKILL.md) |

### Hogyan működnek együtt

- A **skill** (`haszno-skill`) megmondja Claude-nak, mikor és hogyan használja a
  Haszno eszközöket. Ha az MCP szerver elérhető, az MCP eszközöket hívja; ha nincs,
  a CLI-t futtatja fallbackként.
- A **CLI** és az **MCP szerver** ugyanazt az API kulcsot és konfigurációs fájlt
  (`~/.config/haszno/config.json`) használják — egyszeri `haszno login` mindkettőt
  konfigurálja.
- A **CLI** telepítve van globálisan (`npm i -g @haszno/cli`), az **MCP szerver**
  `npx`-en keresztül fut (`claude mcp add haszno -- npx -y @haszno/mcp`).

---

## Fejlesztés

```bash
npm install
npm run build
npm test
npm run typecheck
```

Fejlesztői dokumentáció: [https://docs.haszno.com](https://docs.haszno.com)

---

## Licenc

MIT — lásd a [LICENSE](./LICENSE) fájlt.
