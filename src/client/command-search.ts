/**
 * Finds a command from everyday words („késik a rendelés”, „mi fogy ki”), offline.
 * Names and descriptions come from the registered commands; WORDS only adds what people say instead of them.
 */
import type { Command } from 'commander'

/** Command path → words of merchants and agents, without accents. Every path must exist (command-search.test.ts). */
export const WORDS: Record<string, string> = {
  today: 'teendo teendok teendom tennivalo csinaljak dolgom napi surgos fontos todo tasks urgent',
  approvals: 'jovahagyas jovahagyasra jovahagyni jovahagyasom engedely engedelyezes ugynok varakozo dontes approval approve agent waiting',
  returns: 'visszakuldes visszaru elallas csere visszaterites reklamacio refund withdrawal',
  reviews: 'ertekeles ertekelesek velemeny velemenyek csillag panasz rating feedback',
  stores: 'bolt boltok boltjaim webshopjaim weboldalaim mennek osszes attekintes forgalom bevetel eladas visszaesett visszaeses csokkent kevesebb romlik leallt '
    + 'overview sales revenue drop performance',
  'stores show': 'bolt forgalom bevetel eladas napi statisztika legkelendobb legjobban fogyo stats bestseller',
  'stores diagnose': 'miert visszaesett visszaeses visszaesik csokkent kevesebb leallt oka okok vizsgalat diagnosztika forgalom rendeles drop reason why diagnosis',
  'stores texts bulk preview': 'tomeges tomegesen sok tobb termekszoveg termekleiras leiras atiras seo meta batch many',
  'stores texts bulk save': 'tomeges tomegesen termekszoveg termekleiras leiras mentes batch',
  'stores texts bulk undo': 'tomeges visszaallitas visszavon termekszoveg leiras restore',
  'stores texts list': 'termekszoveg termekleiras szoveg leiras seo pontszam gyenge hianyzo meta description score',
  'stores texts show': 'termekszoveg termekleiras szoveg leiras seo meta kulcsszo description',
  'stores texts save': 'termekszoveg termekleiras szoveg leiras seo meta atiras atir javit modosit rewrite description title',
  'media list': 'kepek videok generalt studio higgsfield kreativ media kredit egyenleg modell images videos creative credits',
  'media create': 'kep kepet video videot generalas generalj keszits termekfoto reklamkep reklamvideo banner studio higgsfield seedance kling muse hattercsere szereplocsere swap background kredit kreativ media image picture photo generate creative ad',
  'media get': 'kep video elkeszult kesz letoltes allapot studio download status',
  restock: 'keszlet keszleten raktar raktaron utanrendeles kifogy elfogy elfogyott fogy hiany potlas beszerzes rendeljek stock inventory reorder',
  'restock orders': 'beszerzes beszerzesek beszallitoi piszkozat megrendelve keszlet purchase',
  'restock draft': 'beszerzes piszkozat utanrendeles keszlet rendeljek purchase reorder',
  'pack list': 'csomagolas csomagolni csomagolnom becsomagolni becsomagol raktar pakolni pakolas rendeles packing parcel box',
  'pack labels': 'csomagcimke cimke cimkek cimkeket nyomtat nyomtatas kinyomtat futar foxpost gls mpl label print',
  'pack done': 'becsomagolva becsomagoltam csomag kesz packed',
  'pack undo': 'becsomagolva megsem visszavon csomag unpacked',
  'pack close': 'napi zaras lezaras mpl posta futar feladojegyzek manifest',
  'stock count': 'leltar leltarozas leltarozni megszamol szamolas vonalkod vonalkodolvaso szkenner csv keszletfeltoltes stocktake inventory barcode scanner',
  'security list': 'biztonsag boltbiztonsag serulekeny serulekenyseg sebezheto sebezhetoseg feltores hacker bovitmeny plugin vulnerability cve ci',
  'security plan': 'biztonsag serulekenyseg javitas frissites bovitmeny plugin update repair fix',
  credits: 'kredit kreditkorlat kreditkeret kreditlimit korlat koltes credits spending cap',
  'credits limits': 'kreditek fogyas felhasznalas keretek limits usage',
  'credits limit set': 'kreditkorlat kreditkeret beallitas figyelmeztetes watch',
  'credits limit remove': 'kreditkorlat kreditkeret torles feloldas',
  'credits limit off': 'kreditkorlat kreditkeret leallitas tiltas nulla',
  watchers: 'figyelo figyelok riasztas eszrevetel talalat monitor watcher alert',
  'watchers list': 'figyelo figyelok dragulas elfekvo szezon kategoria kepleiras hianyzo eredmeny riasztas talalat watcher alert findings',
  'watchers on': 'figyelo figyelok bekapcsolas bekapcsol enable',
  'watchers off': 'figyelo figyelok kikapcsolas kikapcsol leallit disable',
  'watchers costs': 'fizetesi dij szallitasi koltseg bankkartya payment fee shipping cost',
  'watchers run': 'figyelo figyelok atnezes ellenorzes most',
  'watchers dismiss': 'figyelo talalat elrejtes most nem',
  'watchers act': 'figyelo talalat javaslat elfogadas keres',
  'mail-templates list': 'levelsablon levelsablonok email e-mail sablon sablonok level template',
  'mail-templates create': 'levelsablon uj email sablon level udvozlo template new',
  'mail-templates edit': 'levelsablon email sablon level szerkesztes atiras modosit template',
  'mail-templates check': 'levelsablon email level ellenorzes hibas link',
  'mail-templates publish': 'levelsablon email sablon elesites kozzetetel',
  'orders late': 'kesik keses keso kesnek kesedelem csuszik lekeste elakadt feladas szallitas beszallito late delayed dispatch overdue',
  'orders list': 'rendeles megrendeles vasarlas vevo vevok orders sales',
  'orders watch': 'rendeles figyeles ertesit erkezik monitor',
  'orders ship': 'szallitas feladva postaz kiszallitas csomag shipped',
  'products list': 'termek termekeim arres haszon veszteseg veszteseges arak margin loss',
  'products price-plan': 'arazas ar arak emeles csokkentes atarazas reprice price',
  'proposals list': 'arjavaslat javaslat jovahagyas fuggo arak pending price',
  'rules list': 'szabaly automatizalas automatikus automation',
  'connections list': 'bekotes bekotott kapcsolat csatlakoztatott connected integration',
  'shop my': 'hirdetes hirdeteseim aprohirdetes elado classified ads',
  'mailer send': 'level levelet email emailt kuldes kuldj hirlevel resend smtp mail letter',
  'mailer status': 'level levelkuldes email resend kvota egyenleg quota',
  'mailer domains add': 'email kuldo domain dns dkim spf hitelesites resend',
  'mailer env': 'resend sdk atallas env migrate',
  'google check': 'google helyezes kereso talalat seo ranking page',
  'google topic': 'honlap weboldal temaja temakor vezetok verseny lathatosag helyezes topic visibility leaders',
  'google guide': 'google helyezes kereso seo ranking',
  'data competitors': 'versenytars versenytarsak konkurencia konkurens rival competitor',
  'data offers': 'versenytars konkurencia piaci ar arak osszehasonlitas market price',
  'data keyword': 'kulcsszo kereses keresett mennyien volumen keyword volume',
  report: 'napi jelentes osszefoglalo daily summary',
  feedback: 'visszajelzes hibajelentes bejelentes otlet javaslat panasz uzenet csapat dicseret bug idea suggestion',
  star: 'csillag github tetszik koszonet like',
  login: 'belepes bejelentkezes jelszo fiok signin',
  doctor: 'hiba nem mukodik nem megy ellenorzes problema error broken debug',
  'webshop designs': 'dizajn sablon sablonok kinezet kinezetek stilus tema webshop design theme look template',
  'webshop own-designs list': 'sajat dizajn dizajnjaim feltoltott html css own design',
  'webshop own-designs upload': 'sajat dizajn feltoltes feltolt html css weblap claude design upload',
  'webshop own-designs delete': 'sajat dizajn torles html design',
  'webshop templates list': 'sajat sablon sablonjaim sablonok minta mintak mintaim elmentett oldal own templates',
  'webshop templates save': 'sajat sablon minta mentes elmentes oldal vazlat save template',
  'webshop templates apply': 'sajat sablon minta alkalmazas betesz vazlat apply template',
  'webshop templates delete': 'sajat sablon minta torles template',
  'deploy status': 'telepites telepitesek telepult kiment eles coolify vercel szerver hosting tarhely alkalmazas fut deployment',
  'deploy log': 'telepites telepitesi naplo miert hibas epult build coolify vercel failed',
  'deploy redeploy': 'ujratelepites ujratelepit telepitsd ujraepit ujrainditas coolify vercel rebuild',
  'tool ls': 'mcp eszkoz eszkozok eszkozei tools',
  'tool describe': 'mcp eszkoz adatai bemenet leiras inputs schema',
  upload: 'kep kepet kepek foto fenykep fajl feltoltes feltolt picture image photo',
  'page publish': 'html markdown svg oldal oldalkent mentes mentsd kozzetetel megosztas link riport artifact dashboard',
  'page list': 'html oldalaim mentett riportok artifact',
  'page get': 'html oldal letoltes forras artifact',
  'page open': 'html oldal megnyitas bongeszo link artifact',
  'page versions': 'html oldal valtozatok verziok elozmeny history artifact',
  'page restore': 'html oldal visszaallitas allitsd vissza korabbi regi valtozat verzio undo artifact',
  'page edit': 'html oldal modositas modositsd javitas atiras csere szoveg artifact',
  'page look': 'html oldal megnezes megnezni kinezet kinez kiprobalas teszteles gombok mukodnek hibak kepernyokep telefon bongeszo screenshot preview artifact',
  'page delete': 'html oldal torles artifact',
  'webshop pages': 'weboldal oldal szerkesztes honlap site page',
  'ads campaigns list': 'hirdetes kampany google reklam campaign',
  'booking appointments': 'foglalas idopont naptar appointment calendar',
  'szamlazo status': 'haszno szamlazo szamlazas sajat nav eles teszt beallitas invoicing',
  'szamlazo list': 'haszno szamlazo szamlak szamlaim nav elfogadta elutasitotta invoices',
  'szamlazo issue': 'haszno szamlazo szamla szamlat tesztszamla probaszamla kiallitas kiallit invoice',
  'szamlazo storno': 'haszno szamlazo sztorno sztornoz sztornozd reverse cancel',
  'szamlazo report': 'haszno szamlazo nav bejelentes jelentes ujrakuldes bekuldes resend report',
  'szamlazo pdf': 'haszno szamlazo szamla letoltes letolt nyomtat download',
  'szamlazo taxpayer': 'haszno szamlazo adoszam ceg cegnev vevo tax company',
  'szamlazzhu status': 'szamlazz szamlazo szamlazas bekotve kapcsolat elotag beallitas invoicing',
  'szamlazzhu list': 'szamlak szamlaim dijbekero nyugta bizonylat kifizetetlen invoices',
  'szamlazzhu issue': 'szamla szamlat dijbekero dijbekerot elolegszamla vegszamla helyesbito szallitolevel kiallitas kiallit invoice proforma',
  'szamlazzhu receipt': 'nyugta nyugtat blokk receipt',
  'szamlazzhu storno': 'sztorno sztornoz sztornozd szamla ervenytelen reverse',
  'szamlazzhu pay': 'szamla kifizettek kifizetve befizetes fizetes paid payment',
  'szamlazzhu pdf': 'szamla letoltes letolt nyomtat download',
  'szamlazzhu taxpayer': 'adoszam ceg cegnev vevo tax company',
  'szamlazzhu feed': 'bejovo szamla szamlak bank tranzakcio incoming',
  'szamlazzhu feed pay': 'bejovo szamla beszallito kifizettem kifizetes befizetes incoming paid payment',
  'docs search': 'dokumentacio leiras fejlesztoi api webhook documentation',
}

/** Commands of the Haszno team, and the helpers around the commands. */
const LEFT_OUT = new Set(['admin', 'completion', 'help'])
const FILLER = new Set(('a az es egy egyik is hogy hogyan mi mit mik miert van vannak volt nem ne ki el meg be fel le kell nekem nekunk en az o ez azt ezt '
  + 'melyik mennyi hany hol mikor most ma lehet tudom akarok szeretnem kerem haszno the a an of to my is are what how do i in for and show list').split(' '))

const fold = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
const wordsOf = (text: string) => fold(text).split(/[^a-z0-9]+/).filter(Boolean)

/** The same word with another ending: „rendelések” and „rendelés”, „visszaesett” and „visszaesés”. */
function alike(a: string, b: string): boolean {
  if (a === b) return true
  const shorter = Math.min(a.length, b.length)
  let common = 0
  while (common < shorter && a[common] === b[common]) common++
  return common >= 4 && common >= shorter - 1
}

export interface FoundCommand { path: string; description: string }

/** Letters the two words begin with alike: „levélsablonjaim” is nearer to „levelsablon” than to „level”. */
function sharedStart(a: string, b: string): number {
  let n = 0
  while (n < a.length && a[n] === b[n]) n++
  return n
}

/** The best commands below `under` for the typed words, best first; empty when nothing clearly fits. */
export function searchCommands(under: Command, query: string, { limit = 3, accept = () => true }: { limit?: number; accept?: (command: Command) => boolean } = {}): FoundCommand[] {
  const typed = [...new Set(wordsOf(query))].filter((word) => word.length > 1 && !FILLER.has(word))
  if (!typed.length) return []
  const found: (FoundCommand & { score: number; near: number })[] = []
  const visit = (command: Command, path: string[]) => {
    for (const child of command.createHelp().visibleCommands(command)) {
      if (!command.commands.includes(child) || (!command.parent && LEFT_OUT.has(child.name()))) continue
      const at = [...path, child.name()]
      const words = WORDS[at.join(' ')]
      if ((words || !child.commands.length) && accept(child)) {
        const said = [...at.flatMap(wordsOf), ...wordsOf(words ?? '')]
        const described = wordsOf(child.description())
        const score = typed.reduce((sum, word) => sum + (said.some((w) => alike(word, w)) ? 3 : described.some((w) => alike(word, w)) ? 1 : 0), 0)
        // One word of a description alone says too little.
        if (score >= 3) found.push({ path: at.join(' '), description: child.description(), score, near: typed.reduce((sum, word) => sum + Math.max(0, ...said.map((w) => sharedStart(word, w))), 0) })
      }
      visit(child, at)
    }
  }
  const parents: string[] = []
  for (let command: Command | null = under; command?.parent; command = command.parent) parents.unshift(command.name())
  visit(under, parents)
  return found.sort((a, b) => b.score - a.score || b.near - a.near).slice(0, limit).map(({ path, description }) => ({ path, description }))
}
