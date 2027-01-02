#!/usr/bin/env node
import {
  MAX_RETRY_AFTER_MS,
  assertSecureUrl,
  isSecureUrl,
  isShopToken,
  retryAfterMs
} from "./chunk-SWXR5H34.js";
import {
  CodedError,
  DAILY_LIMIT_CODES,
  HasznoApiError,
  NetworkError,
  docsUrl,
  invalidResponse,
  lostWriteError,
  uncertainWrite
} from "./chunk-AK6JEOLE.js";
import {
  resolveConnection
} from "./chunk-PQOAEPGR.js";

// src/client/invocation-diagnostics.ts
function invocationResult(exitCode, error, code) {
  if (exitCode === 0) return { outcome: "ok" };
  const status = error instanceof HasznoApiError ? error.status : void 0;
  if (status === 401 || status === 403 || code === "forbidden" || code === "confirmation_required") {
    return { outcome: "blocked", reason: "permission_denied" };
  }
  if (code === "credentials_required") return { outcome: "blocked", reason: "not_configured" };
  if (status === 404 || code === "not_found") return { outcome: "blocked", reason: "not_available" };
  if (exitCode === 2 || status === 400 || status === 422 || code === "invalid_input") {
    return { outcome: "error", reason: "invalid_input" };
  }
  if (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) {
    return { outcome: "error", reason: "timeout" };
  }
  return { outcome: "error", reason: "tool_error" };
}
async function reportCliInvocation(enabled, { baseUrl, apiKey }, target, result) {
  if (!enabled || !isShopToken(apiKey) || target.length > 76 || !/^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)*$/.test(target)) return;
  try {
    const url = new URL(`${baseUrl}/api/agent/diagnostics`);
    if (url.username || url.password || url.search || url.hash) return;
    if (!isSecureUrl(url)) return;
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ source: "cli", kind: "invocation", target, ...result }),
      redirect: "error",
      signal: AbortSignal.timeout(750)
    });
    await response.body?.cancel();
  } catch {
  }
}

// src/client/command-search.ts
var WORDS = {
  today: "teendo teendok teendom tennivalo csinaljak dolgom napi surgos fontos todo tasks urgent",
  approvals: "jovahagyas jovahagyasra jovahagyni jovahagyasom engedely engedelyezes ugynok varakozo dontes approval approve agent waiting",
  returns: "visszakuldes visszaru elallas csere visszaterites reklamacio refund withdrawal",
  reviews: "ertekeles ertekelesek velemeny velemenyek csillag panasz rating feedback",
  stores: "bolt boltok boltjaim webshopjaim weboldalaim mennek osszes attekintes forgalom bevetel eladas visszaesett visszaeses csokkent kevesebb romlik leallt overview sales revenue drop performance",
  "stores show": "bolt forgalom bevetel eladas napi statisztika legkelendobb legjobban fogyo stats bestseller",
  "stores diagnose": "miert visszaesett visszaeses visszaesik csokkent kevesebb leallt oka okok vizsgalat diagnosztika forgalom rendeles drop reason why diagnosis",
  "stores texts bulk preview": "tomeges tomegesen sok tobb termekszoveg termekleiras leiras atiras seo meta batch many",
  "stores texts bulk save": "tomeges tomegesen termekszoveg termekleiras leiras mentes batch",
  "stores texts bulk undo": "tomeges visszaallitas visszavon termekszoveg leiras restore",
  "stores texts list": "termekszoveg termekleiras szoveg leiras seo pontszam gyenge hianyzo meta description score",
  "stores texts show": "termekszoveg termekleiras szoveg leiras seo meta kulcsszo description",
  "stores texts save": "termekszoveg termekleiras szoveg leiras seo meta atiras atir javit modosit rewrite description title",
  "media list": "kepek videok generalt studio higgsfield kreativ media kredit egyenleg modell images videos creative credits",
  "media create": "kep kepet video videot generalas generalj keszits termekfoto reklamkep reklamvideo banner studio higgsfield seedance kling muse hattercsere szereplocsere swap background kredit kreativ media image picture photo generate creative ad",
  "media get": "kep video elkeszult kesz letoltes allapot studio download status",
  restock: "keszlet keszleten raktar raktaron utanrendeles kifogy elfogy elfogyott fogy hiany potlas beszerzes rendeljek stock inventory reorder",
  "restock orders": "beszerzes beszerzesek beszallitoi piszkozat megrendelve keszlet purchase",
  "restock draft": "beszerzes piszkozat utanrendeles keszlet rendeljek purchase reorder",
  "pack list": "csomagolas csomagolni csomagolnom becsomagolni becsomagol raktar pakolni pakolas rendeles packing parcel box",
  "pack labels": "csomagcimke cimke cimkek cimkeket nyomtat nyomtatas kinyomtat futar foxpost gls mpl label print",
  "pack done": "becsomagolva becsomagoltam csomag kesz packed",
  "pack undo": "becsomagolva megsem visszavon csomag unpacked",
  "pack close": "napi zaras lezaras mpl posta futar feladojegyzek manifest",
  "stock count": "leltar leltarozas leltarozni megszamol szamolas vonalkod vonalkodolvaso szkenner csv keszletfeltoltes stocktake inventory barcode scanner",
  "security list": "biztonsag boltbiztonsag serulekeny serulekenyseg sebezheto sebezhetoseg feltores hacker bovitmeny plugin vulnerability cve ci",
  "security plan": "biztonsag serulekenyseg javitas frissites bovitmeny plugin update repair fix",
  credits: "kredit kreditkorlat kreditkeret kreditlimit korlat koltes credits spending cap",
  "credits limits": "kreditek fogyas felhasznalas keretek limits usage",
  "credits limit set": "kreditkorlat kreditkeret beallitas figyelmeztetes watch",
  "credits limit remove": "kreditkorlat kreditkeret torles feloldas",
  "credits limit off": "kreditkorlat kreditkeret leallitas tiltas nulla",
  watchers: "figyelo figyelok riasztas eszrevetel talalat monitor watcher alert",
  "watchers list": "figyelo figyelok dragulas elfekvo szezon kategoria kepleiras hianyzo eredmeny riasztas talalat watcher alert findings",
  "watchers on": "figyelo figyelok bekapcsolas bekapcsol enable",
  "watchers off": "figyelo figyelok kikapcsolas kikapcsol leallit disable",
  "watchers costs": "fizetesi dij szallitasi koltseg bankkartya payment fee shipping cost",
  "watchers run": "figyelo figyelok atnezes ellenorzes most",
  "watchers dismiss": "figyelo talalat elrejtes most nem",
  "watchers act": "figyelo talalat javaslat elfogadas keres",
  "mail-templates list": "levelsablon levelsablonok email e-mail sablon sablonok level template",
  "mail-templates create": "levelsablon uj email sablon level udvozlo template new",
  "mail-templates edit": "levelsablon email sablon level szerkesztes atiras modosit template",
  "mail-templates check": "levelsablon email level ellenorzes hibas link",
  "mail-templates publish": "levelsablon email sablon elesites kozzetetel",
  "orders late": "kesik keses keso kesnek kesedelem csuszik lekeste elakadt feladas szallitas beszallito late delayed dispatch overdue",
  "orders list": "rendeles megrendeles vasarlas vevo vevok orders sales",
  "orders watch": "rendeles figyeles ertesit erkezik monitor",
  "orders ship": "szallitas feladva postaz kiszallitas csomag shipped",
  "products list": "termek termekeim arres haszon veszteseg veszteseges arak margin loss",
  "products price-plan": "arazas ar arak emeles csokkentes atarazas reprice price",
  "proposals list": "arjavaslat javaslat jovahagyas fuggo arak pending price",
  "rules list": "szabaly automatizalas automatikus automation",
  "connections list": "bekotes bekotott kapcsolat csatlakoztatott connected integration",
  "shop my": "hirdetes hirdeteseim aprohirdetes elado classified ads",
  "mailer send": "level levelet email emailt kuldes kuldj hirlevel resend smtp mail letter",
  "mailer status": "level levelkuldes email resend kvota egyenleg quota",
  "mailer domains add": "email kuldo domain dns dkim spf hitelesites resend",
  "mailer env": "resend sdk atallas env migrate",
  "google check": "google helyezes kereso talalat seo ranking page",
  "google topic": "honlap weboldal temaja temakor vezetok verseny lathatosag helyezes topic visibility leaders",
  "google guide": "google helyezes kereso seo ranking",
  "data competitors": "versenytars versenytarsak konkurencia konkurens rival competitor",
  "data shop-report": "boltelemzes elemzes webshop versenytars piaci kep hol all a piacon arak akcio kinalat shop report analysis",
  "data offers": "versenytars konkurencia piaci ar arak osszehasonlitas market price",
  "data keyword": "kulcsszo kereses keresett mennyien volumen keyword volume",
  report: "napi jelentes osszefoglalo daily summary",
  feedback: "visszajelzes hibajelentes bejelentes otlet javaslat panasz uzenet csapat dicseret bug idea suggestion",
  star: "csillag github tetszik koszonet like",
  login: "belepes bejelentkezes jelszo fiok signin",
  doctor: "hiba nem mukodik nem megy ellenorzes problema error broken debug",
  "webshop designs": "dizajn sablon sablonok kinezet kinezetek stilus tema webshop design theme look template",
  "webshop own-designs list": "sajat dizajn dizajnjaim feltoltott html css own design",
  "webshop own-designs upload": "sajat dizajn feltoltes feltolt html css weblap claude design upload",
  "webshop own-designs delete": "sajat dizajn torles html design",
  "webshop templates list": "sajat sablon sablonjaim sablonok minta mintak mintaim elmentett oldal own templates",
  "webshop templates save": "sajat sablon minta mentes elmentes oldal vazlat save template",
  "webshop templates apply": "sajat sablon minta alkalmazas betesz vazlat apply template",
  "webshop templates delete": "sajat sablon minta torles template",
  "deploy status": "telepites telepitesek telepult kiment eles coolify vercel szerver hosting tarhely alkalmazas fut deployment",
  "deploy log": "telepites telepitesi naplo miert hibas epult build coolify vercel failed",
  "deploy redeploy": "ujratelepites ujratelepit telepitsd ujraepit ujrainditas coolify vercel rebuild",
  "tool ls": "mcp eszkoz eszkozok eszkozei tools",
  "tool describe": "mcp eszkoz adatai bemenet leiras inputs schema",
  upload: "kep kepet kepek foto fenykep fajl feltoltes feltolt picture image photo",
  "webshop pages": "weboldal oldal szerkesztes honlap site page",
  "ads campaigns list": "hirdetes kampany google reklam campaign",
  "booking appointments": "foglalas idopont naptar appointment calendar",
  "szamlazo status": "haszno szamlazo szamlazas sajat nav eles teszt beallitas invoicing",
  "szamlazo list": "haszno szamlazo szamlak szamlaim nav elfogadta elutasitotta invoices",
  "szamlazo issue": "haszno szamlazo szamla szamlat tesztszamla probaszamla kiallitas kiallit invoice",
  "szamlazo storno": "haszno szamlazo sztorno sztornoz sztornozd reverse cancel",
  "szamlazo report": "haszno szamlazo nav bejelentes jelentes ujrakuldes bekuldes resend report",
  "szamlazo pdf": "haszno szamlazo szamla letoltes letolt nyomtat download",
  "szamlazo taxpayer": "haszno szamlazo adoszam ceg cegnev vevo tax company",
  "szamlazzhu status": "szamlazz szamlazo szamlazas bekotve kapcsolat elotag beallitas invoicing",
  "szamlazzhu list": "szamlak szamlaim dijbekero nyugta bizonylat kifizetetlen invoices",
  "szamlazzhu issue": "szamla szamlat dijbekero dijbekerot elolegszamla vegszamla helyesbito szallitolevel kiallitas kiallit invoice proforma",
  "szamlazzhu receipt": "nyugta nyugtat blokk receipt",
  "szamlazzhu storno": "sztorno sztornoz sztornozd szamla ervenytelen reverse",
  "szamlazzhu pay": "szamla kifizettek kifizetve befizetes fizetes paid payment",
  "szamlazzhu pdf": "szamla letoltes letolt nyomtat download",
  "szamlazzhu taxpayer": "adoszam ceg cegnev vevo tax company",
  "szamlazzhu feed": "bejovo szamla szamlak bank tranzakcio incoming",
  "szamlazzhu feed pay": "bejovo szamla beszallito kifizettem kifizetes befizetes incoming paid payment",
  "docs search": "dokumentacio leiras fejlesztoi api webhook documentation"
};
var LEFT_OUT = /* @__PURE__ */ new Set(["admin", "completion", "help"]);
var FILLER = new Set("a az es egy egyik is hogy hogyan mi mit mik miert van vannak volt nem ne ki el meg be fel le kell nekem nekunk en az o ez azt ezt melyik mennyi hany hol mikor most ma lehet tudom akarok szeretnem kerem haszno the a an of to my is are what how do i in for and show list".split(" "));
var fold = (text) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
var wordsOf = (text) => fold(text).split(/[^a-z0-9]+/).filter(Boolean);
function alike(a, b) {
  if (a === b) return true;
  const shorter = Math.min(a.length, b.length);
  let common = 0;
  while (common < shorter && a[common] === b[common]) common++;
  return common >= 4 && common >= shorter - 1;
}
function sharedStart(a, b) {
  let n = 0;
  while (n < a.length && a[n] === b[n]) n++;
  return n;
}
function searchCommands(under, query, { limit = 3, accept = () => true } = {}) {
  const typed = [...new Set(wordsOf(query))].filter((word) => word.length > 1 && !FILLER.has(word));
  if (!typed.length) return [];
  const found = [];
  const visit = (command, path2) => {
    for (const child of command.createHelp().visibleCommands(command)) {
      if (!command.commands.includes(child) || !command.parent && LEFT_OUT.has(child.name())) continue;
      const at = [...path2, child.name()];
      const words = WORDS[at.join(" ")];
      if ((words || !child.commands.length) && accept(child)) {
        const said = [...at.flatMap(wordsOf), ...wordsOf(words ?? "")];
        const described = wordsOf(child.description());
        const score = typed.reduce((sum, word) => sum + (said.some((w) => alike(word, w)) ? 3 : described.some((w) => alike(word, w)) ? 1 : 0), 0);
        if (score >= 3) found.push({ path: at.join(" "), description: child.description(), score, near: typed.reduce((sum, word) => sum + Math.max(0, ...said.map((w) => sharedStart(word, w))), 0) });
      }
      visit(child, at);
    }
  };
  const parents = [];
  for (let command = under; command?.parent; command = command.parent) parents.unshift(command.name());
  visit(under, parents);
  return found.sort((a, b) => b.score - a.score || b.near - a.near).slice(0, limit).map(({ path: path2, description }) => ({ path: path2, description }));
}

// src/client/did-you-mean.ts
var DESTRUCTIVE = /^(--)?(yes|force|apply|delete|remove|rm|cancel|reject|rollback|revoke|destroy|purge|reset|approve|publish|unpublish|unlist|disable|uninstall)(-|$)/;
var SECRET_NAME = /pass|pwd|psw|secret|tok|key(?!word)|auth|cookie|cred|jelsz|approval/i;
var norm = (value) => value.toLowerCase().replace(/(?!^)[-_]/g, "").replace(/^-+/, "");
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_2, j) => i ? j ? 0 : i : j));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}
function unmistakable(typed, name) {
  if (typed === name) return true;
  if (typed.length === name.length) return distance(typed, name) === 1 && [...typed].sort().join("") === [...name].sort().join("");
  return typed.length === name.length + 1 && typed.replace(/(.)\1/, "$1") === name;
}
function closest(typed, candidates) {
  const word = norm(typed);
  const limit = word.length < 3 ? 0 : word.length < 6 ? 1 : 2;
  const ranked = candidates.map((names) => ({ name: names[0], score: Math.min(...names.map((n) => distance(word, norm(n)))) })).sort((a, b) => a.score - b.score);
  const [best, next] = ranked;
  if (!best || best.score > limit || next?.score === best.score) return void 0;
  if (DESTRUCTIVE.test(best.name) && !unmistakable(word, norm(best.name))) return void 0;
  return best.name;
}
var SAME_MEANING = [["list", "ls"], ["show", "get", "view"], ["search", "find"]];
function synonym(typed, candidates) {
  const words = SAME_MEANING.find((group) => group.includes(norm(typed)));
  return words && candidates.find((names) => names.some((name) => words.includes(name)))?.[0];
}
var visible = (command) => command.commands.filter((c) => !c._hidden);
var commandNames = (command) => visible(command).map((c) => [c.name(), ...c.aliases()]);
function lineage(command) {
  return command.parent ? [...lineage(command.parent), command] : [command];
}
function findOption(command, flag) {
  return lineage(command).reverse().flatMap((c) => c.options).find((o) => o.long === flag || o.short === flag);
}
function scan(root, argv) {
  let command = root;
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") break;
    if (token.length > 1 && token.startsWith("-")) {
      if (!token.includes("=") && findOption(command, token)?.required) i++;
      continue;
    }
    const sub = command.commands.find((c) => c.name() === token || c.aliases().includes(token));
    words.push({ index: i, at: command, sub });
    if (sub) command = sub;
  }
  return { command, words };
}
function shellQuote(value) {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}
var allOptions = (command) => [...command.options, ...command.commands.flatMap(allOptions)];
function mask(root, argv, redact2) {
  const options = allOptions(root);
  const find = (flag) => options.filter((o) => o.long === flag || o.short === flag);
  const secret = (flag) => {
    const found = find(flag);
    return found.length ? found.some((o) => SECRET_NAME.test(o.long ?? "")) : !["--help", "-h"].includes(flag);
  };
  let hideNext;
  return argv.map((token) => {
    const dashed = token.length > 1 && token.startsWith("-");
    const hidden = hideNext === "any" || hideNext === "word" && (!dashed || !find(token.split("=")[0]).length);
    hideNext = void 0;
    if (hidden) return "***";
    if (dashed) {
      const at = token.indexOf("=");
      if (at > 0) return secret(token.slice(0, at)) ? `${token.slice(0, at)}=***` : hide(token, redact2);
      if (secret(token)) hideNext = find(token).some((o) => o.required) ? "any" : "word";
      return token;
    }
    const pair = /^([^=\s{["']+)=/.exec(token);
    return pair && SECRET_NAME.test(pair[1]) ? `${pair[1]}=***` : hide(token, redact2);
  });
}
function hide(token, redact2) {
  const carries = /(authorization|cookie|x-api-key)\s*:|bearer\s|"[^"]*(pass|token|secret|api_?key|authorization)[^"]*"\s*:|:\/\/[^/\s]*:[^/\s]*@/i;
  return carries.test(token) || redact2(token) !== token ? "***" : token;
}
var commandLine = (parts) => ["haszno", ...parts].join(" ");
var didYouMean = (parts) => `Erre gondolt\xE1l? Futtasd: ${commandLine(parts)}`;
function subcommandList(command) {
  const path2 = lineage(command).slice(1).map((c) => c.name());
  const names = visible(command).map((c) => c.name());
  if (names.length <= 15) return `\xC9rv\xE9nyes alparancsok: ${names.join(", ")}`;
  return `A parancsok list\xE1ja: ${commandLine(["help", ...path2])}`;
}
function explainParseError(command, message, argv, redact2) {
  const root = lineage(command)[0];
  const typed = [...argv];
  const unknownFlag = /unknown option '([^'=]+)(?:=[\s\S]*)?'/.exec(message)?.[1];
  const options = lineage(command).reverse().flatMap((c) => c.options).filter((o) => !o.hidden && o.long);
  const names = [...new Set(options.map((o) => o.long))];
  const flag = unknownFlag && closest(unknownFlag, [...names, "--help"].map((name) => [name]));
  if (flag) {
    const at = typed.findIndex((t) => t === unknownFlag || t.startsWith(`${unknownFlag}=`));
    if (at >= 0) typed[at] = flag + typed[at].slice(unknownFlag.length);
  }
  const safe = mask(root, typed, redact2);
  argv.forEach((raw, i) => {
    if (!safe[i].endsWith("***")) return;
    const shown = unknownFlag && raw.startsWith(`${unknownFlag}=`) ? `${unknownFlag}=***` : safe[i];
    message = message.replaceAll(`'${raw}'`, () => `'${shown}'`);
  });
  message = redact2(message);
  const printable = !safe.some((t) => /[\x00-\x1f\x7f]/.test(t));
  const quoted = safe.map(shellQuote);
  const answer2 = (hint) => ({ message, hint });
  if (unknownFlag) {
    const withValue = typed.some((t) => t.startsWith(`${flag}=`));
    if (flag && withValue && !options.some((o) => o.long === flag && (o.required || o.optional))) {
      return answer2(`A(z) ${flag} kapcsol\xF3 nem v\xE1r \xE9rt\xE9ket.`);
    }
    if (flag) return answer2(printable ? didYouMean(quoted) : void 0);
    return answer2(names.length ? `\xC9rv\xE9nyes kapcsol\xF3k: ${names.join(", ")}` : void 0);
  }
  if (/unknown command '/.test(message)) {
    let fixed = false;
    for (; ; ) {
      const word = scan(root, typed).words.find((w) => !w.sub && w.at.commands.length && !w.at.registeredArguments.length);
      if (!word) break;
      const name = closest(typed[word.index], commandNames(word.at)) ?? synonym(typed[word.index], commandNames(word.at));
      if (!name) {
        const said = scan(root, typed).words.filter((w) => w.index >= word.index).map((w) => typed[w.index]).join(" ");
        const found = searchCommands(word.at, said, { accept: (c) => !DESTRUCTIVE.test(c.name()) });
        return answer2(found.length ? `Ezt keresed? ${found.map((f) => `haszno ${f.path}`).join(", ")}` : subcommandList(word.at));
      }
      typed[word.index] = quoted[word.index] = name;
      fixed = true;
    }
    if (!fixed) return answer2();
    return answer2(printable ? didYouMean(quoted) : void 0);
  }
  const choice = /(?:argument|value) '([\s\S]*)' is invalid.* Allowed choices are (.+)\./.exec(message);
  if (choice) {
    const name = closest(choice[1], choice[2].split(", ").map((c) => [c]));
    const option = command.options.concat(root.options).find((o) => message.includes(`option '${o.flags}'`));
    const argument = command.registeredArguments.findIndex((a) => message.includes(`for argument '${a.name()}'`));
    const given = scan(root, argv).words.filter((w) => w.at === command && !w.sub);
    const at = option ? argv.findIndex((t, i) => t === `${option.long}=${choice[1]}` || t === choice[1] && [option.long, option.short].includes(argv[i - 1])) : given[argument]?.index ?? -1;
    if (!name || at < 0 || !printable) return answer2();
    quoted[at] = shellQuote(safe[at].slice(0, safe[at].length - choice[1].length) + name);
    return answer2(didYouMean(quoted));
  }
  if (!printable) return answer2();
  const placeholder = (choices, name) => `<${choices?.join("|") ?? name}>`;
  const valueOf = (o) => o.flags.match(/<[^>]+>|\[[^\]]+\]/)?.[0] ?? "";
  const form = (parts) => answer2(`Helyes forma: ${commandLine(parts)}`);
  const noValue = /option '([^']+)' argument missing/.exec(message)?.[1];
  if (noValue) {
    const option = command.options.concat(root.options).find((o) => o.flags === noValue);
    const at = option ? argv.reduce((last, t, i) => t === option.long || t === option.short ? i : last, -1) : -1;
    if (at < 0) return answer2();
    quoted.splice(at + 1, 0, option.argChoices ? placeholder(option.argChoices, "") : valueOf(option));
    return form(quoted);
  }
  if (/missing required argument|required option '/.test(message)) {
    const found = scan(root, argv);
    const given = found.words.filter((w) => w.at === command && !w.sub).length;
    const missing = command.registeredArguments.slice(given).filter((a) => a.required).map((a) => placeholder(a.argChoices, a.name()));
    quoted.splice((found.words.at(-1)?.index ?? -1) + 1, 0, ...missing);
    for (const option of command.options) {
      if (!option.mandatory || option.defaultValue !== void 0) continue;
      if (argv.some((t) => t === option.long || t === option.short || t.startsWith(`${option.long}=`))) continue;
      quoted.push(option.long, option.argChoices ? placeholder(option.argChoices, "") : valueOf(option));
    }
    return form(quoted.filter(Boolean));
  }
  return answer2();
}

// src/client/szamlazo-hints.ts
var SZAMLAZO_PAGE = "https://haszno.com/app/fejlesztoknek/szamlazo";
var SETTINGS = `${SZAMLAZO_PAGE}?resz=beallitasok`;
var ASK_VAT = "Ne \xEDrd \xE1t az \xE1fakulcsot csak az\xE9rt, hogy \xE1tmenjen: k\xE9rdezd meg a tulajdonost.";
var HINTS = {
  szamlazo_no_seller: `A tulajdonos itt adhatja meg, a b\xF6ng\xE9sz\u0151ben: ${SETTINGS}`,
  szamlazo_no_credentials: `A NAV technikai felhaszn\xE1l\xF3t a tulajdonos itt adhatja meg, a b\xF6ng\xE9sz\u0151ben: ${SETTINGS}`,
  szamlazo_nav_credentials: `A tulajdonos itt ellen\u0151rizheti a NAV-hozz\xE1f\xE9r\xE9st: ${SETTINGS}`,
  szamlazo_live_off: "Most csak tesztsz\xE1mla k\xE9sz\xFClhet (ki\xE1ll\xEDt\xE1sn\xE1l: --env test). Az nem \xE9rv\xE9nyes sz\xE1mla, vev\u0151nek ne add oda.",
  szamlazo_not_found: "Az azonos\xEDt\xF3k: haszno szamlazo list (nem a sz\xE1mla sz\xE1ma)",
  szamlazo_order_invoiced: "Ne hagyd el az --order-id kapcsol\xF3t, hogy \xE1tmenjen: a rendel\xE9s k\xE9tszer lenne sz\xE1ml\xE1zva. Keresd meg a sz\xE1ml\xE1j\xE1t.",
  szamlazo_key_conflict: "N\xE9zd meg, elk\xE9sz\xFClt-e a kor\xE1bbi sz\xE1mla: haszno szamlazo list. \xDAj kulcs csak egy val\xF3ban m\xE1sik sz\xE1ml\xE1hoz kell: futtasd --key \xE9s --yes n\xE9lk\xFCl.",
  szamlazo_other_environment: `A teszt \xE9s az \xE9les m\xF3d k\xF6z\xF6tt a tulajdonos v\xE1lt, itt: ${SETTINGS}. \xC1llapot: haszno szamlazo status`,
  szamlazo_environment_required: "Add meg: --env test vagy --env live",
  szamlazo_test_key: "Tesztkulccsal: --env sandbox",
  szamlazo_test_key_only: "A sandbox m\xF3d \xE9s a --simulate csak tesztkulccsal megy. Rendes kulccsal --env test vagy --env live kell.",
  szamlazo_vat_aam_only: ASK_VAT,
  szamlazo_vat_no_aam: ASK_VAT,
  szamlazo_vat_group: "Ne \xEDrd \xE1t az ad\xF3sz\xE1mot, hogy \xE1tmenjen: ezt a sz\xE1ml\xE1t m\xE1sik sz\xE1ml\xE1z\xF3val kell ki\xE1ll\xEDtani."
};
var szamlazoHint = (code) => code && Object.hasOwn(HINTS, code) ? HINTS[code] : void 0;

// src/client/szamlazzhu-hints.ts
var SZAMLAZZHU_PAGE = "https://haszno.com/app/fejlesztoknek/szamlazzhu";
var HINTS2 = {
  szamlazzhu_no_key: `A tulajdonos itt k\xF6theti be, a b\xF6ng\xE9sz\u0151ben: ${SZAMLAZZHU_PAGE}`,
  szamlazzhu_key_refused: `A tulajdonos itt ellen\u0151rizheti az Agent kulcsot: ${SZAMLAZZHU_PAGE}`,
  szamlazzhu_not_found: "Az azonos\xEDt\xF3k: haszno szamlazzhu list (nem a bizonylat sz\xE1ma)",
  szamlazzhu_not_found_there: "Ellen\u0151rizd a sz\xE1mot. Nyugt\xE1hoz tedd hozz\xE1: --receipt",
  szamlazzhu_order_invoiced: "Keresd meg: haszno szamlazzhu list --q <rendel\xE9ssz\xE1m>",
  szamlazzhu_not_issued: "El\u0151bb: haszno szamlazzhu refresh <id>",
  szamlazzhu_proforma_unclear: `A kifizetett d\xEDjbek\xE9r\u0151b\u0151l a Sz\xE1ml\xE1zz.hu mag\xE1t\xF3l is k\xE9sz\xEDthet sz\xE1ml\xE1t. Ne hagyd el a rendel\xE9st, hogy \xE1tmenjen: a tulajdonos n\xE9zi meg a Sz\xE1ml\xE1zz.hu-n, \xE9s a d\xEDjbek\xE9r\u0151n\xE9l jel\xF6li itt: ${SZAMLAZZHU_PAGE}`,
  szamlazzhu_proforma_other_order: "K\xE9rdezd meg, melyik rendel\xE9sr\u0151l van sz\xF3. Ne hagyd el sem az --order-id, sem a --proforma kapcsol\xF3t, hogy \xE1tmenjen: rossz rendel\xE9s lenne sz\xE1ml\xE1zva, vagy m\xE1sodik sz\xE1mla k\xE9sz\xFClhetne.",
  szamlazzhu_payment_running: "Most nem r\xF6gz\xEDtett\xFCnk semmit. V\xE1rj k\xE9t percet, \xE9s n\xE9zd meg a sz\xE1ml\xE1t a Sz\xE1ml\xE1zz.hu-n. Csak akkor r\xF6gz\xEDtsd \xFAjra, ha a befizet\xE9s nincs ott.",
  szamlazzhu_overpaid: "Nem r\xF6gz\xEDtett\xFCnk semmit. N\xE9zd meg, mi van m\xE1r r\xF6gz\xEDtve: haszno szamlazzhu feed show <id>. Csak akkor tedd hozz\xE1, hogy --allow-overpay, ha ez biztosan egy tov\xE1bbi befizet\xE9s.",
  szamlazzhu_other_account: `Ne \xE1ll\xEDtsd ki \xFAjra a mostani kulccsal. A kor\xE1bbi Agent kulcsot a tulajdonos mentheti el \xFAjra itt: ${SZAMLAZZHU_PAGE}`,
  szamlazzhu_exchange_missing: "Add meg: --bank MNB (az aktu\xE1lis \xE1rfolyam), vagy --bank <bank> --rate <\xE1rfolyam>",
  szamlazzhu_receipt_rate: "Nyugt\xE1n\xE1l mindkett\u0151 kell: --bank <bank> --rate <\xE1rfolyam>",
  szamlazzhu_key_conflict: "N\xE9zd meg, elk\xE9sz\xFClt-e a kor\xE1bbi bizonylat: haszno szamlazzhu list. \xDAj kulcs csak egy val\xF3ban m\xE1sik bizonylathoz kell: futtasd --key \xE9s --yes n\xE9lk\xFCl (a --file JSON-b\xF3l is vedd ki az idempotencyKey mez\u0151t)."
};
var NAMED = {
  szamlazzhu_busy: (id) => `Egy kor\xE1bbi sztorn\xF3 nincs elint\xE9zve. Azt friss\xEDtsd, ne az eredetit: haszno szamlazzhu refresh ${id}. M\xE1sik sztorn\xF3t ne ind\xEDts. Ha bizonytalan marad, a tulajdonos rendezi itt: ${SZAMLAZZHU_PAGE}`,
  szamlazzhu_proforma_unclear: (id) => `${HINTS2.szamlazzhu_proforma_unclear} A d\xEDjbek\xE9r\u0151 azonos\xEDt\xF3ja: ${id}`,
  szamlazzhu_proforma_other_order: (id) => `${HINTS2.szamlazzhu_proforma_other_order} A d\xEDjbek\xE9r\u0151 \xE9s a rendel\xE9se: haszno szamlazzhu show ${id}`,
  szamlazzhu_too_many_attempts: (id) => `Lehet, hogy elk\xE9sz\xFClt, ez\xE9rt ne \xE1ll\xEDts ki \xFAjat. A tulajdonos n\xE9zi meg a Sz\xE1ml\xE1zz.hu-n, \xE9s ha nincs ott, itt jel\xF6li, hogy nem k\xE9sz\xFClt el (a bizonylat azonos\xEDt\xF3ja: ${id}): ${SZAMLAZZHU_PAGE}`
};
var szamlazzhuHint = (code, documentId) => !code ? void 0 : documentId !== void 0 && Object.hasOwn(NAMED, code) ? NAMED[code](documentId) : Object.hasOwn(HINTS2, code) ? HINTS2[code] : void 0;

// src/client/text.ts
import { stripVTControlCharacters } from "util";

// src/client/mcp.ts
var McpToolError = class extends Error {
  /** `first`: the tool's own answer, without the advice for agents that the server adds in further text blocks. */
  constructor(message, first = message) {
    super(message);
    this.first = first;
    this.name = "McpToolError";
  }
  first;
};
function parseRpcBody(text) {
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed);
  const data = text.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).pop();
  if (!data) throw new Error("A Haszno MCP szerver \xFCres v\xE1laszt adott.");
  return JSON.parse(data);
}
var READ_TOOL = /^haszno_(webshop_(list|list_pages|list_widgets|designs|inspect|inspect_page|describe_widget|validate|preview_url|get_theme)|restaurant_get_site|marketing_video_list|studio_overview|site_builder_skill|catalog_(list_rules|search_catalogue|list_import_list)|list_shop_connections|get_shop_settings|stores_overview|store_(list_products|get_product|diagnose|get_text_batch)|list_(dispatch_delay_alerts|approvals|returns|reviews)|today|get_order|watchers_list|packing_list|labels_today|email_templates_list|email_template_(skill|get|preview|check))$/;
var SENT_ONCE = /^haszno_(site_topic|store_preview_text_batch|studio_get)$/;
var PREVIEWS = /^haszno_(store_update_product_texts|watchers_(set|dismiss|request_action)|email_template_publish|studio_generate|packing_mark)$/;
var UNTRUSTED_MARK = "Untrusted content: ";
async function errorDocs(response) {
  try {
    return docsUrl((await response.json()).docs);
  } catch {
    return void 0;
  }
}
async function callMcpTool(name, args, opts = {}) {
  return (await callMcpBlocks(name, args, opts)).join("\n");
}
var sleep = (ms) => new Promise((resolve2) => setTimeout(resolve2, ms));
async function callMcpBlocks(name, args, opts = {}, kind) {
  const repeatable = READ_TOOL.test(name) || name === "haszno_api_call" && args["method"] === "GET" || kind === "read" && !SENT_ONCE.test(name);
  const read = repeatable || kind !== void 0 || SENT_ONCE.test(name) || PREVIEWS.test(name) && args["confirm"] !== true;
  return repeated(repeatable, opts, () => callOnce(name, args, opts, read));
}
async function listMcpTools(opts = {}) {
  const tools = [];
  let cursor;
  do {
    const page = await repeated(true, opts, () => rpc("tools/list", cursor === void 0 ? {} : { cursor }, opts, true));
    if (!Array.isArray(page.tools)) throw invalidResponse();
    tools.push(...page.tools);
    cursor = page.nextCursor === cursor ? void 0 : page.nextCursor;
  } while (cursor);
  return tools;
}
async function repeated(repeatable, opts, send) {
  const attempts = !repeatable || opts.retry === false ? 1 : opts.maxRetries ?? 3;
  for (let attempt = 1; ; attempt++) {
    try {
      return await send();
    } catch (error) {
      const passing = error instanceof NetworkError ? error.name !== "TimeoutError" : error instanceof HasznoApiError && (error.status === 429 || error.status >= 500);
      if (!passing || attempt >= attempts) throw error;
      const asked = error instanceof HasznoApiError ? error.retryAfterMs : void 0;
      await sleep(asked === void 0 ? (opts.retryDelayMs ?? 500) * 2 ** (attempt - 1) : Math.min(asked, MAX_RETRY_AFTER_MS));
    }
  }
}
async function callOnce(name, args, opts, read) {
  const result = await rpc("tools/call", { name, arguments: args }, opts, read);
  const blocks = (result.content ?? []).map((part) => part.text ?? "").filter((text, i) => i === 0 || !text.startsWith(UNTRUSTED_MARK));
  if (result.isError) throw new McpToolError(blocks.join("\n") || "Ismeretlen hiba", blocks[0]);
  return blocks;
}
async function rpc(method, params, opts, read) {
  const conn = resolveConnection(opts, process.env, opts.readConfig);
  if (!conn.apiKey && !conn.basicAuth) throw new CodedError("Ehhez be kell jelentkezni.", "unauthenticated");
  if (!isShopToken(conn.apiKey)) {
    throw new CodedError("Ehhez bolt-kulcs (haszno_\u2026) kell: `haszno configure --api-key <kulcs>` vagy HASZNO_API_TOKEN.", "shop_token_required");
  }
  const fetchFn = opts.fetch ?? fetch;
  assertSecureUrl(conn.baseUrl);
  let response;
  try {
    response = await fetchFn(`${conn.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${conn.apiKey}`
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 6e4),
      redirect: "manual"
    });
  } catch (err) {
    throw read ? new NetworkError(err) : lostWriteError(err);
  }
  if (response.status === 401 || response.status === 403) {
    throw new HasznoApiError(
      response.status,
      "A kulcsot a szerver elutas\xEDtotta. Ellen\u0151rizd: haszno account doctor",
      response.status === 401 ? "unauthenticated" : "forbidden",
      response.headers.get("x-request-id") ?? void 0,
      await errorDocs(response)
    );
  }
  if (!response.ok) {
    const message = "A Haszno MCP szerver hib\xE1t adott.";
    const error = new HasznoApiError(
      response.status,
      !read && response.status >= 500 ? uncertainWrite(message) : message,
      response.status === 429 ? "rate_limited" : "mcp_http_error",
      response.headers.get("x-request-id") ?? void 0,
      await errorDocs(response)
    );
    error.retryAfterMs = retryAfterMs(response);
    throw error;
  }
  let body;
  try {
    body = await response.text();
  } catch (err) {
    throw read ? new NetworkError(err) : lostWriteError(err);
  }
  let answer2;
  try {
    answer2 = parseRpcBody(body);
  } catch (err) {
    throw read ? invalidResponse(err) : lostWriteError(err);
  }
  if (answer2?.error) throw new McpToolError(answer2.error.message ?? "Ismeretlen hiba");
  if (!answer2?.result) throw read ? invalidResponse() : lostWriteError(invalidResponse());
  return answer2.result;
}

// src/client/text.ts
var clean = (value) => typeof value === "string" || typeof value === "number" ? stripVTControlCharacters(String(value)).replace(/[\p{Cc}\p{Cf}]/gu, " ").trim() : "";
var cut = (value, max) => value.length > max ? `${value.slice(0, max - 1)}\u2026` : value;
var whole = (n) => Math.round(n).toLocaleString("hu-HU");
var wantsJson = (cmd) => cmd.optsWithGlobals().json === true;
var terminalJson = (value, indent = 0) => JSON.stringify(value, null, indent).replace(/[\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
var printJson = (value) => {
  process.stdout.write(terminalJson(value, 2) + "\n");
};
var printLines = (lines) => {
  process.stdout.write(lines.join("\n") + "\n");
};
function table(header, rows) {
  const widths = header.map((name, i) => Math.max(name.length, ...rows.map((row) => row[i].length)));
  const line = (row) => row.map((cell2, i) => cell2.padEnd(widths[i])).join(" | ").trimEnd();
  return [line(header), widths.map((w) => "-".repeat(w)).join("-+-"), ...rows.map(line)];
}
function refuseExtraWords(cmd) {
  if (!cmd.args.length) return;
  if (cmd.parent.args[0] === cmd.name()) failCli(`Felesleges sz\xF3 a parancs v\xE9g\xE9n: "${cmd.args[0]}". S\xFAg\xF3: haszno help ${cmd.parent.name()} ${cmd.name()}`, 2, { json: wantsJson(cmd) });
  cmd.parent.unknownCommand();
}
function requireLogin(opts, json) {
  const now = resolveConnection(opts, process.env, opts.readConfig);
  if (!now.apiKey && !now.basicAuth) failCli("Ehhez be kell jelentkezni.", 1, { json, code: "unauthenticated", hint: "Futtasd: haszno login" });
  return { ...opts, ...now };
}
var notOffered = (error) => error instanceof McpToolError && /^(?:MCP error -32602: )?Tool \w+ (?:not found|disabled)/.test(error.message) ? new CodedError("Ezt a szerver ennek a kulcsnak nem k\xEDn\xE1lja. Lehet, hogy a szerver m\xE9g nem ismeri, vagy a kulcs csak m\xE1s ter\xFCletekhez val\xF3: haszno account me", "not_available") : error;
async function answer(cmd, opts, load, lines, hintFor) {
  const json = wantsJson(cmd);
  const http = requireLogin(opts, json);
  let value;
  try {
    value = await load(http);
  } catch (error) {
    return failCli(notOffered(error), 1, { json, hint: hintFor?.(error) });
  }
  if (json) printJson(value);
  else printLines(lines(value));
}
var UUID = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?![^\s@]{0,90}@)/i;
var CONTACT = new RegExp(`${UUID.source}|${/[^\s@]{1,128}@[^\s@]+|(?!\d{4}-\d\d-\d\d)\+?(?<!\d)\d(?:[\s\p{Cf}\p{Pd}()./]{0,3}\d){8,14}(?!\d)|(?<!\d)\d{3}[\s\p{Cf}\p{Pd}./]{1,2}\d{2}[\s\p{Cf}\p{Pd}./]{0,2}\d{2}(?!\d)|(?<!\d)(?!(?:19|20)\d\d\D{1,3}(?:19|20)\d\d)\d{4}[\s\p{Cf}\p{Pd}./]{1,3}\d{4}(?!\d)/u.source}`, "giu");
var TEL = /(?:^tel|[_ -]tel|[a-z]Tel|(?:^|[_ -])TEL)(?:$|[A-Z_ -]|no$|num)/;
var PERSON = /^(?:billing|shipping|delivery|recipient|invoice|contact|addressee)(?:[_ -]?(?:to|info|data|details|contact|party))?$/i;
var isLongNumber = (key, item) => typeof item === "number" && item >= 1e8 && item < 1e15 && !/id$|number$|at$|time|date|gross|net|total|sum|amount|price|cost|value|revenue|spent|paid|fee|count/i.test(key);
var isIdentifier = (key, item) => typeof item === "string" && /id$|number$|^(?:sku|ean|gtin|barcode)$/i.test(key) && /^#?(?!.*(?:tel|phone|mob|whatsapp))(?:(?:[a-z_]+|(?:19|20)\d\d)-)*\w+$/i.test(item);
var isPerson = (key, item) => PERSON.test(key) && !!item && typeof item !== "boolean" && !(typeof item === "number" && item < 1e6);
function visible2(value, contact = false, sanitize = true) {
  if (Array.isArray(value)) return value.map((item) => visible2(item, contact, sanitize));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([key, item]) => contact || !(TEL.test(key) || isPerson(key, item) || isLongNumber(key, item) || /e[-_ ]?mail|phone|mobile|telefon|whatsapp|viber|^tel(?:$|[_ -]|no$|num)|address|street|postal|postcode|zip(?:$|[_ -]?code)|line[_ -]?\d|(?:customer|contact|buyer|first|last|full|billing|shipping|delivery|recipient)[_ -]?(?:name|city)/i.test(key))).map(([key, item]) => [String(visible2(key, contact, sanitize)), isIdentifier(key, item) ? item : visible2(item, contact, sanitize)]));
  }
  if (typeof value !== "string") return value;
  const text = sanitize ? clean(value) : value;
  return contact ? text : text.replace(CONTACT, (found) => UUID.test(found) && !found.includes("@") ? found : "***");
}
function visibleError(error, contact = false) {
  if (error instanceof Error && !contact) {
    error.message = String(visible2(error.message, false, false));
    const { code } = error;
    if (typeof code === "string") Object.assign(error, { code: visible2(code) });
  }
  return error;
}

// src/client/time.ts
function localDateTime(date) {
  const two = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}
function localTimeOf(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "\u2013" : localDateTime(date);
}

// src/client/cli-error.ts
var jsonMode = () => false;
var redactions = [];
function configureCliErrors(isJson2, secrets) {
  jsonMode = isJson2;
  redactions = secrets.filter((s) => Boolean(s)).sort((a, b) => b.length - a.length).map((secret) => {
    const literal = secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = secret.length < 6 ? `(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])` : literal;
    return new RegExp(pattern, "gu");
  });
}
var failing;
function configureCommandErrors(command, wantsJson2, argv = () => process.argv.slice(2)) {
  command.showSuggestionAfterError(false);
  const error = command.error.bind(command);
  command.error = (message, options) => {
    failing = command;
    return error(message, options);
  };
  command.configureOutput({
    outputError: (raw, write) => {
      const { message, hint } = explainParseError(failing ?? command, raw, argv(), redact);
      if (wantsJson2()) {
        writeCliError(message.replace(/^error:\s*/i, ""), { json: true, code: "invalid_input", hint });
      } else {
        write(hint ? `${message}${hint}
` : message);
      }
    }
  });
  for (const child of command.commands) configureCommandErrors(child, wantsJson2, argv);
}
function redactGitHubTokens(value) {
  return value.replace(/(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g, "[kitakarva]");
}
function redactSecrets(value) {
  return redact(value);
}
function redact(value) {
  for (const secret of redactions) value = value.replace(secret, "[kitakarva]");
  return redactGitHubTokens(value.replace(/\bv2:\S+/g, "[kitakarva]").replace(/\bhaszno_(?:live|test|oa|adm)_[A-Za-z0-9_-]+\b/g, "[kitakarva]"));
}
var NO_DATA_HINTS = {
  keyword_not_found: "Pr\xF3b\xE1ld a kapcsol\xF3d\xF3 kulcsszavakat (haszno data related <kulcssz\xF3>), vagy \xEDrd m\xE1s alakban.",
  seasonality_unavailable: "A heti \xE9rdekl\u0151d\xE9s \xEDgy k\xE9rhet\u0151 le: haszno data trend <kulcssz\xF3>",
  domain_not_found: "A domaint www n\xE9lk\xFCl \xEDrd. Adat csak a m\xE9rt boltokr\xF3l van.",
  ean_not_found: 'Keresd meg a term\xE9ket n\xE9v alapj\xE1n: haszno data find "<n\xE9v>"',
  technology_not_found: "Ellen\u0151rizd a technol\xF3gia nev\xE9t, p\xE9ld\xE1ul: WooCommerce.",
  listing_not_found: 'Keresd n\xE9v alapj\xE1n: haszno data places "<n\xE9v>"'
};
var NEW_ADDRESS = "Futtasd \xFAjra a parancsot: \xFAj felt\xF6lt\xE9si c\xEDmet k\xE9r.";
var LOOK_AGAIN = "N\xE9zd meg \xFAjra az el\u0151n\xE9zetet: ugyanez a parancs --yes n\xE9lk\xFCl.";
var WEBSHOP_HINTS = {
  upload_ticket_invalid: NEW_ADDRESS,
  upload_used: NEW_ADDRESS,
  upload_expired: NEW_ADDRESS,
  image_limit: "T\xF6r\xF6lj a m\xE1r nem haszn\xE1lt k\xE9pek k\xF6z\xFCl, ut\xE1na pr\xF3b\xE1ld \xFAjra.",
  draft_changed: LOOK_AGAIN,
  plan_changed: LOOK_AGAIN,
  design_conflict: "A leg\xFAjabb verzi\xF3 sz\xE1ma: haszno webshop own-designs list",
  design_in_use: "Hol l\xE1tszik: haszno webshop own-designs get <azonos\xEDt\xF3>"
};
var OWN_HINTS = {
  unauthenticated: "Futtasd: haszno login",
  shop_token_required: "Futtasd: haszno login (bolt-kulcsot ment el), vagy add meg a HASZNO_API_TOKEN v\xE1ltoz\xF3t.",
  invalid_response: "Ellen\u0151rizd a szerver c\xEDm\xE9t (--api-url, HASZNO_API_URL): haszno account doctor"
};
var ownCode = (err) => {
  const code = err instanceof Error && !(err instanceof HasznoApiError) ? err.code : void 0;
  return typeof code === "string" && /^[a-z]+(?:_[a-z]+)*$/.test(code) ? code : void 0;
};
function apiHint(status, code, context, message = "", retryAfterMs2) {
  if (code && Object.hasOwn(NO_DATA_HINTS, code)) return NO_DATA_HINTS[code];
  if (code && Object.hasOwn(WEBSHOP_HINTS, code)) return WEBSHOP_HINTS[code];
  if (status === 402 && code === "credit_limit") return "Az egyenleget itt t\xF6ltheted fel: https://haszno.com/app/api-egyenleg";
  if (code === "sending_paused") return "A lev\xE9lk\xFCld\xE9s \xE1llapota: haszno mailer status";
  if (code === "idempotency_in_progress") return void 0;
  if (code && DAILY_LIMIT_CODES.includes(code)) {
    const when = retryAfterMs2 === void 0 ? "UTC \xE9jf\xE9lkor" : `ekkor (helyi id\u0151): ${localDateTime(new Date(Date.now() + retryAfterMs2))}`;
    return `A keret ${when} \xFAjul meg, addig az ism\xE9tl\xE9s nem seg\xEDt.`;
  }
  if (context === "repo" && (code === "github_not_connected" || code === "github_token_invalid")) {
    return "Csatlakoztasd a GitHub-fi\xF3kodat itt: https://haszno.com/app/kod-repok";
  }
  if (code === "price_plan_stale" || code === "price_plan_expired") return "K\xE9sz\xEDts \xFAj \xE1raz\xE1si el\u0151n\xE9zetet: haszno products price-plan";
  if (code === "price_plan_not_found") return "Ellen\u0151rizd a m\u0171veletazonos\xEDt\xF3t \xE9s a kiv\xE1lasztott boltot.";
  if (code === "key_not_accepted_here") return "A kulcsod j\xF3, de ez a c\xEDm k\xF6zvetlen\xFCl nem h\xEDvhat\xF3 vele. Nyisd meg a funkci\xF3t itt: https://haszno.com/app, vagy h\xEDvd MCP-n kereszt\xFCl (haszno_api_call).";
  if (status === 401 || code === "unauthenticated") return "Futtasd: haszno login";
  if (status === 403 || code === "forbidden") return "Ellen\u0151rizd a token hat\xF3k\xF6r\xE9t (read/write) \xE9s a bolt-token korl\xE1toz\xE1sait.";
  if (status === 404 || code === "not_found") return "Ellen\u0151rizd az azonos\xEDt\xF3t.";
  if (context !== "repo") {
    if (status === 409 || code === "conflict") {
      return /\bnonce\b/i.test(message) ? "Ism\xE9telt nonce: k\xE9rj \xFAj azonos\xEDt\xF3t (randomUUID), vagy keresd a GET list\xE1ban az eredeti bejegyz\xE9st." : "A jelenlegi \xE1llapot nem engedi a m\u0171veletet. Olvasd be \xFAjra az adatot, \xE9s csak az alapj\xE1n k\xFCldd \xFAjra.";
    }
    if (status === 422 || code === "unprocessable") {
      return /ár-?minimum|minimális ár|árpadló|price floor/i.test(message) ? "Ellen\u0151rizd az \xE1rszintet: a javasolt \xE1r nem lehet az \xE1r-minimum alatt." : "A k\xE9r\xE9s tartalma szab\xE1lyba \xFCtk\xF6zik: olvasd el a hiba\xFCzenetet, \xE9s m\xF3dos\xEDtsd az \xE9rintett \xE9rt\xE9ket.";
    }
  }
  if (code === "watch_too_soon" || status === 429 && /\b10 perc múlva/.test(message)) return "A legut\xF3bbi \xE1tn\xE9z\xE9s tal\xE1latai: haszno watchers";
  if (status === 429 && /\bholnap\b|\btomorrow\b/i.test(message)) return "A mai keret elfogyott: ma m\xE1r nem seg\xEDt az ism\xE9tl\xE9s, pr\xF3b\xE1ld \xFAjra holnap.";
  if (status === 429 && /\begy óra múlva|\ban hour\b/i.test(message)) return "Az \xF3r\xE1nk\xE9nti keret elfogyott: pr\xF3b\xE1ld \xFAjra egy \xF3ra m\xFAlva.";
  if (status === 429 || code === "rate_limited") return "T\xFAl sok k\xE9r\xE9s \u2014 v\xE1rj egy percet \xE9s pr\xF3b\xE1ld \xFAjra.";
  if (status >= 500 && !/bizonytalan/.test(message)) return "A hiba a szerveren van, nem n\xE1lad. Pr\xF3b\xE1ld \xFAjra n\xE9h\xE1ny perc m\xFAlva.";
}
var CliCapturedError = class extends Error {
  constructor(message, code, hint, docs) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.docs = docs;
  }
  code;
  hint;
  docs;
};
var captureDepth = 0;
async function captureCliErrors(fn) {
  captureDepth++;
  try {
    return await fn();
  } finally {
    captureDepth--;
  }
}
function writeCliError(err, { json = jsonMode(), code, human, hint: fallbackHint, context, docs } = {}) {
  if (err instanceof CliExit) throw err;
  if (captureDepth > 0) {
    const apiErr = err instanceof HasznoApiError ? err : void 0;
    const msg = redact(err instanceof Error ? err.message : String(err)).trim().replace(/^Hiba:\s*/, "");
    throw new CliCapturedError(msg, typeof apiErr?.code === "string" && apiErr.code || code || ownCode(err) || "command_failed", fallbackHint && redact(fallbackHint), docsUrl(apiErr?.docs ?? docs));
  }
  if (deferExit) observedFailure = invocationResult(1, err, code);
  const message = redact(err instanceof NetworkError ? err.text : err instanceof Error ? err.message : String(err)).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  const api = err instanceof HasznoApiError ? err : void 0;
  const plain = (text2) => redact(text2).replace(/[\p{Cc}\p{Cf}]/gu, "");
  const apiCode = typeof api?.code === "string" ? plain(api.code) : void 0;
  const requestId = typeof api?.requestId === "string" ? plain(api.requestId) : void 0;
  const ownHint = fallbackHint && redact(fallbackHint);
  const statusHint = api && apiHint(api.status, apiCode, context, message, api.retryAfterMs);
  const hint = szamlazzhuHint(apiCode, api?.documentId) ?? szamlazoHint(apiCode) ?? (api?.mayHaveRun && statusHint && ownHint ? `${statusHint} ${ownHint}` : statusHint ?? ownHint) ?? OWN_HINTS[ownCode(err) ?? code ?? ""] ?? (err instanceof NetworkError ? "Ellen\u0151rizd az internetkapcsolatot \xE9s a c\xEDmet (--api-url, HASZNO_API_URL): haszno account doctor" : void 0);
  const link = docsUrl(api?.docs ?? docs);
  const docsLink = link && redact(link);
  if (json) {
    process.stderr.write(terminalJson({
      error: message,
      code: apiCode || code || (ownCode(err) ?? "command_failed"),
      status: api?.status,
      requestId,
      documentId: api?.documentId,
      hint,
      docs: docsLink
    }) + "\n");
    return;
  }
  let text = human === void 0 ? message.startsWith("Hiba:") ? message : `Hiba: ${message}` : redact(human).trimEnd();
  if (api) {
    text += ` (HTTP ${api.status})`;
    if (apiCode) text += `  [code: ${apiCode}]`;
    if (requestId) text += `  [requestId: ${requestId}]`;
  }
  process.stderr.write(text + "\n");
  if (hint) process.stderr.write(`  \u2192 ${hint}
`);
  if (docsLink) process.stderr.write(`  Dokument\xE1ci\xF3: ${docsLink}
`);
}
function failCli(err, exitCode = 1, options) {
  writeCliError(err, { code: exitCode === 2 ? "invalid_input" : void 0, ...options });
  exitCli(exitCode);
}
function declined(json, asked = process.stdin.isTTY === true) {
  if (!asked) failCli("Nem t\xF6rt\xE9nt semmi: a m\u0171velethez add meg a --yes kapcsol\xF3t.", 1, { json, code: "confirmation_required" });
  if (json) process.stderr.write("Megszak\xEDtva.\n");
  else console.log("Megszak\xEDtva.");
}
var CliExit = class extends Error {
  constructor(exitCode) {
    super("CLI action ended");
    this.exitCode = exitCode;
  }
  exitCode;
};
var deferExit = false;
var observedFailure;
function deferCliExit() {
  deferExit = true;
}
function commandDiagnosticOutcome(code) {
  return code !== 0 && observedFailure ? observedFailure : invocationResult(code);
}
function exitCli(code, originalError) {
  if (deferExit) {
    if (originalError !== void 0) observedFailure = invocationResult(code, originalError);
    throw new CliExit(code);
  }
  process.exit(code);
}

// src/commands/ads.ts
import { Command } from "commander";
import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as readline from "readline";
var ADS_API_BASE = "https://googleads.googleapis.com/v24";
var GCLOUD_LOGIN_CMD = "gcloud auth application-default login --scopes=https://www.googleapis.com/auth/adwords,https://www.googleapis.com/auth/cloud-platform";
var PINNED_SKILL_COMMITS = {
  "coreyhaines31/marketingskills": "0e8a5183e8c9837db26a5645cdb536912c548ceb",
  "google/skills": "479529bf7ccdd2cab8e953c1f1faaf6c4bd96bb6"
};
var ADS_SKILLS = [
  ...["ads", "ad-creative", "conversion-tracking", "attribution", "analytics", "cro", "copywriting", "ab-testing"].map((name) => ({ name, repo: "coreyhaines31/marketingskills", path: `skills/${name}` })),
  ...["google-ads-api-quickstart", "google-ads-api-mcp-setup", "google-ads-api-account-diagnostics"].map((name) => ({ name, repo: "google/skills", path: `skills/ads/${name}` }))
];
function githubHeaders() {
  const h = { "User-Agent": "haszno-cli", Accept: "application/vnd.github+json" };
  const t = process.env["GITHUB_TOKEN"];
  if (t) h["Authorization"] = `Bearer ${t}`;
  return h;
}
function isSafeRelPath(p) {
  if (!p || p.startsWith("/") || p.includes("\\") || p.includes("\0") || /^[A-Za-z]:/.test(p)) return false;
  return p.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}
function defaultSkillsDir() {
  return path.join(os.homedir(), ".claude", "skills");
}
async function installSkills(opts) {
  const selected = opts.only ? ADS_SKILLS.filter((s) => opts.only.includes(s.name)) : ADS_SKILLS;
  const trees = /* @__PURE__ */ new Map();
  const loadTree = (repo) => {
    if (!trees.has(repo)) {
      trees.set(repo, (async () => {
        let sha = opts.latest ? "" : PINNED_SKILL_COMMITS[repo] ?? "";
        if (opts.latest) {
          const c = await fetch(`https://api.github.com/repos/${repo}/commits/HEAD`, { headers: githubHeaders() });
          if (!c.ok) throw new Error(`GitHub commit-lek\xE9rdez\xE9si hiba (${repo}): HTTP ${c.status}`);
          sha = (await c.json()).sha ?? "";
        }
        if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`\xC9rv\xE9nytelen commit SHA (${repo})`);
        const res = await fetch(`https://api.github.com/repos/${repo}/git/trees/${sha}?recursive=1`, { headers: githubHeaders() });
        if (!res.ok) throw new Error(`GitHub f\xE1jllista hiba (${repo}): HTTP ${res.status}`);
        const data = await res.json();
        if (data.truncated) throw new Error(`A GitHub f\xE1jllista csonkolt (${repo}) \u2014 pr\xF3b\xE1ld GITHUB_TOKEN-nel vagy k\xE9s\u0151bb.`);
        return { sha, tree: data.tree ?? [] };
      })());
    }
    return trees.get(repo);
  };
  const root = path.resolve(opts.dir);
  const results = [];
  for (const skill of selected) {
    const target = path.join(root, skill.name);
    if (fs.existsSync(target) && !opts.force) {
      results.push({ name: skill.name, status: "skipped", error: "m\xE1r l\xE9tezik (--force fel\xFCl\xEDrja)" });
      continue;
    }
    try {
      const { sha, tree } = await loadTree(skill.repo);
      const prefix = skill.path + "/";
      const blobs = tree.filter((e) => e.type === "blob" && e.path.startsWith(prefix));
      if (blobs.length === 0) throw new Error(`nem tal\xE1lhat\xF3 a ${skill.repo}/${skill.path} \xFAtvonal`);
      const files = blobs.map((b) => ({ src: b.path, rel: b.path.slice(prefix.length) }));
      for (const f of files) {
        if (!isSafeRelPath(f.rel) || !isSafeRelPath(f.src)) throw new Error(`vesz\xE9lyes \xFAtvonal elutas\xEDtva: ${f.src}`);
        const abs = path.resolve(target, f.rel);
        if (abs !== target && !abs.startsWith(target + path.sep)) throw new Error(`vesz\xE9lyes \xFAtvonal elutas\xEDtva: ${f.src}`);
      }
      const downloaded = [];
      for (const f of files) {
        const url = `https://raw.githubusercontent.com/${skill.repo}/${sha}/${f.src.split("/").map(encodeURIComponent).join("/")}`;
        const res = await fetch(url, { headers: githubHeaders() });
        if (!res.ok) throw new Error(`let\xF6lt\xE9si hiba (${f.src}): HTTP ${res.status}`);
        downloaded.push({ abs: path.resolve(target, f.rel), data: Buffer.from(await res.arrayBuffer()) });
      }
      downloaded.push({ abs: path.join(target, ".haszno-source.json"), data: Buffer.from(JSON.stringify({ repo: skill.repo, path: skill.path, commit: sha }, null, 2) + "\n") });
      if (opts.force) fs.rmSync(target, { recursive: true, force: true });
      for (const d of downloaded) {
        fs.mkdirSync(path.dirname(d.abs), { recursive: true });
        fs.writeFileSync(d.abs, d.data);
      }
      results.push({ name: skill.name, status: "installed", files: downloaded.length });
    } catch (err) {
      results.push({ name: skill.name, status: "failed", error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}
function adsConfigPath() {
  const base = process.env["XDG_CONFIG_HOME"] || path.join(os.homedir(), ".config");
  return path.join(base, "haszno", "google-ads.json");
}
function normalizeCustomerId(raw) {
  if (typeof raw !== "string") return null;
  const id = raw.trim().replace(/-/g, "");
  return /^\d{10}$/.test(id) ? id : null;
}
function readConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(adsConfigPath(), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function writeConfig(cfg) {
  const file = adsConfigPath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 448 });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n", { mode: 384 });
  fs.chmodSync(file, 384);
}
function gcloudToken() {
  return new Promise((resolve2) => {
    try {
      execFile("gcloud", ["auth", "application-default", "print-access-token"], { timeout: 3e4, shell: process.platform === "win32" }, (err, stdout) => {
        const t = err ? "" : String(stdout ?? "").trim();
        resolve2(t || null);
      });
    } catch {
      resolve2(null);
    }
  });
}
async function getAccessToken() {
  const env = process.env["GOOGLE_ADS_TOKEN"]?.trim();
  if (env) return env;
  return gcloudToken();
}
var NO_TOKEN_MSG = `Nincs Google hozz\xE1f\xE9r\xE9si token. Jelentkezz be: ${GCLOUD_LOGIN_CMD}
  (vagy \xE1ll\xEDtsd be a GOOGLE_ADS_TOKEN k\xF6rnyezeti v\xE1ltoz\xF3t)`;
function resolveCtx(opts, json) {
  const cfg = readConfig();
  const rawCustomer = opts.customer ?? process.env["GOOGLE_ADS_CUSTOMER_ID"] ?? cfg.customerId;
  if (!rawCustomer) {
    failCli("Nincs megadva \xFCgyf\xE9lazonos\xEDt\xF3. Futtasd: haszno ads setup --customer 123-456-7890 (vagy --customer <id>).", 2, { json });
  }
  const customerId = normalizeCustomerId(rawCustomer);
  if (!customerId) failCli("Hib\xE1s \xFCgyf\xE9lazonos\xEDt\xF3: 10 sz\xE1mjegy kell (k\xF6t\u0151jellel is megadhat\xF3).", 2, { json });
  const login = process.env["GOOGLE_ADS_LOGIN_CUSTOMER_ID"] ?? cfg.loginCustomerId;
  const loginCustomerId = login ? normalizeCustomerId(login) ?? void 0 : void 0;
  const projectId = process.env["GOOGLE_CLOUD_PROJECT"] || cfg.projectId || void 0;
  return { customerId, loginCustomerId, projectId };
}
function buildHeaders(ctx, token) {
  const h = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  if (ctx.projectId) h["x-goog-user-project"] = ctx.projectId;
  if (ctx.loginCustomerId) h["login-customer-id"] = ctx.loginCustomerId;
  const dev = process.env["GOOGLE_ADS_DEVELOPER_TOKEN"];
  if (dev) h["developer-token"] = dev;
  return h;
}
function maskHeaders(h) {
  const out = { ...h, Authorization: "Bearer ***" };
  if (out["developer-token"]) out["developer-token"] = "***";
  return out;
}
function scrub(text, token) {
  let out = text;
  for (const s of [token, process.env["GOOGLE_ADS_TOKEN"], process.env["GOOGLE_ADS_DEVELOPER_TOKEN"]]) {
    if (s && s.length >= 4) out = out.split(s).join("***");
  }
  return out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/g, "Bearer ***");
}
var AdsCallError = class extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
  code;
};
async function adsSend(ctx, method, apiPath, body, json, throws = false) {
  const failCli2 = (msg, exitCode, o) => {
    if (throws) throw new AdsCallError(String(msg), o.code);
    return failCli(msg, exitCode, o);
  };
  const token = await getAccessToken();
  if (!token) failCli2(NO_TOKEN_MSG, 1, { json, code: "no_token" });
  const write = method === "POST" && !/:(search|searchStream|generate\w+)$/.test(apiPath) && body?.validateOnly !== true;
  const outcome = (message) => write ? uncertainWrite(message) : message;
  let res;
  let text;
  try {
    res = await fetch(`${ADS_API_BASE}${apiPath}`, {
      method,
      headers: buildHeaders(ctx, token),
      body: body === void 0 ? void 0 : JSON.stringify(body),
      signal: AbortSignal.timeout(12e4)
    });
    text = await res.text();
  } catch (err) {
    failCli2(outcome(scrub(err instanceof Error ? err.message : String(err), token)), 1, { json, code: "network_error" });
  }
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { body: text };
  }
  if (!res.ok) {
    const e = (Array.isArray(parsed) ? parsed[0] : parsed)?.error;
    const details = (e?.details ?? []).flatMap((d) => d.errors ?? []).map((x) => x.message).filter(Boolean);
    const msg = [e?.message ?? text.slice(0, 300), ...details].join(" \u2014 ");
    const failure = `Google Ads API hiba (HTTP ${res.status}): ${scrub(msg, token)}`;
    failCli2(res.status >= 500 ? outcome(failure) : failure, 1, { json, code: "google_ads_error" });
  }
  return parsed;
}
async function gaqlRows(ctx, query, json) {
  const out = await adsSend(ctx, "POST", `/customers/${ctx.customerId}/googleAds:searchStream`, { query }, json);
  const batches = Array.isArray(out) ? out : [out];
  return batches.flatMap((b) => b.results ?? []);
}
async function customerCurrency(ctx, json) {
  const rows = await gaqlRows(ctx, "SELECT customer.currency_code FROM customer", json);
  return rows[0]?.customer?.currencyCode ?? "";
}
function isJson(cmd) {
  return cmd.optsWithGlobals().json === true;
}
function confirm(question) {
  return new Promise((resolve2) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    rl.question(`${question} [y/N] `, (answer2) => {
      rl.close();
      const a = answer2.trim().toLowerCase();
      resolve2(a === "y" || a === "igen");
    });
  });
}
function printTable(headers, rows) {
  const widths = headers.map((h, i) => Math.max([...h].length, ...rows.map((r) => [...r[i] ?? ""].length)));
  const line = (cols) => cols.map((c, i) => c + " ".repeat(Math.max(0, (widths[i] ?? 0) - [...c].length))).join("  ");
  console.log(line(headers));
  console.log(widths.map((w) => "-".repeat(w)).join("  "));
  for (const r of rows) console.log(line(r));
}
function toMicros(raw) {
  const m = typeof raw === "string" && raw.trim().match(/^(\d*)(?:\.(\d{0,6}))?$/);
  if (!m || !/\d/.test(m[1] + (m[2] ?? ""))) return null;
  return String(BigInt(m[1] || "0") * 1000000n + BigInt((m[2] ?? "").padEnd(6, "0")));
}
var fromMicros = (v) => Number(v ?? 0) / 1e6;
var num = (v) => Number(v ?? 0);
function money(n, currency) {
  return `${n.toLocaleString("hu-HU", { maximumFractionDigits: 2 })}${currency ? " " + currency : ""}`;
}
function dateFilter(daysRaw, json) {
  const raw = daysRaw ?? "30";
  const d = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isInteger(d) || d < 1 || d > 3650) failCli("Hiba: --days 1 \xE9s 3650 k\xF6z\xF6tti eg\xE9sz sz\xE1m legyen.", 2, { json });
  if ([7, 14, 30].includes(d)) return `segments.date DURING LAST_${d}_DAYS`;
  const pad = (n) => String(n).padStart(2, "0");
  const fmt = (x) => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
  const end = /* @__PURE__ */ new Date();
  end.setDate(end.getDate() - 1);
  const start = new Date(end);
  start.setDate(start.getDate() - (d - 1));
  return `segments.date BETWEEN '${fmt(start)}' AND '${fmt(end)}'`;
}
function requireId(value, label, json) {
  if (!/^\d+$/.test(value)) failCli(`Hiba: ${label} csak sz\xE1mjegyekb\u0151l \xE1llhat.`, 2, { json });
  return value;
}
function collect(v, prev = []) {
  return [...prev, v];
}
function parseKeywordList(raw, json) {
  if (!raw) return [];
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const k of raw.split(",").map((x) => x.trim()).filter(Boolean)) {
    if ([...k].length > 80) failCli(`Hiba: a kulcssz\xF3 t\xFAl hossz\xFA (max 80 karakter): "${k}"`, 2, { json });
    if (/[!@%^()={};~`<>?\\|]/.test(k)) failCli(`Hiba: a kulcssz\xF3 tiltott karaktert tartalmaz: "${k}"`, 2, { json });
    if (!seen.has(k.toLowerCase())) {
      seen.add(k.toLowerCase());
      out.push(k);
    }
  }
  return out;
}
function parseMatch(raw, json) {
  const m = (raw ?? "phrase").toLowerCase();
  if (m !== "phrase" && m !== "exact" && m !== "broad") failCli("Hiba: --match \xE9rt\xE9ke phrase, exact vagy broad lehet.", 2, { json });
  return m.toUpperCase();
}
function addExample(cmd, example) {
  return cmd.addHelpText("after", `
P\xE9lda:
  ${example}
`);
}
async function confirmWrite(json, opts, question) {
  const interactive = !json && process.stdin.isTTY === true;
  const ok = opts.yes ? true : interactive ? await confirm(question) : false;
  if (!ok) {
    const msg = "Megszak\xEDtva: \xEDr\xE1si m\u0171velethez --yes kapcsol\xF3 (vagy interakt\xEDv igen) sz\xFCks\xE9ges.";
    if (json) writeCliError(msg, { json: true, code: "confirmation_required" });
    else if (interactive) console.log(msg);
    else writeCliError(msg, { json: false, code: "confirmation_required" });
    exitCli(interactive ? 0 : 2);
  }
}
function buildDryRunPreview(ctx, apiPath, body, guard) {
  return {
    _dry_run: true,
    method: "POST",
    url: `${ADS_API_BASE}${apiPath}`,
    headers: maskHeaders(buildHeaders(ctx, "***")),
    body,
    ...guard !== void 0 && { guard }
  };
}
async function doWrite(o) {
  if (o.opts.dryRun) {
    console.log(JSON.stringify(buildDryRunPreview(o.ctx, o.apiPath, o.body, o.guard), null, o.json ? void 0 : 2));
    return void 0;
  }
  if (!o.skipConfirm) await confirmWrite(o.json, o.opts, o.question);
  return adsSend(o.ctx, "POST", o.apiPath, o.body, o.json, o.throws === true);
}
function emit(json, data, human) {
  if (json) console.log(JSON.stringify(data));
  else human();
}
var BUDGET_MULTIPLIER_LIMIT = 3;
var DAYS_PER_MONTH = 30.4;
function monthlyBudgetFor(customerId) {
  const cfg = readConfig();
  return cfg.customerId === customerId ? cfg.monthlyBudget : void 0;
}
function resolveMaxDaily(json, cfgMonthly) {
  const env = process.env["HASZNO_ADS_MAX_DAILY_BUDGET"]?.trim();
  if (env) {
    const m = toMicros(env);
    if (m === null || BigInt(m) <= 0n) failCli("Hiba: a HASZNO_ADS_MAX_DAILY_BUDGET pozit\xEDv sz\xE1m legyen.", 2, { json });
    return { micros: BigInt(m), source: "env" };
  }
  if (typeof cfgMonthly === "number" && Number.isFinite(cfgMonthly) && cfgMonthly > 0) {
    return { micros: BigInt(Math.round(cfgMonthly / DAYS_PER_MONTH * 1e6)), source: "monthlyBudget" };
  }
  return null;
}
function evaluateBudgetGuard(i) {
  const oldMicros = i.oldMicros ?? null;
  const neu = BigInt(i.newMicros);
  const old = oldMicros === null ? null : BigInt(oldMicros);
  const multiplier = old !== null && old > 0n ? Number(neu) / Number(old) : null;
  const violations = [];
  const fmt = (m) => (Number(m) / 1e6).toLocaleString("hu-HU", { maximumFractionDigits: 2 });
  if (old !== null && old > 0n && neu > old * BigInt(BUDGET_MULTIPLIER_LIMIT)) {
    violations.push({ code: "multiplier", message: `a napi keret t\xF6bb mint ${BUDGET_MULTIPLIER_LIMIT}-szoros\xE1ra n\u0151ne (${fmt(old)} \u2192 ${fmt(neu)}, \xD7${multiplier.toFixed(2)})` });
  }
  if (i.maxDaily && neu > i.maxDaily.micros) {
    violations.push({ code: "max_daily", message: `a napi keret (${fmt(neu)}) meghaladja a napi fels\u0151 korl\xE1tot (${fmt(i.maxDaily.micros)}; forr\xE1s: ${i.maxDaily.source === "env" ? "HASZNO_ADS_MAX_DAILY_BUDGET" : "havi keret / 30,4"})` });
  }
  const sharedCampaigns = i.sharedCampaigns ?? [];
  if (i.shared) {
    violations.push({ code: "shared", message: `megosztott k\xF6lts\xE9gkeret${sharedCampaigns.length ? `, t\xF6bb kamp\xE1ny haszn\xE1lja: ${sharedCampaigns.join(", ")}` : ""}` });
  }
  return {
    oldMicros,
    newMicros: i.newMicros,
    old: old === null ? null : Number(old) / 1e6,
    new: Number(neu) / 1e6,
    multiplier,
    maxDaily: i.maxDaily ? Number(i.maxDaily.micros) / 1e6 : null,
    maxDailySource: i.maxDaily?.source ?? null,
    shared: i.shared === true,
    sharedCampaigns,
    violations,
    forced: false
  };
}
function guardLabel(g) {
  const f = (n) => n.toLocaleString("hu-HU", { maximumFractionDigits: 2 });
  if (g.old === null) return `napi keret: ${f(g.new)}`;
  const mult = g.multiplier === null ? "" : ` (\xD7${g.multiplier.toLocaleString("hu-HU", { maximumFractionDigits: 2 })})`;
  return `napi keret: ${f(g.old)} \u2192 ${f(g.new)}${mult}`;
}
function enforceBudgetGuard(json, g, force) {
  if (g.violations.length === 0) return g;
  if (!force) {
    failCli(`K\xF6lts\xE9gkeret-v\xE9delem: ${g.violations.map((v) => v.message).join("; ")}. Sz\xE1nd\xE9kos m\xF3dos\xEDt\xE1shoz add meg: --force-budget`, 2, { json, code: "budget_guard", hint: "\xDAjrafuttat\xE1s: --force-budget" });
  }
  if (!json) process.stderr.write(`Figyelem (--force-budget): ${g.violations.map((v) => v.message).join("; ")}
`);
  return { ...g, forced: true };
}
async function readBudget(ctx, budgetId, json) {
  const rows = await gaqlRows(ctx, `SELECT campaign_budget.id, campaign_budget.amount_micros, campaign_budget.explicitly_shared FROM campaign_budget WHERE campaign_budget.id = ${budgetId}`, json);
  const b = rows[0]?.campaignBudget;
  if (!b) failCli(`Hiba: a(z) ${budgetId} k\xF6lts\xE9gkeret nem tal\xE1lhat\xF3.`, 1, { json, code: "budget_not_found" });
  const shared = b.explicitlyShared === true;
  let campaigns = [];
  if (shared) {
    const cr = await gaqlRows(ctx, `SELECT campaign.id, campaign.name FROM campaign WHERE campaign_budget.id = ${budgetId} AND campaign.status != 'REMOVED'`, json);
    campaigns = cr.map((r) => `${r.campaign?.name ?? ""} (#${r.campaign?.id ?? "?"})`);
  }
  return { budgetId, amountMicros: String(b.amountMicros ?? "0"), daily: Number(b.amountMicros ?? 0) > 0, shared, campaigns };
}
function requireDailyBudget(b, json) {
  if (!b.daily) failCli(`Hiba: a(z) ${b.budgetId} nem napi, hanem teljes id\u0151szakra sz\xF3l\xF3 k\xF6lts\xE9gkeret. Ezt a Google Ads fel\xFClet\xE9n m\xF3dos\xEDtsd.`, 1, { json, code: "budget_not_daily" });
}
function buildCreateBody(customerId, p, validateOnly = false) {
  const c = `customers/${customerId}`;
  const budget = `${c}/campaignBudgets/-1`;
  const campaign = `${c}/campaigns/-2`;
  const adGroup = `${c}/adGroups/-3`;
  const ops = [
    { campaignBudgetOperation: { create: {
      resourceName: budget,
      name: `${p.name} k\xF6lts\xE9gkeret`,
      amountMicros: p.dailyBudgetMicros,
      deliveryMethod: "STANDARD",
      explicitlyShared: false
    } } },
    { campaignOperation: { create: {
      resourceName: campaign,
      name: p.name,
      advertisingChannelType: "SEARCH",
      status: p.enable ? "ENABLED" : "PAUSED",
      campaignBudget: budget,
      targetSpend: p.maxCpcMicros ? { cpcBidCeilingMicros: p.maxCpcMicros } : {},
      networkSettings: { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false, targetPartnerSearchNetwork: false },
      containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING"
    } } },
    { campaignCriterionOperation: { create: { campaign, location: { geoTargetConstant: `geoTargetConstants/${p.locationId}` } } } },
    { campaignCriterionOperation: { create: { campaign, language: { languageConstant: `languageConstants/${p.languageId}` } } } },
    { adGroupOperation: { create: {
      resourceName: adGroup,
      name: `${p.name} hirdet\xE9scsoport`,
      campaign,
      status: "ENABLED",
      type: "SEARCH_STANDARD"
    } } },
    { adGroupAdOperation: { create: {
      adGroup,
      status: "ENABLED",
      ad: { finalUrls: [p.finalUrl], responsiveSearchAd: {
        headlines: p.headlines.map((text) => ({ text })),
        descriptions: p.descriptions.map((text) => ({ text }))
      } }
    } } },
    ...p.keywords.map((text) => ({ adGroupCriterionOperation: { create: {
      adGroup,
      status: "ENABLED",
      keyword: { text, matchType: p.match }
    } } }))
  ];
  const body = { mutateOperations: ops };
  if (validateOnly) body["validateOnly"] = true;
  return body;
}
var chars = (s) => [...s].length;
function trimTo(text, max) {
  const s = text.replace(/\s+/g, " ").trim();
  if (chars(s) <= max) return s;
  let cut2 = [...s].slice(0, max).join("");
  const sp = cut2.lastIndexOf(" ");
  if (sp >= Math.floor(max / 2)) cut2 = cut2.slice(0, sp);
  return cut2.replace(/[\s,\-–—:;/(&+.]+$/u, "");
}
var FILLER_HEADLINES = ["Gyors sz\xE1ll\xEDt\xE1s", "Kedvez\u0151 \xE1rak", "Rendelj m\xE9g ma", "K\xE9szletr\u0151l azonnal", "Megb\xEDzhat\xF3 webshop"];
function deriveFromProducts(products, top, minMargin) {
  const eligible = products.filter((p) => p.listed && p.stock > 0 && (minMargin === void 0 || p.current.marginPct >= minMargin)).sort((a, b) => b.current.marginPct - a.current.marginPct).slice(0, top);
  const keywords = [];
  const headlines = [];
  const addUnique = (list, v) => {
    if (v && !list.some((x) => x.toLowerCase() === v.toLowerCase())) list.push(v);
  };
  for (const p of eligible) {
    const kw = trimTo(p.name.toLowerCase().replace(/[!@%^()={};~`<>?\\|,]/g, " "), 80);
    if (kw.split(" ").length <= 10) addUnique(keywords, kw);
    addUnique(headlines, trimTo(p.name, 30));
  }
  for (const f of FILLER_HEADLINES) addUnique(headlines, f);
  const top1 = eligible[0]?.name ?? "";
  const descriptions = [
    "Kedvez\u0151 \xE1rak, gyors sz\xE1ll\xEDt\xE1s, megb\xEDzhat\xF3 \xFCgyf\xE9lszolg\xE1lat. N\xE9zd meg k\xEDn\xE1latunkat!",
    trimTo(`${top1}${eligible.length > 1 ? ` \xE9s m\xE9g ${eligible.length - 1} term\xE9k` : ""} k\xE9szletr\u0151l \u2014 rendelj most!`, 90)
  ];
  return { products: eligible, keywords, headlines: headlines.slice(0, 15), descriptions };
}
function buildSetup() {
  return addExample(new Command("setup").description("Google Ads \xFCgyf\xE9l be\xE1ll\xEDt\xE1sa \xE9s ellen\u0151rz\xE9se (a --customer a csoport kapcsol\xF3ja)").option("--login-customer <id>", "manager (MCC) \xFCgyf\xE9lazonos\xEDt\xF3").option("--project <gcpProject>", "Google Cloud projekt (x-goog-user-project)").option("--monthly-budget <n>", "havi hirdet\xE9si keret a fi\xF3k p\xE9nznem\xE9ben (a napi keret fels\u0151 korl\xE1tja: keret/30,4)").option("--no-check", "ne h\xEDvja meg a Google Ads API-t ellen\u0151rz\xE9sre").action(async (opts, cmd) => {
    const o = cmd.optsWithGlobals();
    const json = o.json === true;
    if (!o.customer) failCli("Hiba: --customer <id> megad\xE1sa k\xF6telez\u0151 (10 sz\xE1mjegy).", 2, { json });
    const customerId = normalizeCustomerId(o.customer);
    if (!customerId) failCli("Hiba: az \xFCgyf\xE9lazonos\xEDt\xF3 10 sz\xE1mjegy legyen (k\xF6t\u0151jellel is j\xF3).", 2, { json });
    const saved = readConfig();
    const prevCfg = saved.customerId === customerId ? saved : {};
    let loginCustomerId = o.loginCustomer === void 0 ? prevCfg.loginCustomerId : void 0;
    if (o.loginCustomer) {
      loginCustomerId = normalizeCustomerId(o.loginCustomer) ?? void 0;
      if (!loginCustomerId) failCli("Hiba: a --login-customer 10 sz\xE1mjegy legyen.", 2, { json });
    }
    const projectId = o.project === void 0 ? prevCfg.projectId : o.project || void 0;
    let monthlyBudget = prevCfg.monthlyBudget;
    if (o.monthlyBudget !== void 0) {
      monthlyBudget = Number(o.monthlyBudget);
      if (o.monthlyBudget.trim() === "" || !Number.isFinite(monthlyBudget) || monthlyBudget <= 0) failCli("Hiba: --monthly-budget pozit\xEDv sz\xE1m legyen.", 2, { json });
    }
    const cfg = { customerId, ...loginCustomerId && { loginCustomerId }, ...projectId && { projectId }, ...typeof monthlyBudget === "number" && monthlyBudget > 0 && { monthlyBudget } };
    writeConfig(cfg);
    let accessible = null;
    if (o.check !== false) {
      const ctx = { customerId, loginCustomerId, projectId: process.env["GOOGLE_CLOUD_PROJECT"] || projectId };
      if (!json) console.error(`Be\xE1ll\xEDt\xE1s mentve: ${adsConfigPath()} \u2014 ellen\u0151rz\xE9s\u2026`);
      const rows = await gaqlRows(ctx, "SELECT customer.id FROM customer LIMIT 1", json);
      accessible = rows.length > 0;
    }
    emit(json, { configPath: adsConfigPath(), config: cfg, accessible }, () => {
      console.log(`Be\xE1ll\xEDt\xE1s mentve: ${adsConfigPath()}`);
      console.log(`\xDCgyf\xE9l: ${customerId}${loginCustomerId ? `  (manager: ${loginCustomerId})` : ""}${projectId ? `  projekt: ${projectId}` : ""}`);
      if (accessible === true) console.log("Ellen\u0151rz\xE9s: az \xFCgyf\xE9l el\xE9rhet\u0151 \u2713");
      else if (accessible === false) console.log("Ellen\u0151rz\xE9s: ez az \xFCgyf\xE9l NEM szerepel az el\xE9rhet\u0151 fi\xF3kok k\xF6z\xF6tt \u2014 n\xE9zd meg a --login-customer / jogosults\xE1gokat.");
      else console.log("Ellen\u0151rz\xE9s kihagyva (--no-check).");
    });
    if (accessible === false) exitCli(1);
  }), "haszno ads setup --customer 123-456-7890 --project my-gcp-project");
}
function buildStatus() {
  return addExample(new Command("status").description("Be\xE1ll\xEDt\xE1sok, token-el\xE9rhet\u0151s\xE9g \xE9s telep\xEDtett skillek").option("--dir <path>", "skill k\xF6nyvt\xE1r (alap\xE9rt.: ~/.claude/skills)").action(async (opts, cmd) => {
    const json = isJson(cmd);
    const cfg = readConfig();
    const token = await getAccessToken();
    const dir = path.resolve(opts.dir ?? defaultSkillsDir());
    const installed = ADS_SKILLS.filter((s) => fs.existsSync(path.join(dir, s.name))).map((s) => s.name);
    const data = {
      configPath: adsConfigPath(),
      customerId: process.env["GOOGLE_ADS_CUSTOMER_ID"] ?? cfg.customerId ?? null,
      loginCustomerId: process.env["GOOGLE_ADS_LOGIN_CUSTOMER_ID"] ?? cfg.loginCustomerId ?? null,
      projectId: process.env["GOOGLE_CLOUD_PROJECT"] || cfg.projectId || null,
      tokenAvailable: Boolean(token),
      skillsDir: dir,
      installedSkills: installed
    };
    emit(json, data, () => {
      console.log(`Konfig:        ${data.configPath}`);
      console.log(`\xDCgyf\xE9l:        ${data.customerId ?? "\u2014 (futtasd: haszno ads setup --customer <id>)"}`);
      console.log(`Manager:       ${data.loginCustomerId ?? "\u2014"}`);
      console.log(`GCP projekt:   ${data.projectId ?? "\u2014"}`);
      console.log(`Token:         ${data.tokenAvailable ? "el\xE9rhet\u0151" : "NEM el\xE9rhet\u0151 \u2014 " + GCLOUD_LOGIN_CMD}`);
      console.log(`Skillek (${dir}): ${installed.length ? installed.join(", ") : "nincs telep\xEDtve (haszno ads skills install)"}`);
    });
  }), "haszno ads status --json");
}
function buildSkills() {
  const skills = new Command("skills").description("Google Ads / marketing Claude skillek list\xE1z\xE1sa \xE9s telep\xEDt\xE9se");
  skills.addCommand(addExample(new Command("list").description("El\xE9rhet\u0151 skillek \xE9s telep\xEDt\xE9si \xE1llapotuk").option("--dir <path>", "skill k\xF6nyvt\xE1r (alap\xE9rt.: ~/.claude/skills)").action((opts, cmd) => {
    const json = isJson(cmd);
    const dir = path.resolve(opts.dir ?? defaultSkillsDir());
    const rows = ADS_SKILLS.map((s) => ({ ...s, installed: fs.existsSync(path.join(dir, s.name)) }));
    emit(json, { dir, skills: rows }, () => {
      printTable(["Skill", "Forr\xE1s", "Telep\xEDtve"], rows.map((r) => [r.name, `${r.repo}/${r.path}`, r.installed ? "igen" : "nem"]));
    });
  }), "haszno ads skills list"));
  skills.addCommand(addExample(new Command("install").description("Skillek let\xF6lt\xE9se GitHubr\xF3l a skill k\xF6nyvt\xE1rba").option("--dir <path>", "c\xE9l k\xF6nyvt\xE1r (alap\xE9rt.: ~/.claude/skills)").option("--only <a,b>", "csak a felsorolt skillek").option("--force", "megl\xE9v\u0151 skill fel\xFCl\xEDr\xE1sa").option("--latest", "a r\xF6gz\xEDtett, \xE1tn\xE9zett commit helyett a forr\xE1s aktu\xE1lis HEAD-je (nem \xE1tn\xE9zett tartalom!)").action(async (opts, cmd) => {
    const json = isJson(cmd);
    let only;
    if (opts.only) {
      only = opts.only.split(",").map((s) => s.trim()).filter(Boolean);
      const unknown = only.filter((n) => !ADS_SKILLS.some((s) => s.name === n));
      if (unknown.length || only.length === 0) failCli(`Hiba: ismeretlen skill: ${unknown.join(", ") || "(\xFCres)"}. Lista: haszno ads skills list`, 2, { json });
    }
    const dir = path.resolve(opts.dir ?? defaultSkillsDir());
    if (opts.latest && !json) console.error("Figyelem: --latest \u2014 nem \xE1tn\xE9zett, aktu\xE1lis HEAD tartalom ker\xFCl a Claude skillek k\xF6z\xE9.");
    const results = await installSkills({ dir, only, force: opts.force, latest: opts.latest === true });
    emit(json, { dir, results }, () => {
      for (const r of results) {
        const label = r.status === "installed" ? `telep\xEDtve (${r.files} f\xE1jl)` : r.status === "skipped" ? `kihagyva \u2014 ${r.error}` : `HIBA \u2014 ${r.error}`;
        console.log(`${r.name}: ${label}`);
      }
    });
    if (results.some((r) => r.status === "failed")) exitCli(1);
  }), "haszno ads skills install --only ads,ad-creative --force"));
  return skills;
}
function buildAccount() {
  return addExample(new Command("account").description("Google Ads fi\xF3k adatai").action(async (_o, cmd) => {
    const json = isJson(cmd);
    const ctx = resolveCtx(cmd.optsWithGlobals(), json);
    const rows = await gaqlRows(ctx, "SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.manager, customer.test_account FROM customer", json);
    const c = rows[0]?.customer ?? {};
    emit(json, c, () => {
      console.log(`Azonos\xEDt\xF3:  ${c.id}`);
      console.log(`N\xE9v:        ${c.descriptiveName ?? "\u2014"}`);
      console.log(`P\xE9nznem:    ${c.currencyCode ?? "\u2014"}`);
      console.log(`Id\u0151z\xF3na:    ${c.timeZone ?? "\u2014"}`);
      console.log(`Manager:    ${c.manager ? "igen" : "nem"}   Teszt: ${c.testAccount ? "igen" : "nem"}`);
    });
  }), "haszno ads account");
}
function buildQuery() {
  return addExample(new Command("query").description("Tetsz\u0151leges GAQL lek\xE9rdez\xE9s futtat\xE1sa").argument("<gaql>", "GAQL lek\xE9rdez\xE9s").action(async (gaql, _o, cmd) => {
    const json = isJson(cmd);
    if (!gaql.trim()) failCli("Hiba: a GAQL lek\xE9rdez\xE9s nem lehet \xFCres.", 2, { json });
    const ctx = resolveCtx(cmd.optsWithGlobals(), json);
    const rows = await gaqlRows(ctx, gaql, json);
    console.log(JSON.stringify(rows, null, json ? void 0 : 2));
  }), `haszno ads query "SELECT campaign.id, campaign.name FROM campaign LIMIT 10"`);
}
async function fetchPerf(ctx, days, json) {
  const where = dateFilter(days, json);
  const rows = await gaqlRows(
    ctx,
    `SELECT campaign.id, campaign.name, campaign.status, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value FROM campaign WHERE ${where} AND campaign.status != 'REMOVED' ORDER BY metrics.cost_micros DESC`,
    json
  );
  return rows.map((r) => {
    const m = r.metrics ?? {};
    const cost = fromMicros(m.costMicros);
    const conversions = num(m.conversions);
    const conversionValue = num(m.conversionsValue);
    return {
      id: String(r.campaign?.id ?? ""),
      name: String(r.campaign?.name ?? ""),
      status: String(r.campaign?.status ?? ""),
      impressions: num(m.impressions),
      clicks: num(m.clicks),
      cost,
      conversions,
      conversionValue,
      roas: cost > 0 ? conversionValue / cost : null,
      cpa: conversions > 0 ? cost / conversions : null,
      wasteful: cost > 0 && conversions === 0
    };
  });
}
async function campaignEnableGuard(ctx, id, json) {
  const rows = await gaqlRows(ctx, `SELECT campaign.id, campaign.name, campaign_budget.id FROM campaign WHERE campaign.id = ${id}`, json);
  const budgetId = rows[0]?.campaignBudget?.id;
  if (!rows[0]) failCli(`Hiba: a(z) #${id} kamp\xE1ny nem tal\xE1lhat\xF3.`, 1, { json, code: "campaign_not_found" });
  if (budgetId === void 0) failCli(`Hiba: a(z) #${id} kamp\xE1ny k\xF6lts\xE9gkerete nem olvashat\xF3.`, 1, { json, code: "budget_not_found" });
  const b = await readBudget(ctx, String(budgetId), json);
  const guard = evaluateBudgetGuard({
    oldMicros: b.amountMicros,
    newMicros: b.amountMicros,
    shared: b.shared,
    sharedCampaigns: b.campaigns,
    maxDaily: resolveMaxDaily(json, monthlyBudgetFor(ctx.customerId))
  });
  if (!b.daily) guard.violations.push({ code: "not_daily", message: "teljes id\u0151szakra sz\xF3l\xF3 k\xF6lts\xE9gkeret, ez\xE9rt a napi fels\u0151 korl\xE1t nem ellen\u0151rizhet\u0151" });
  return guard;
}
function shapeCampaignList(rows) {
  return rows.map((r) => ({
    id: String(r.campaign?.id),
    name: r.campaign?.name,
    status: r.campaign?.status,
    type: r.campaign?.advertisingChannelType,
    budgetId: String(r.campaignBudget?.id ?? ""),
    dailyBudget: fromMicros(r.campaignBudget?.amountMicros)
  }));
}
var CAMPAIGN_LIST_GAQL = "SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign_budget.id, campaign_budget.amount_micros FROM campaign WHERE campaign.status != 'REMOVED' ORDER BY campaign.id";
function keywordPerformanceGaql(where, limit) {
  return `SELECT campaign.name, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.average_cpc FROM keyword_view WHERE ${where} ORDER BY metrics.clicks DESC LIMIT ${limit}`;
}
function shapeKeywords(rows) {
  return rows.map((r) => ({
    campaign: r.campaign?.name,
    keyword: r.adGroupCriterion?.keyword?.text,
    match: r.adGroupCriterion?.keyword?.matchType,
    impressions: num(r.metrics?.impressions),
    clicks: num(r.metrics?.clicks),
    cost: fromMicros(r.metrics?.costMicros),
    conversions: num(r.metrics?.conversions),
    avgCpc: fromMicros(r.metrics?.averageCpc)
  }));
}
function reportTotals(rows) {
  return rows.reduce((t, r) => ({ cost: t.cost + r.cost, clicks: t.clicks + r.clicks, conversions: t.conversions + r.conversions, conversionValue: t.conversionValue + r.conversionValue }), { cost: 0, clicks: 0, conversions: 0, conversionValue: 0 });
}
function buildCampaigns(client) {
  const campaigns = new Command("campaigns").description("Kamp\xE1nyok list\xE1z\xE1sa, teljes\xEDtm\xE9nye, ind\xEDt\xE1sa/le\xE1ll\xEDt\xE1sa \xE9s l\xE9trehoz\xE1sa");
  campaigns.addCommand(addExample(new Command("list").description("Kamp\xE1nyok list\xE1ja (k\xF6lts\xE9gkeret-azonos\xEDt\xF3val)").action(async (_o, cmd) => {
    const json = isJson(cmd);
    const ctx = resolveCtx(cmd.optsWithGlobals(), json);
    const rows = await gaqlRows(ctx, CAMPAIGN_LIST_GAQL, json);
    const cur = await customerCurrency(ctx, json);
    const data = shapeCampaignList(rows);
    emit(json, data, () => {
      if (!data.length) {
        console.log("Nincs kamp\xE1ny.");
        return;
      }
      printTable(["ID", "N\xE9v", "St\xE1tusz", "T\xEDpus", "Keret-ID", "Napi keret"], data.map((d) => [d.id, d.name, d.status, d.type ?? "", d.budgetId, money(d.dailyBudget, cur)]));
    });
  }), "haszno ads campaigns list"));
  campaigns.addCommand(addExample(new Command("performance").description("Kamp\xE1nyok teljes\xEDtm\xE9nye az utols\xF3 N napban").option("--days <n>", "napok sz\xE1ma (1\u20133650)", "30").action(async (opts, cmd) => {
    const json = isJson(cmd);
    const ctx = resolveCtx(cmd.optsWithGlobals(), json);
    const rows = await fetchPerf(ctx, opts.days, json);
    const cur = await customerCurrency(ctx, json);
    emit(json, { currency: cur, campaigns: rows }, () => {
      if (!rows.length) {
        console.log("Nincs adat.");
        return;
      }
      printTable(
        ["ID", "N\xE9v", "Megjelen\xE9s", "Kattint\xE1s", "K\xF6lts\xE9g", "Konverzi\xF3"],
        rows.map((r) => [r.id, r.name, String(r.impressions), String(r.clicks), money(r.cost, cur), String(r.conversions)])
      );
    });
  }), "haszno ads campaigns performance --days 14"));
  for (const [name, status, verb] of [["pause", "PAUSED", "le\xE1ll\xEDt\xE1sa"], ["enable", "ENABLED", "elind\xEDt\xE1sa"]]) {
    const sub = new Command(name).description(`Kamp\xE1ny ${verb} (\xEDr\xE1s \u2014 sz\xFCks\xE9ges --yes)`).argument("<id>", "kamp\xE1nyazonos\xEDt\xF3").option("--yes", "meger\u0151s\xEDt\xE9s n\xE9lk\xFCl fut le").option("--dry-run", "csak ki\xEDrja a k\xE9r\xE9st, nem k\xFCld semmit").action(async (id, opts, cmd) => {
      const json = isJson(cmd);
      requireId(id, "a kamp\xE1nyazonos\xEDt\xF3", json);
      const ctx = resolveCtx(cmd.optsWithGlobals(), json);
      let guard;
      if (status === "ENABLED") {
        guard = enforceBudgetGuard(json, await campaignEnableGuard(ctx, id, json), opts.forceBudget);
      }
      const body = { operations: [{ update: { resourceName: `customers/${ctx.customerId}/campaigns/${id}`, status }, updateMask: "status" }] };
      const out = await doWrite({
        ctx,
        json,
        opts,
        guard,
        question: `Kamp\xE1ny #${id} ${verb}?${guard ? ` (${guardLabel(guard)})` : ""}`,
        apiPath: `/customers/${ctx.customerId}/campaigns:mutate`,
        body
      });
      if (out === void 0) return;
      emit(json, guard ? { ...out, guard } : out, () => console.log(`Kamp\xE1ny #${id}: ${status === "PAUSED" ? "le\xE1ll\xEDtva" : "elind\xEDtva"}.${guard ? ` (${guardLabel(guard)})` : ""}`));
    });
    if (status === "ENABLED") sub.option("--force-budget", "k\xF6lts\xE9gkeret-v\xE9delem fel\xFCl\xEDr\xE1sa (napi fels\u0151 korl\xE1t, megosztott keret)");
    campaigns.addCommand(addExample(sub, `haszno ads campaigns ${name} 123456789 --yes`));
  }
  campaigns.addCommand(buildCreate(client));
  return campaigns;
}
function buildCreate(client) {
  return addExample(new Command("create").description("Keres\u0151h\xE1l\xF3zati kamp\xE1ny l\xE9trehoz\xE1sa egyetlen atomi k\xE9r\xE9ssel (alapb\xF3l SZ\xDCNETELVE)").option("--name <name>", "kamp\xE1ny neve").option("--daily-budget <n>", "napi keret a fi\xF3k p\xE9nznem\xE9ben (pl. 5000 vagy 12.5)").option("--final-url <url>", "c\xE9l-URL (https)").option("--headline <text>", "c\xEDmsor (ism\xE9telhet\u0151, 3\u201315, max 30 karakter)", collect).option("--description <text>", "le\xEDr\xE1s (ism\xE9telhet\u0151, 2\u20134, max 90 karakter)", collect).option("--keywords <a,b,c>", "kulcsszavak vessz\u0151vel elv\xE1lasztva").option("--match <type>", "phrase | exact | broad", "phrase").option("--location <geoTargetId>", "f\xF6ldrajzi c\xE9l azonos\xEDt\xF3 (alap\xE9rt.: 2348 = Magyarorsz\xE1g)", "2348").option("--language <id>", "nyelv azonos\xEDt\xF3 (alap\xE9rt.: 1024 = magyar)", "1024").option("--max-cpc <n>", "maxim\xE1lis CPC a fi\xF3k p\xE9nznem\xE9ben").option("--enable", "azonnal ENABLED st\xE1tusszal indul (alapb\xF3l PAUSED)").option("--from-products", "kulcsszavak/c\xEDmsorok/le\xEDr\xE1sok sz\xE1rmaztat\xE1sa a bolt legjobb fedezet\u0171 k\xE9szleten l\xE9v\u0151 term\xE9keib\u0151l").option("--top <n>", "--from-products: ennyi term\xE9kb\u0151l (alap\xE9rt.: 10)", "10").option("--min-margin <pct>", "--from-products: minim\xE1lis fedezet % ").option("--validate-only", "Google validateOnly: csak ellen\u0151riztet, nem hoz l\xE9tre").option("--force-budget", "k\xF6lts\xE9gkeret-v\xE9delem fel\xFCl\xEDr\xE1sa (napi fels\u0151 korl\xE1t)").option("--yes", "meger\u0151s\xEDt\xE9s n\xE9lk\xFCl fut le").option("--dry-run", "csak ki\xEDrja a k\xE9r\xE9st, nem k\xFCld semmit").action(async (opts, cmd) => {
    const json = isJson(cmd);
    const fail = (m) => failCli(`Hiba: ${m}`, 2, { json });
    const budgetMicros = opts.dailyBudget === void 0 ? null : toMicros(opts.dailyBudget);
    if (opts.dailyBudget === void 0) fail("--daily-budget k\xF6telez\u0151.");
    if (budgetMicros === null || BigInt(budgetMicros) <= 0n) fail("--daily-budget pozit\xEDv, tizedesponttal \xEDrt sz\xE1m legyen (max 6 tizedes), pl. 5000 vagy 12.5.");
    let maxCpcMicros;
    if (opts.maxCpc !== void 0) {
      const m = toMicros(opts.maxCpc);
      if (m === null || BigInt(m) <= 0n) fail("--max-cpc pozit\xEDv sz\xE1m legyen.");
      maxCpcMicros = m;
    }
    if (!opts.finalUrl) fail("--final-url k\xF6telez\u0151 (https c\xEDm).");
    let url;
    try {
      url = new URL(opts.finalUrl);
    } catch {
      fail("--final-url \xE9rv\xE9nytelen URL.");
    }
    if (url.protocol !== "https:") fail("--final-url csak https lehet.");
    if (!/^\d+$/.test(opts.location ?? "")) fail("--location sz\xE1mjegyekb\u0151l \xE1ll\xF3 geo-c\xE9l azonos\xEDt\xF3 legyen.");
    if (!/^\d+$/.test(opts.language ?? "")) fail("--language sz\xE1mjegyekb\u0151l \xE1ll\xF3 nyelvazonos\xEDt\xF3 legyen.");
    const match = parseMatch(opts.match, json);
    let keywords = parseKeywordList(opts.keywords, json);
    let headlines = opts.headline ?? [];
    let descriptions = opts.description ?? [];
    let derivedPlan;
    if (opts.fromProducts) {
      const top = Number(opts.top ?? "10");
      if (!/^\d+$/.test(opts.top ?? "10") || top < 1 || top > 50) fail("--top 1 \xE9s 50 k\xF6z\xF6tti eg\xE9sz sz\xE1m legyen.");
      let minMargin;
      if (opts.minMargin !== void 0) {
        minMargin = Number(opts.minMargin);
        if (opts.minMargin.trim() === "" || !Number.isFinite(minMargin)) fail("--min-margin sz\xE1m legyen (sz\xE1zal\xE9k).");
      }
      let products;
      try {
        products = await client.products.list();
      } catch (err) {
        failCli(err, 1, { json });
      }
      derivedPlan = deriveFromProducts(products, top, minMargin);
      if (derivedPlan.products.length === 0) failCli("Hiba: nincs a felt\xE9teleknek megfelel\u0151, k\xE9szleten l\xE9v\u0151 list\xE1zott term\xE9k.", 1, { json });
      if (keywords.length === 0) keywords = derivedPlan.keywords;
      if (headlines.length === 0) headlines = derivedPlan.headlines;
      if (descriptions.length === 0) descriptions = derivedPlan.descriptions;
    }
    if (headlines.length < 3 || headlines.length > 15) fail("3\u201315 darab --headline sz\xFCks\xE9ges.");
    for (const h of headlines) if (chars(h) === 0 || chars(h) > 30) fail(`a c\xEDmsor max 30 karakter lehet: "${h}" (${chars(h)})`);
    if (descriptions.length < 2 || descriptions.length > 4) fail("2\u20134 darab --description sz\xFCks\xE9ges.");
    for (const d of descriptions) if (chars(d) === 0 || chars(d) > 90) fail(`a le\xEDr\xE1s max 90 karakter lehet: "${d}" (${chars(d)})`);
    if (keywords.length === 0) fail("--keywords k\xF6telez\u0151 (vessz\u0151vel elv\xE1lasztva).");
    const plan = {
      name: opts.name?.trim() || `Haszno keres\u0151 ${(/* @__PURE__ */ new Date()).toISOString().slice(0, 19).replace("T", " ")}`,
      dailyBudgetMicros: budgetMicros,
      enable: opts.enable === true,
      locationId: opts.location,
      languageId: opts.language,
      finalUrl: opts.finalUrl,
      headlines,
      descriptions,
      keywords,
      match,
      maxCpcMicros
    };
    const ctx = resolveCtx(cmd.optsWithGlobals(), json);
    const body = buildCreateBody(ctx.customerId, plan, opts.validateOnly === true);
    const guard = enforceBudgetGuard(json, evaluateBudgetGuard({
      newMicros: plan.dailyBudgetMicros,
      maxDaily: resolveMaxDaily(json, monthlyBudgetFor(ctx.customerId))
    }), opts.forceBudget);
    if (derivedPlan && !json) {
      console.log(`Term\xE9kekb\u0151l sz\xE1rmaztatott terv (${derivedPlan.products.length} term\xE9k):`);
      for (const p of derivedPlan.products) console.log(`  - ${p.name}  (fedezet ${p.current.marginPct.toFixed(1)}%, k\xE9szlet ${p.stock})`);
      console.log(`Kulcsszavak (${keywords.length}): ${keywords.join(", ")}`);
      console.log(`C\xEDmsorok (${headlines.length}): ${headlines.join(" | ")}`);
      console.log(`Le\xEDr\xE1sok: ${descriptions.join(" | ")}`);
      console.log(`C\xE9l-URL: ${plan.finalUrl}  \xB7  napi keret: ${opts.dailyBudget}  \xB7  st\xE1tusz: ${plan.enable ? "ENABLED" : "PAUSED"}
`);
    }
    const out = await doWrite({
      ctx,
      json,
      opts,
      guard,
      question: `L\xE9trehozzam a "${plan.name}" kamp\xE1nyt (${plan.enable ? "ENABLED" : "PAUSED"}, ${guardLabel(guard)})?`,
      apiPath: `/customers/${ctx.customerId}/googleAds:mutate`,
      body,
      skipConfirm: opts.validateOnly === true
    });
    if (out === void 0) return;
    const responses = out.mutateOperationResponses ?? [];
    const campaignRn = responses.map((r) => r.campaignResult?.resourceName).find(Boolean);
    const campaignId = campaignRn?.split("/").pop();
    emit(json, { validateOnly: opts.validateOnly === true, guard, campaign: campaignRn ?? null, campaignId: campaignId ?? null, status: plan.enable ? "ENABLED" : "PAUSED", response: out }, () => {
      if (opts.validateOnly) {
        console.log("Valid\xE1l\xE1s sikeres \u2014 a kamp\xE1ny nem j\xF6tt l\xE9tre (--validate-only).");
        return;
      }
      console.log(`Kamp\xE1ny l\xE9trehozva: ${campaignRn ?? "(ismeretlen er\u0151forr\xE1sn\xE9v)"}`);
      if (!plan.enable) console.log(`A kamp\xE1ny SZ\xDCNETELVE van, am\xEDg el nem ind\xEDtod: haszno ads campaigns enable ${campaignId ?? "<id>"} --yes`);
    });
  }), 'haszno ads campaigns create --daily-budget 5000 --final-url https://shop.hu --headline "Gyors sz\xE1ll\xEDt\xE1s" --headline "Kedvez\u0151 \xE1rak" --headline "Rendelj m\xE9g ma" --description "Kedvez\u0151 \xE1rak, gyors sz\xE1ll\xEDt\xE1s." --description "N\xE9zd meg k\xEDn\xE1latunkat!" --keywords "ker\xE9kp\xE1r sisak,mtb sisak" --dry-run');
}
function buildBudgets() {
  const budgets = new Command("budgets").description("K\xF6lts\xE9gkeretek kezel\xE9se");
  budgets.addCommand(addExample(new Command("update").description("Napi k\xF6lts\xE9gkeret m\xF3dos\xEDt\xE1sa (\xEDr\xE1s \u2014 sz\xFCks\xE9ges --yes)").argument("<budgetId>", "k\xF6lts\xE9gkeret-azonos\xEDt\xF3 (l\xE1sd: campaigns list)").requiredOption("--amount <n>", "\xFAj napi keret a fi\xF3k p\xE9nznem\xE9ben, pl. 5000 vagy 12.5").option("--force-budget", "k\xF6lts\xE9gkeret-v\xE9delem fel\xFCl\xEDr\xE1sa (3\xD7 szab\xE1ly, napi fels\u0151 korl\xE1t, megosztott keret)").option("--yes", "meger\u0151s\xEDt\xE9s n\xE9lk\xFCl fut le").option("--dry-run", "csak ki\xEDrja a k\xE9r\xE9st, nem k\xFCld semmit").action(async (budgetId, opts, cmd) => {
    const json = isJson(cmd);
    requireId(budgetId, "a k\xF6lts\xE9gkeret-azonos\xEDt\xF3", json);
    const micros = toMicros(opts.amount);
    if (micros === null || BigInt(micros) <= 0n) failCli("Hiba: --amount pozit\xEDv, tizedesponttal \xEDrt sz\xE1m legyen (max 6 tizedes).", 2, { json });
    const ctx = resolveCtx(cmd.optsWithGlobals(), json);
    const current = await readBudget(ctx, budgetId, json);
    requireDailyBudget(current, json);
    const guard = enforceBudgetGuard(json, evaluateBudgetGuard({
      oldMicros: current.amountMicros,
      newMicros: micros,
      shared: current.shared,
      sharedCampaigns: current.campaigns,
      maxDaily: resolveMaxDaily(json, monthlyBudgetFor(ctx.customerId))
    }), opts.forceBudget);
    const body = { operations: [{ update: { resourceName: `customers/${ctx.customerId}/campaignBudgets/${budgetId}`, amountMicros: micros }, updateMask: "amount_micros" }] };
    const out = await doWrite({ ctx, json, opts, guard, question: `A(z) ${budgetId} k\xF6lts\xE9gkeret: ${guardLabel(guard)}?`, apiPath: `/customers/${ctx.customerId}/campaignBudgets:mutate`, body });
    if (out === void 0) return;
    emit(json, { ...out, guard }, () => console.log(`K\xF6lts\xE9gkeret ${budgetId}: ${guardLabel(guard)} be\xE1ll\xEDtva.`));
  }), "haszno ads budgets update 987654321 --amount 7500 --yes"));
  return budgets;
}
function buildKeywords() {
  const kw = new Command("keywords").description("Kulcssz\xF3-teljes\xEDtm\xE9ny \xE9s kiz\xE1r\xF3 kulcsszavak");
  kw.addCommand(addExample(new Command("performance").description("Kulcsszavak teljes\xEDtm\xE9nye az utols\xF3 N napban").option("--days <n>", "napok sz\xE1ma (1\u20133650)", "30").option("--limit <n>", "legfeljebb ennyi sor", "50").action(async (opts, cmd) => {
    const json = isJson(cmd);
    const limit = Number(opts.limit ?? "50");
    if (!/^\d+$/.test(opts.limit ?? "50") || limit < 1 || limit > 1e4) failCli("Hiba: --limit 1 \xE9s 10000 k\xF6z\xF6tti eg\xE9sz sz\xE1m legyen.", 2, { json });
    const where = dateFilter(opts.days, json);
    const ctx = resolveCtx(cmd.optsWithGlobals(), json);
    const rows = await gaqlRows(ctx, keywordPerformanceGaql(where, limit), json);
    const cur = await customerCurrency(ctx, json);
    const data = shapeKeywords(rows);
    emit(json, { currency: cur, keywords: data }, () => {
      if (!data.length) {
        console.log("Nincs adat.");
        return;
      }
      printTable(
        ["Kulcssz\xF3", "Egyez\xE9s", "Kamp\xE1ny", "Kattint\xE1s", "K\xF6lts\xE9g", "Konv.", "\xC1tl. CPC"],
        data.map((d) => [String(d.keyword ?? ""), String(d.match ?? ""), String(d.campaign ?? ""), String(d.clicks), money(d.cost, cur), String(d.conversions), money(d.avgCpc, cur)])
      );
    });
  }), "haszno ads keywords performance --days 30"));
  const negative = new Command("negative").description("Kiz\xE1r\xF3 kulcsszavak");
  negative.addCommand(addExample(new Command("add").description("Kiz\xE1r\xF3 kulcsszavak hozz\xE1ad\xE1sa egy kamp\xE1nyhoz (\xEDr\xE1s \u2014 sz\xFCks\xE9ges --yes)").argument("<campaignId>", "kamp\xE1nyazonos\xEDt\xF3").requiredOption("--keywords <a,b,c>", "kiz\xE1r\xF3 kulcsszavak vessz\u0151vel elv\xE1lasztva").option("--match <type>", "phrase | exact | broad", "phrase").option("--yes", "meger\u0151s\xEDt\xE9s n\xE9lk\xFCl fut le").option("--dry-run", "csak ki\xEDrja a k\xE9r\xE9st, nem k\xFCld semmit").action(async (campaignId, opts, cmd) => {
    const json = isJson(cmd);
    requireId(campaignId, "a kamp\xE1nyazonos\xEDt\xF3", json);
    const keywords = parseKeywordList(opts.keywords, json);
    if (keywords.length === 0) failCli("Hiba: legal\xE1bb egy kiz\xE1r\xF3 kulcssz\xF3 sz\xFCks\xE9ges.", 2, { json });
    const match = parseMatch(opts.match, json);
    const ctx = resolveCtx(cmd.optsWithGlobals(), json);
    const campaign = `customers/${ctx.customerId}/campaigns/${campaignId}`;
    const present = await gaqlRows(ctx, `SELECT campaign_criterion.keyword.text, campaign_criterion.keyword.match_type FROM campaign_criterion WHERE campaign.id = ${campaignId} AND campaign_criterion.negative = TRUE AND campaign_criterion.type = KEYWORD`, json);
    const have = new Set(present.map((r) => `${String(r.campaignCriterion?.keyword?.text ?? "").toLowerCase()}|${String(r.campaignCriterion?.keyword?.matchType ?? "")}`));
    const toAdd = keywords.filter((k) => !have.has(`${k.toLowerCase()}|${match}`));
    const preExisting = keywords.length - toAdd.length;
    if (toAdd.length === 0) {
      emit(json, { added: 0, existing: preExisting, failed: 0, errors: [] }, () => console.log(`Mind a ${preExisting} kiz\xE1r\xF3 kulcssz\xF3 m\xE1r szerepel a(z) #${campaignId} kamp\xE1nyban \u2014 nincs teend\u0151.`));
      return;
    }
    const body = { operations: toAdd.map((text) => ({ create: { campaign, negative: true, keyword: { text, matchType: match } } })), partialFailure: true };
    const out = await doWrite({ ctx, json, opts, question: `${toAdd.length} kiz\xE1r\xF3 kulcssz\xF3 hozz\xE1ad\xE1sa a(z) #${campaignId} kamp\xE1nyhoz?`, apiPath: `/customers/${ctx.customerId}/campaignCriteria:mutate`, body });
    if (out === void 0) return;
    const p = classifyPartialFailure(out, "operations", toAdd.length);
    const existing = preExisting + p.existing;
    emit(json, { added: p.added, existing, failed: p.failed, errors: p.messages, response: out }, () => {
      console.log(`Kiz\xE1r\xF3 kulcsszavak a(z) #${campaignId} kamp\xE1nyhoz: hozz\xE1adva ${p.added} \xB7 m\xE1r szerepelt ${existing} \xB7 hiba ${p.failed}`);
      for (const m of p.messages) console.log(`  hiba: ${m}`);
    });
    if (p.failed > 0) exitCli(1);
  }), 'haszno ads keywords negative add 123456789 --keywords "ingyen,haszn\xE1lt" --yes'));
  kw.addCommand(negative);
  return kw;
}
function buildReport() {
  return addExample(new Command("report").description("Kamp\xE1nyonk\xE9nti k\xF6lts\xE9g, kattint\xE1s, konverzi\xF3, ROAS, CPA \u2014 a pazarl\xF3 kamp\xE1nyok jel\xF6l\xE9s\xE9vel").option("--days <n>", "napok sz\xE1ma (1\u20133650)", "30").action(async (opts, cmd) => {
    const json = isJson(cmd);
    const ctx = resolveCtx(cmd.optsWithGlobals(), json);
    const rows = await fetchPerf(ctx, opts.days, json);
    const cur = await customerCurrency(ctx, json);
    const totals = reportTotals(rows);
    emit(json, { currency: cur, days: Number(opts.days ?? 30), totals, campaigns: rows }, () => {
      if (!rows.length) {
        console.log("Nincs adat.");
        return;
      }
      printTable(
        ["Kamp\xE1ny", "K\xF6lts\xE9g", "Kattint\xE1s", "Konv.", "Konv. \xE9rt\xE9k", "ROAS", "CPA", ""],
        rows.map((r) => [
          r.name,
          money(r.cost, cur),
          String(r.clicks),
          String(r.conversions),
          money(r.conversionValue, cur),
          r.roas === null ? "\u2014" : r.roas.toFixed(2),
          r.cpa === null ? "\u2014" : money(r.cpa, cur),
          r.wasteful ? "pazarl\xF3" : ""
        ])
      );
      const waste = rows.filter((r) => r.wasteful);
      console.log(`
\xD6sszesen: ${money(totals.cost, cur)} k\xF6lts\xE9g, ${totals.clicks} kattint\xE1s, ${totals.conversions} konverzi\xF3.`);
      if (waste.length) console.log(`Pazarl\xF3 kamp\xE1nyok (k\xF6lts\xE9g > 0, konverzi\xF3 0): ${waste.map((w) => w.name).join(", ")}`);
    });
  }), "haszno ads report --days 30");
}
var DEFAULT_CONTEXT_PATH = ".agents/product-marketing.md";
var VAT_FACTOR = 1.27;
var TARGET_ROAS_FACTOR = 1.3;
var MISSING = "HI\xC1NYZIK \u2013 k\xE9rdezd meg";
function computeContextStats(products, vatBasis) {
  const listed = products.filter((p) => p.listed);
  const margins = listed.map((p) => p.current?.marginPct).filter((m) => typeof m === "number" && Number.isFinite(m));
  const avg = margins.length ? margins.reduce((a, b) => a + b, 0) / margins.length : null;
  const sorted = [...margins].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length ? sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2 : null;
  const breakeven = avg !== null && avg > 0 ? 1 / (avg / 100) * (vatBasis === "gross" ? VAT_FACTOR : 1) : null;
  const counts = /* @__PURE__ */ new Map();
  for (const p of listed) if (p.supplierName) counts.set(p.supplierName, (counts.get(p.supplierName) ?? 0) + 1);
  const inStock = listed.filter((p) => p.stock > 0);
  return {
    productCount: listed.length,
    inStockCount: inStock.length,
    avgMarginPct: avg,
    medianMarginPct: median,
    breakevenRoas: breakeven,
    targetRoas: breakeven === null ? null : breakeven * TARGET_ROAS_FACTOR,
    hardFloorRoas: breakeven,
    topSuppliers: [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([name, count]) => ({ name, count })),
    topProducts: inStock.filter((p) => typeof p.current?.marginPct === "number").sort((a, b) => b.current.marginPct - a.current.marginPct).slice(0, 10).map((p) => ({ name: p.name, marginPct: p.current.marginPct, priceGross: p.priceGross, stock: p.stock }))
  };
}
var cell = (v) => v.replace(/\|/g, "/").replace(/\s+/g, " ").trim();
function renderProductMarketing(stats, o) {
  const unprofitable = stats.avgMarginPct !== null && stats.avgMarginPct <= 0;
  const x = (n) => n === null ? unprofitable ? "NEM \xC9RTELMEZHET\u0150 \u2013 az \xE1tlagos fedezet \u2264 0%, hirdet\xE9s el\u0151tt \xE1raz \xFAjra" : "HI\xC1NYZIK" : `${n.toFixed(2)}\xD7`;
  const pct = (n) => n === null ? "HI\xC1NYZIK" : `${n.toFixed(1)}%`;
  const basisText = o.vatBasis === "gross" ? `brutt\xF3 (\xC1FA-s) alapon: a Google Ads konverzi\xF3s \xE9rt\xE9k \xC1FA-val egy\xFCtt \xE9rtend\u0151, ez\xE9rt a 1 / fedezet \xE9rt\xE9k ${VAT_FACTOR}-szeres\xE9vel sz\xE1molunk` : "nett\xF3 alapon: 1 / fedezet (\xC1FA n\xE9lk\xFCli konverzi\xF3s \xE9rt\xE9k eset\xE9n)";
  const L = [];
  L.push("# Product Marketing Context", "");
  L.push("## Product Overview", "");
  L.push("- Bolt: HI\xC1NYZIK \u2013 k\xE9rdezd meg");
  L.push(`- List\xE1zott term\xE9kek: ${stats.productCount > 0 ? `${stats.productCount} (ebb\u0151l k\xE9szleten: ${stats.inStockCount})` : "HI\xC1NYZIK \u2013 nincs list\xE1zott term\xE9k"}`);
  L.push(`- F\u0151 besz\xE1ll\xEDt\xF3k (kateg\xF3riaadat nincs, a besz\xE1ll\xEDt\xF3 szerint): ${stats.topSuppliers.length ? stats.topSuppliers.map((t) => `${t.name} (${t.count})`).join(", ") : "HI\xC1NYZIK"}`, "");
  L.push("## Target Audience", "", "- TODO \u2013 tulajdonos t\xF6lti ki", "");
  L.push("## Differentiation", "", "- TODO \u2013 tulajdonos t\xF6lti ki (mi tesz minket m\xE1ss\xE1, mint a versenyt\xE1rsak?)", "");
  L.push("## Goals", "", "- TODO \u2013 tulajdonos t\xF6lti ki (pl. havi profit, \xFAj v\xE1s\xE1rl\xF3k sz\xE1ma)", "");
  L.push("## Paid Ads (optional)", "");
  L.push(`- \xC1tlagos brutt\xF3 fedezet: ${pct(stats.avgMarginPct)}`);
  L.push(`- Medi\xE1n brutt\xF3 fedezet: ${pct(stats.medianMarginPct)}`);
  L.push(`- Fedezeti ROAS (breakeven = 1 / fedezet): ${x(stats.breakevenRoas)} \u2014 ${basisText}`);
  L.push(`- C\xE9l-ROAS (target = breakeven \xD7 ${TARGET_ROAS_FACTOR}): ${x(stats.targetRoas)}`);
  L.push(`- Als\xF3 hat\xE1r (hard floor = breakeven): ${x(stats.hardFloorRoas)}`);
  L.push(`- Havi k\xF6lts\xE9gkeret: ${o.monthlyBudget === void 0 ? MISSING : `${o.monthlyBudget.toLocaleString("hu-HU")} HUF`}`, "");
  L.push("### Conversions", "", "| Konverzi\xF3 | \xC9rt\xE9k | Alap | Els\u0151dleges |", "|---|---|---|---|", "| Haszno profit (offline upload) | rendel\xE9s haszna | profit_net | igen |", "");
  L.push(
    "> A fenti ROAS-\xE9rt\xE9kek **bev\xE9tel** alap\xFA konverzi\xF3\xE9rt\xE9kre sz\xF3lnak. Ha az els\u0151dleges konverzi\xF3 a Haszno profit",
    `> (offline felt\xF6lt\xE9s), az \xE9rt\xE9k m\xE1r a haszon: ott a nullszald\xF3 ROAS = 1,0\xD7, a c\xE9l ${String(TARGET_ROAS_FACTOR).replace(".", ",")}\xD7, a kem\xE9ny padl\xF3 1,0\xD7.`,
    ""
  );
  L.push("### Top 10 legjobb fedezet\u0171 k\xE9szleten l\xE9v\u0151 term\xE9k", "");
  if (stats.topProducts.length) {
    L.push("| Term\xE9k | Fedezet | Brutt\xF3 \xE1r | K\xE9szlet |", "|---|---|---|---|");
    for (const p of stats.topProducts) L.push(`| ${cell(p.name)} | ${p.marginPct.toFixed(1)}% | ${p.priceGross} | ${p.stock} |`);
  } else L.push("HI\xC1NYZIK \u2013 nincs k\xE9szleten l\xE9v\u0151, list\xE1zott term\xE9k fedezettel");
  L.push("", "### Agent permissions", "");
  L.push("- Agent may: read, compare, flag, draft, recommend");
  L.push("- Agent may not (without approval): change budgets or bids, pause or launch, edit tracking, publish ads", "");
  L.push("## Learnings", "", "| D\xE1tum | Tanuls\xE1g | Forr\xE1s |", "|---|---|---|", "");
  L.push("## Changelog", "", `- v1 (${o.date}) \u2014 Haszno-adatokb\xF3l gener\xE1lva (haszno ads context)`, "");
  return L.join("\n");
}
function aggregateSpend(rows, periodFrom, periodTo) {
  const acc = /* @__PURE__ */ new Map();
  for (const r of rows) {
    const id = String(r.segments?.productItemId ?? "").trim();
    if (!id) continue;
    const a = acc.get(id) ?? { micros: 0, clicks: 0, impressions: 0 };
    a.micros += num(r.metrics?.costMicros);
    a.clicks += num(r.metrics?.clicks);
    a.impressions += num(r.metrics?.impressions);
    acc.set(id, a);
  }
  return [...acc.entries()].map(([sku, a]) => ({
    sku,
    platform: "google",
    periodFrom,
    periodTo,
    spendHuf: Math.round(a.micros / 1e6),
    clicks: a.clicks,
    impressions: a.impressions
  }));
}
var fmtDate = (d) => {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
function lastDaysRange(daysRaw, json, now = /* @__PURE__ */ new Date()) {
  const raw = daysRaw ?? "30";
  const d = Number(raw);
  if (!/^\d+$/.test(raw) || d < 1 || d > 3650) failCli("Hiba: --days 1 \xE9s 3650 k\xF6z\xF6tti eg\xE9sz sz\xE1m legyen.", 2, { json });
  const end = new Date(now);
  end.setDate(end.getDate() - 1);
  const start = new Date(end);
  start.setDate(start.getDate() - (d - 1));
  return { from: fmtDate(start), to: fmtDate(end) };
}
var CONVERSION_BATCH_SIZE = 2e3;
var SPEND_BATCH_SIZE = 5e3;
function formatConversionDateTime(iso) {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return null;
  return t.toISOString().slice(0, 19).replace("T", " ") + "+00:00";
}
function buildClickConversions(customerId, actionId, items) {
  const conversions = [];
  const skipped = { noClickId: 0, badDate: 0 };
  for (const c of items) {
    const click = c.gclid ? { gclid: c.gclid } : c.gbraid ? { gbraid: c.gbraid } : c.wbraid ? { wbraid: c.wbraid } : null;
    if (!click) {
      skipped.noClickId++;
      continue;
    }
    const dt = formatConversionDateTime(c.conversionDateTime);
    if (!dt) {
      skipped.badDate++;
      continue;
    }
    conversions.push({
      ...click,
      conversionAction: `customers/${customerId}/conversionActions/${actionId}`,
      conversionDateTime: dt,
      conversionValue: c.valueHuf,
      currencyCode: "HUF",
      orderId: String(c.orderId)
    });
  }
  return { conversions, skipped };
}
function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
var ALREADY_THERE_CODE = /ALREADY_EXIST|ORDER_ID_ALREADY_IN_USE|ALREADY_RETRACTED|ALREADY_RESTATED|DUPLICATE/;
var ALREADY_THERE_MSG = /already (exist|been|retracted|restated)|duplicate/i;
function classifyPartialFailure(resp, field, total) {
  const r = resp ?? {};
  const err = r.partialFailureError;
  const all = Array.from({ length: total }, (_, i) => i);
  if (!err) return { added: total, existing: 0, failed: 0, messages: [], okIndex: all };
  const failSet = /* @__PURE__ */ new Set();
  const dupSet = /* @__PURE__ */ new Set();
  const messages = [];
  let unindexedFail = false;
  let unindexedDup = false;
  for (const d of err.details ?? []) for (const e of d.errors ?? []) {
    const el = (e.location?.fieldPathElements ?? []).find((f) => f.fieldName === field);
    const isDup = Object.values(e.errorCode ?? {}).some((c) => ALREADY_THERE_CODE.test(String(c))) || ALREADY_THERE_MSG.test(e.message ?? "");
    const hasIdx = el !== void 0 && typeof el.index === "number";
    if (hasIdx) (isDup ? dupSet : failSet).add(el.index);
    else if (isDup) unindexedDup = true;
    else unindexedFail = true;
    if (!isDup && e.message) messages.push(e.message);
  }
  for (const i of failSet) dupSet.delete(i);
  if (!failSet.size && !dupSet.size && !unindexedDup && !unindexedFail) unindexedFail = true;
  if (messages.length === 0 && unindexedFail && err.message) messages.push(err.message);
  const uniq = [...new Set(messages)].slice(0, 10);
  if (unindexedFail || unindexedDup) {
    const ok = (r.results ?? []).filter((x) => x && typeof x === "object" && Object.keys(x).length > 0).length;
    const failed = unindexedFail ? Math.min(total, Math.max(failSet.size, 1, total - ok - dupSet.size)) : failSet.size;
    const existing = Math.min(total - failed, Math.max(dupSet.size, unindexedDup ? 1 : 0));
    return { added: total - failed - existing, existing, failed, messages: uniq, okIndex: null };
  }
  return {
    added: total - failSet.size - dupSet.size,
    existing: dupSet.size,
    failed: failSet.size,
    messages: uniq,
    okIndex: all.filter((i) => !failSet.has(i)),
    dupIndex: [...dupSet]
  };
}
function buildConversionAdjustments(customerId, actionId, items, now = /* @__PURE__ */ new Date()) {
  const adjustments = [];
  const kept = [];
  const skipped = { badDate: 0, badValue: 0 };
  const adjustmentDateTime = formatConversionDateTime(now.toISOString());
  for (const a of items) {
    const row = {
      conversionAction: `customers/${customerId}/conversionActions/${actionId}`,
      adjustmentType: a.type,
      adjustmentDateTime
    };
    row["orderId"] = String(a.orderId);
    if (a.type === "RESTATEMENT") {
      if (typeof a.valueHuf !== "number" || !Number.isFinite(a.valueHuf) || a.valueHuf <= 0) {
        skipped.badValue++;
        continue;
      }
      row["restatementValue"] = { adjustedValue: a.valueHuf, currencyCode: "HUF" };
    }
    adjustments.push(row);
    kept.push(a);
  }
  return { adjustments, kept, skipped };
}
var ALREADY_UPLOADED_CODES = /* @__PURE__ */ new Set(["CLICK_CONVERSION_ALREADY_EXISTS", "ORDER_ID_ALREADY_IN_USE", "DUPLICATE_CLICK_CONVERSION_IN_REQUEST", "DUPLICATE_ORDER_ID"]);
function parsePartialFailure(resp, batchLen) {
  const r = resp ?? {};
  const err = r.partialFailureError;
  if (!err) return { uploaded: batchLen, failed: 0, alreadyUploaded: 0, messages: [] };
  const idx = /* @__PURE__ */ new Set();
  const dupIdx = /* @__PURE__ */ new Set();
  const messages = [];
  for (const d of err.details ?? []) for (const e of d.errors ?? []) {
    const el = (e.location?.fieldPathElements ?? []).find((f) => f.fieldName === "conversions");
    const isDup = Object.values(e.errorCode ?? {}).some((c) => ALREADY_UPLOADED_CODES.has(c));
    if (el && typeof el.index === "number") (isDup ? dupIdx : idx).add(el.index);
    if (e.message && !isDup) messages.push(e.message);
  }
  for (const i of idx) dupIdx.delete(i);
  if (idx.size === 0 && dupIdx.size > 0 && messages.length === 0) {
    return { uploaded: batchLen - dupIdx.size, failed: 0, alreadyUploaded: dupIdx.size, messages: [] };
  }
  if (messages.length === 0 && err.message) messages.push(err.message);
  let failed = idx.size;
  if (failed === 0) {
    const ok = (r.results ?? []).filter((x) => x && typeof x === "object" && Object.keys(x).length > 0).length;
    failed = Math.max(1, batchLen - ok);
  }
  failed = Math.min(failed, batchLen);
  const alreadyUploaded = Math.min(dupIdx.size, batchLen - failed);
  return { uploaded: batchLen - failed - alreadyUploaded, failed, alreadyUploaded, messages: [...new Set(messages)].slice(0, 10) };
}
var SKIP_LABEL = { noProfit: "profit n\xE9lk\xFCl / vesztes\xE9ges", cancelled: "t\xF6r\xF6lt", noClickId: "kattint\xE1sazonos\xEDt\xF3 n\xE9lk\xFCl", badDate: "hib\xE1s d\xE1tum" };
function isRealDate(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = /* @__PURE__ */ new Date(v + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
function validateWindow(opts, json) {
  if (!isRealDate(opts.since)) failCli("Hiba: --since form\xE1tuma YYYY-MM-DD legyen.", 2, { json });
  if (opts.until !== void 0 && !isRealDate(opts.until)) failCli("Hiba: --until form\xE1tuma YYYY-MM-DD legyen.", 2, { json });
  const untilDay = opts.until ?? (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  if (untilDay < opts.since) failCli("Hiba: --until nem lehet kor\xE1bbi, mint --since.", 2, { json });
  if ((Date.parse(`${untilDay}T00:00:00Z`) - Date.parse(`${opts.since}T00:00:00Z`)) / 864e5 > 90) {
    failCli("Hiba: legfeljebb 90 napos id\u0151szak adhat\xF3 meg.", 2, { json });
  }
}
function printDryRun(method, urlPath, body, json) {
  console.log(JSON.stringify({ _dry_run: true, method, url: urlPath, body }, null, json ? void 0 : 2));
}
function buildContext(client) {
  return addExample(new Command("context").description("A bolt term\xE9keib\u0151l .agents/product-marketing.md k\xE9sz\xEDt\xE9se a marketing skilleknek (fedezet, breakeven ROAS)").option("--out <path>", `kimeneti f\xE1jl (alap\xE9rt.: ${DEFAULT_CONTEXT_PATH})`).option("--vat-basis <basis>", "gross (brutt\xF3, alap\xE9rt.: \xD71,27) | net", "gross").option("--monthly-budget <n>", "havi hirdet\xE9si keret HUF-ban").option("--force", "megl\xE9v\u0151 f\xE1jl fel\xFCl\xEDr\xE1sa").option("--dry-run", "csak ki\xEDrja a tartalmat, nem \xEDr f\xE1jlt").action(async (opts, cmd) => {
    const json = isJson(cmd);
    const basis = (opts.vatBasis ?? "gross").toLowerCase();
    if (basis !== "gross" && basis !== "net") failCli("Hiba: --vat-basis \xE9rt\xE9ke gross vagy net lehet.", 2, { json });
    let budget;
    if (opts.monthlyBudget !== void 0) {
      budget = Number(opts.monthlyBudget);
      if (opts.monthlyBudget.trim() === "" || !Number.isFinite(budget) || budget <= 0) failCli("Hiba: --monthly-budget pozit\xEDv sz\xE1m legyen.", 2, { json });
    }
    const target = path.resolve(opts.out ?? DEFAULT_CONTEXT_PATH);
    if (!opts.dryRun && fs.existsSync(target) && !opts.force) {
      failCli(`Hiba: ${target} m\xE1r l\xE9tezik \u2014 fel\xFCl\xEDr\xE1s: --force (vagy n\xE9zd meg el\u0151bb: --dry-run).`, 2, { json, code: "file_exists" });
    }
    let products;
    try {
      products = await client.products.list();
    } catch (err) {
      failCli(err, 1, { json });
    }
    const stats = computeContextStats(products, basis);
    const content = renderProductMarketing(stats, { vatBasis: basis, monthlyBudget: budget, date: (/* @__PURE__ */ new Date()).toISOString().slice(0, 10) });
    if (opts.dryRun) {
      if (json) console.log(JSON.stringify({ _dry_run: true, path: target, stats, content }));
      else console.log(content);
      return;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    emit(json, { path: target, written: true, stats }, () => {
      console.log(`K\xE9sz: ${target}`);
      console.log(stats.breakevenRoas === null ? stats.avgMarginPct !== null && stats.avgMarginPct <= 0 ? "Fedezeti ROAS: nem \xE9rtelmezhet\u0151 \u2014 az \xE1tlagos fedezet \u2264 0%" : "Fedezeti ROAS: HI\xC1NYZIK (nincs fedezetadat)" : `Fedezeti ROAS: ${stats.breakevenRoas.toFixed(2)}\xD7 (${basis}) \xB7 c\xE9l-ROAS: ${stats.targetRoas.toFixed(2)}\xD7`);
      if (budget === void 0) console.log("Havi keret nincs megadva \u2014 add meg: --monthly-budget <n>");
    });
  }), "haszno ads context --monthly-budget 150000 --dry-run");
}
async function loadSpendRows(ctx, client, from, to, json) {
  const cur = await customerCurrency(ctx, json);
  if (cur !== "HUF") failCli(`Hiba: a Google Ads fi\xF3k p\xE9nzneme ${cur || "ismeretlen"}, a k\xF6lts\xE9g-szinkronhoz HUF sz\xFCks\xE9ges.`, 1, { json, code: "currency_mismatch" });
  const gaql = await gaqlRows(
    ctx,
    `SELECT segments.product_item_id, metrics.cost_micros, metrics.clicks, metrics.impressions FROM shopping_performance_view WHERE segments.date BETWEEN '${from}' AND '${to}'`,
    json
  );
  let skuSpelling = /* @__PURE__ */ new Map();
  try {
    const products = await client.products.list();
    skuSpelling = new Map(products.filter((p) => typeof p.sku === "string").map((p) => [String(p.sku).toLowerCase(), String(p.sku)]));
  } catch (err) {
    failCli(err, 1, { json });
  }
  return aggregateSpend(gaql, from, to).map((r) => ({ ...r, sku: skuSpelling.get(r.sku.toLowerCase()) ?? r.sku }));
}
function buildSyncSpend(client) {
  return addExample(new Command("sync-spend").description("Google Shopping k\xF6lts\xE9g term\xE9kenk\xE9nt \u2192 Haszno (\xEDr\xE1s a Haszno API-ba \u2014 sz\xFCks\xE9ges --yes)").option("--days <n>", "napok sz\xE1ma (1\u20133650)", "30").option("--yes", "meger\u0151s\xEDt\xE9s n\xE9lk\xFCl fut le").option("--dry-run", "csak ki\xEDrja a Haszno-nak k\xFCldend\u0151 k\xE9r\xE9st, nem k\xFCld semmit").action(async (opts, cmd) => {
    const json = isJson(cmd);
    const { from, to } = lastDaysRange(opts.days, json);
    const ctx = resolveCtx(cmd.optsWithGlobals(), json);
    const rows = await loadSpendRows(ctx, client, from, to, json);
    if (rows.length === 0) {
      emit(json, { periodFrom: from, periodTo: to, rows: 0, inserted: 0, updated: 0, unknownSkus: [] }, () => console.log(`Nincs Shopping k\xF6lts\xE9gadat (${from} \u2013 ${to}).`));
      return;
    }
    const batches = chunk(rows, SPEND_BATCH_SIZE);
    if (opts.dryRun) {
      for (const b of batches) printDryRun("POST", "/api/ads/spend", { rows: b }, json);
      return;
    }
    await confirmWrite(json, opts, `${rows.length} term\xE9k Google-k\xF6lts\xE9g\xE9nek (${from} \u2013 ${to}) ment\xE9se a Haszno-ba?`);
    let inserted = 0;
    let updated = 0;
    const unknown = /* @__PURE__ */ new Set();
    for (const b of batches) {
      let res;
      try {
        res = await client.ads.pushSpend(b);
      } catch (err) {
        failCli(err, 1, { json });
      }
      inserted += res.inserted ?? 0;
      updated += res.updated ?? 0;
      for (const u of res.unknownSkus ?? []) unknown.add(u);
      if (batches.length > 1) process.stderr.write(`K\xF6teg k\xE9sz: eddig \xFAj ${inserted}, friss\xEDtett ${updated}
`);
    }
    const unknownSkus = [...unknown];
    emit(json, { periodFrom: from, periodTo: to, rows: rows.length, inserted, updated, unknownSkus }, () => {
      console.log(`K\xF6lts\xE9g szinkroniz\xE1lva (${from} \u2013 ${to}): ${rows.length} term\xE9k \u2014 \xFAj: ${inserted}, friss\xEDtve: ${updated}.`);
      if (unknownSkus.length) console.log(`Ismeretlen SKU-k (${unknownSkus.length}): ${unknownSkus.slice(0, 20).join(", ")}${unknownSkus.length > 20 ? ", \u2026" : ""}`);
    });
  }), "haszno ads sync-spend --days 30 --dry-run");
}
function buildConversions(client) {
  const conv = new Command("conversions").description("Offline konverzi\xF3k: Haszno profit felt\xF6lt\xE9se a Google Ads-be");
  conv.addCommand(addExample(new Command("setup").description("\u201EHaszno profit\u201D konverzi\xF3s m\u0171velet l\xE9trehoz\xE1sa (UPLOAD_CLICKS) vagy a megl\xE9v\u0151 azonos\xEDt\xF3j\xE1nak ki\xEDr\xE1sa").option("--name <name>", "a konverzi\xF3s m\u0171velet neve", "Haszno profit").option("--yes", "meger\u0151s\xEDt\xE9s n\xE9lk\xFCl fut le").option("--dry-run", "csak ki\xEDrja a k\xE9r\xE9st, nem k\xFCld semmit").action(async (opts, cmd) => {
    const json = isJson(cmd);
    const name = (opts.name ?? "Haszno profit").trim();
    if (!name || chars(name) > 100 || /['"\\\n\r]/.test(name)) failCli("Hiba: --name 1\u2013100 karakter, id\xE9z\u0151jel \xE9s ford\xEDtott t\xF6rtvonal n\xE9lk\xFCl.", 2, { json });
    const ctx = resolveCtx(cmd.optsWithGlobals(), json);
    const found = await gaqlRows(
      ctx,
      `SELECT conversion_action.id, conversion_action.name, conversion_action.status, conversion_action.type FROM conversion_action WHERE conversion_action.name = '${name}' AND conversion_action.status != 'REMOVED'`,
      json
    );
    const existing = found[0]?.conversionAction;
    if (existing?.id !== void 0) {
      const type = existing.type;
      if (type && type !== "UPLOAD_CLICKS") {
        failCli(`Hiba: a \u201E${name}\u201D nev\u0171 konverzi\xF3s m\u0171velet t\xEDpusa ${type}, nem offline (UPLOAD_CLICKS). Adj meg m\xE1s --name-et.`, 1, { json, code: "conversion_action_type" });
      }
      const id2 = String(existing.id);
      emit(json, { id: id2, name, created: false }, () => console.log(`M\xE1r l\xE9tezik: \u201E${name}\u201D \u2014 konverzi\xF3s m\u0171velet azonos\xEDt\xF3: ${id2}`));
      return;
    }
    const body = { operations: [{ create: {
      name,
      type: "UPLOAD_CLICKS",
      category: "PURCHASE",
      status: "ENABLED",
      valueSettings: { defaultCurrencyCode: "HUF", alwaysUseDefaultValue: false }
    } }] };
    const out = await doWrite({ ctx, json, opts, question: `L\xE9trehozzam a \u201E${name}\u201D konverzi\xF3s m\u0171veletet?`, apiPath: `/customers/${ctx.customerId}/conversionActions:mutate`, body });
    if (out === void 0) return;
    const rn = out.results?.[0]?.resourceName;
    const id = rn?.split("/").pop() ?? null;
    emit(json, { id, name, created: true, resourceName: rn ?? null }, () => console.log(`Konverzi\xF3s m\u0171velet l\xE9trehozva: \u201E${name}\u201D \u2014 azonos\xEDt\xF3: ${id ?? "(ismeretlen)"}`));
  }), 'haszno ads conversions setup --name "Haszno profit" --dry-run'));
  conv.addCommand(addExample(new Command("upload").description("Haszno-rendel\xE9sek profitj\xE1nak felt\xF6lt\xE9se offline konverzi\xF3k\xE9nt (\xEDr\xE1s a Google-be \u2014 sz\xFCks\xE9ges --yes)").requiredOption("--action <conversionActionId>", "konverzi\xF3s m\u0171velet azonos\xEDt\xF3 (l\xE1sd: conversions setup)").requiredOption("--since <YYYY-MM-DD>", "ett\u0151l a napt\xF3l (max. 90 napos tartom\xE1ny)").option("--until <YYYY-MM-DD>", "eddig a napig").option("--validate-only", "Google validateOnly: csak ellen\u0151riztet, nem t\xF6lt fel").option("--yes", "meger\u0151s\xEDt\xE9s n\xE9lk\xFCl fut le").option("--dry-run", "csak ki\xEDrja a k\xE9r\xE9seket, nem k\xFCld a Google-nek").action(async (opts, cmd) => {
    const json = isJson(cmd);
    requireId(opts.action, "a konverzi\xF3s m\u0171velet azonos\xEDt\xF3ja", json);
    validateWindow(opts, json);
    const ctx = resolveCtx(cmd.optsWithGlobals(), json);
    let res;
    try {
      res = await client.ads.listConversions({ since: opts.since, until: opts.until });
    } catch (err) {
      failCli(err, 1, { json });
    }
    const { conversions, skipped: localSkipped } = buildClickConversions(ctx.customerId, opts.action, res.conversions ?? []);
    const skipped = Object.assign({ noProfit: 0, cancelled: 0 }, res.skipped ?? {}, localSkipped);
    const skippedTotal = Object.values(skipped).reduce((a, b) => a + b, 0);
    if (conversions.length === 0) {
      emit(json, { uploaded: 0, failed: 0, skipped, validateOnly: opts.validateOnly === true }, () => console.log(`Nincs felt\xF6lthet\u0151 konverzi\xF3 (kihagyva: ${skippedTotal}).`));
      return;
    }
    let uploaded = 0;
    let failed = 0;
    let alreadyUploaded = 0;
    let recorded = 0;
    let aborted = null;
    const messages = [];
    const ledgerErrors = [];
    let first = true;
    for (const batch of chunk(conversions, CONVERSION_BATCH_SIZE)) {
      const body = { conversions: batch, partialFailure: true };
      if (opts.validateOnly) body["validateOnly"] = true;
      let out;
      try {
        out = await doWrite({
          ctx,
          json,
          opts,
          throws: true,
          question: `${conversions.length} offline konverzi\xF3 felt\xF6lt\xE9se a Google Ads-be (m\u0171velet: ${opts.action})?`,
          apiPath: `/customers/${ctx.customerId}:uploadClickConversions`,
          body,
          skipConfirm: opts.validateOnly === true || !first
        });
      } catch (e) {
        if (!(e instanceof AdsCallError)) throw e;
        if (first) failCli(e.message, 1, { json, code: e.code });
        aborted = e.message;
        break;
      }
      first = false;
      if (out === void 0) continue;
      const p = parsePartialFailure(out, batch.length);
      uploaded += p.uploaded;
      failed += p.failed;
      alreadyUploaded += p.alreadyUploaded;
      messages.push(...p.messages);
      if (!opts.validateOnly) {
        const cl = classifyPartialFailure(out, "conversions", batch.length);
        if (cl.okIndex === null) ledgerErrors.push("a Google nem jel\xF6lte meg a hib\xE1s elemeket \u2014 a k\xF6teg nem ker\xFClt a Haszno nyilv\xE1ntart\xE1s\xE1ba");
        else if (cl.okIndex.length > 0) {
          const items = cl.okIndex.map((i) => ({ orderId: Number(batch[i]["orderId"]), valueHuf: Number(batch[i]["conversionValue"]) }));
          try {
            recorded += (await client.ads.recordUploaded(items)).recorded ?? items.length;
          } catch (err) {
            ledgerErrors.push(`Haszno nyilv\xE1ntart\xE1s: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
      if (conversions.length > CONVERSION_BATCH_SIZE) process.stderr.write(`K\xF6teg k\xE9sz: eddig felt\xF6ltve ${uploaded}, kor\xE1bban m\xE1r fent ${alreadyUploaded}, hiba ${failed}
`);
    }
    if (opts.dryRun) return;
    const validateOnly = opts.validateOnly === true;
    const errors = [...new Set(messages)].slice(0, 20);
    emit(json, { validateOnly, uploaded, alreadyUploaded, failed, skipped, recorded, errors, ...ledgerErrors.length && { ledgerErrors }, ...aborted !== null && { aborted: true, abortReason: aborted } }, () => {
      const parts = Object.entries(skipped).filter(([, n]) => n > 0).map(([k, n]) => `${SKIP_LABEL[k] ?? k}: ${n}`);
      console.log(`${validateOnly ? "Valid\xE1lva (nem t\xF6lt\u0151d\xF6tt fel)" : "Felt\xF6ltve"}: ${uploaded} \xB7 kor\xE1bban m\xE1r felt\xF6ltve: ${alreadyUploaded} \xB7 r\xE9szleges hiba: ${failed} \xB7 kihagyva: ${skippedTotal}` + (parts.length ? ` (${parts.join(", ")})` : ""));
      for (const m of [...new Set(messages)].slice(0, 10)) console.log(`  hiba: ${m}`);
      for (const m of ledgerErrors) console.log(`  figyelem: ${m}`);
      if (aborted !== null) console.log(`MEGSZAKADT \u2014 a tov\xE1bbi k\xF6tegek nem mentek el: ${aborted}`);
    });
    if (failed > 0 || aborted !== null || ledgerErrors.length > 0) exitCli(1);
  }), "haszno ads conversions upload --action 123456789 --since 2026-12-01 --dry-run"));
  conv.addCommand(addExample(new Command("adjust").description("Felt\xF6lt\xF6tt konverzi\xF3k visszavon\xE1sa / \xE9rt\xE9k\xE9nek m\xF3dos\xEDt\xE1sa (storno, visszak\xFCld\xE9s, v\xE1ltozott profit) \u2014 \xEDr\xE1s a Google-be, sz\xFCks\xE9ges --yes").requiredOption("--action <conversionActionId>", "konverzi\xF3s m\u0171velet azonos\xEDt\xF3 (l\xE1sd: conversions setup)").requiredOption("--since <YYYY-MM-DD>", "ett\u0151l a napt\xF3l felt\xF6lt\xF6tt konverzi\xF3k (max. 90 napos tartom\xE1ny)").option("--until <YYYY-MM-DD>", "eddig a napig").option("--validate-only", "Google validateOnly: csak ellen\u0151riztet, nem m\xF3dos\xEDt").option("--yes", "meger\u0151s\xEDt\xE9s n\xE9lk\xFCl fut le").option("--dry-run", "csak ki\xEDrja a k\xE9r\xE9seket, nem k\xFCld a Google-nek").action(async (opts, cmd) => {
    const json = isJson(cmd);
    requireId(opts.action, "a konverzi\xF3s m\u0171velet azonos\xEDt\xF3ja", json);
    validateWindow(opts, json);
    const ctx = resolveCtx(cmd.optsWithGlobals(), json);
    let res;
    try {
      res = await client.ads.listAdjustments({ since: opts.since, until: opts.until });
    } catch (err) {
      failCli(err, 1, { json });
    }
    const { adjustments, kept, skipped } = buildConversionAdjustments(ctx.customerId, opts.action, res.adjustments ?? []);
    const validateOnly = opts.validateOnly === true;
    const retractions = kept.filter((a) => a.type === "RETRACTION").length;
    const restatements = kept.length - retractions;
    if (adjustments.length === 0) {
      const skippedTotal = Object.values(skipped).reduce((a, n) => a + n, 0);
      emit(json, { adjusted: 0, alreadyAdjusted: 0, failed: 0, retractions: 0, restatements: 0, skipped, validateOnly }, () => console.log(skippedTotal ? `Nincs k\xFCldhet\u0151 m\xF3dos\xEDt\xE1s \u2014 de ${skippedTotal} kimaradt (${Object.entries(skipped).filter(([, n]) => n > 0).map(([k, n]) => `${k}: ${n}`).join(", ")}); ezek nem jutottak el a Google-h\xF6z.` : "Nincs m\xF3dos\xEDtand\xF3 konverzi\xF3."));
      if (skippedTotal > 0) exitCli(1);
      return;
    }
    let adjusted = 0;
    let alreadyAdjusted = 0;
    let failed = 0;
    let recorded = 0;
    let aborted = null;
    const messages = [];
    const ledgerErrors = [];
    let first = true;
    let offset = 0;
    for (const batch of chunk(adjustments, CONVERSION_BATCH_SIZE)) {
      const batchItems = kept.slice(offset, offset + batch.length);
      offset += batch.length;
      const body = { conversionAdjustments: batch, partialFailure: true };
      if (validateOnly) body["validateOnly"] = true;
      let out;
      try {
        out = await doWrite({
          ctx,
          json,
          opts,
          throws: true,
          question: `${adjustments.length} konverzi\xF3 m\xF3dos\xEDt\xE1sa a Google Ads-ben (${retractions} visszavon\xE1s, ${restatements} \xE9rt\xE9km\xF3dos\xEDt\xE1s; m\u0171velet: ${opts.action})?`,
          apiPath: `/customers/${ctx.customerId}:uploadConversionAdjustments`,
          body,
          skipConfirm: validateOnly || !first
        });
      } catch (e) {
        if (!(e instanceof AdsCallError)) throw e;
        if (first) failCli(e.message, 1, { json, code: e.code });
        aborted = e.message;
        break;
      }
      first = false;
      if (out === void 0) continue;
      const cl = classifyPartialFailure(out, "conversionAdjustments", batch.length);
      adjusted += cl.added;
      alreadyAdjusted += cl.existing;
      failed += cl.failed;
      messages.push(...cl.messages);
      if (!validateOnly) {
        if (cl.okIndex === null) ledgerErrors.push("a Google nem jel\xF6lte meg a hib\xE1s elemeket \u2014 a k\xF6teg nem ker\xFClt a Haszno nyilv\xE1ntart\xE1s\xE1ba");
        else if (cl.okIndex.length > 0) {
          const items = cl.okIndex.map((i) => {
            const a = batchItems[i];
            return a.type === "RESTATEMENT" ? { orderId: a.orderId, type: a.type, valueHuf: a.valueHuf } : { orderId: a.orderId, type: a.type };
          });
          try {
            recorded += (await client.ads.recordAdjusted(items)).recorded ?? items.length;
          } catch (err) {
            ledgerErrors.push(`Haszno nyilv\xE1ntart\xE1s: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
      if (adjustments.length > CONVERSION_BATCH_SIZE) process.stderr.write(`K\xF6teg k\xE9sz: eddig m\xF3dos\xEDtva ${adjusted}, kor\xE1bban m\xE1r ${alreadyAdjusted}, hiba ${failed}
`);
    }
    if (opts.dryRun) return;
    const errors = [...new Set(messages)].slice(0, 20);
    emit(json, { validateOnly, adjusted, alreadyAdjusted, failed, retractions, restatements, skipped, recorded, errors, ...ledgerErrors.length && { ledgerErrors }, ...aborted !== null && { aborted: true, abortReason: aborted } }, () => {
      console.log(`${validateOnly ? "Valid\xE1lva (nem m\xF3dosult)" : "M\xF3dos\xEDtva"}: ${adjusted} (visszavon\xE1s ${retractions}, \xE9rt\xE9km\xF3dos\xEDt\xE1s ${restatements}) \xB7 kor\xE1bban m\xE1r: ${alreadyAdjusted} \xB7 r\xE9szleges hiba: ${failed}`);
      const skippedParts = Object.entries(skipped).filter(([, n]) => n > 0).map(([k, n]) => `${k}: ${n}`);
      if (skippedParts.length) console.log(`  kimaradt (nem jutott el a Google-h\xF6z): ${skippedParts.join(", ")}`);
      for (const m of errors.slice(0, 10)) console.log(`  hiba: ${m}`);
      for (const m of ledgerErrors) console.log(`  figyelem: ${m}`);
      if (aborted !== null) console.log(`MEGSZAKADT \u2014 a tov\xE1bbi k\xF6tegek nem mentek el: ${aborted}`);
    });
    if (failed > 0 || aborted !== null || ledgerErrors.length > 0 || Object.values(skipped).some((n) => n > 0)) exitCli(1);
  }), "haszno ads conversions adjust --action 123456789 --since 2026-12-01 --dry-run"));
  return conv;
}
function registerAdsCommands(program, client, version = "0.0.0") {
  const ads = new Command("ads").description("Google Ads kamp\xE1nyok be\xE1ll\xEDt\xE1sa \xE9s kezel\xE9se a helyi g\xE9pr\u0151l (a Google adatok nem hagyj\xE1k el a g\xE9pet)").option("--customer <id>", "Google Ads \xFCgyf\xE9lazonos\xEDt\xF3 (fel\xFCl\xEDrja a konfigot \xE9s a GOOGLE_ADS_CUSTOMER_ID-t)");
  addExample(ads, "haszno ads setup --customer 123-456-7890 && haszno ads report --json");
  ads.addHelpText("after", "\nHaszno-adatok \xE9s offline konverzi\xF3k:\n  haszno ads context --monthly-budget 150000      (.agents/product-marketing.md)\n  haszno ads sync-spend --days 30 --yes           (Shopping k\xF6lts\xE9g \u2192 Haszno)\n  haszno ads conversions upload --action <id> --since 2026-12-01 --yes\n  haszno ads conversions adjust --action <id> --since 2026-12-01 --yes   (storno / v\xE1ltozott profit)\n");
  ads.addCommand(buildSetup());
  ads.addCommand(buildStatus());
  ads.addCommand(buildSkills());
  ads.addCommand(buildAccount());
  ads.addCommand(buildQuery());
  ads.addCommand(buildCampaigns(client));
  ads.addCommand(buildBudgets());
  ads.addCommand(buildKeywords());
  ads.addCommand(buildReport());
  ads.addCommand(buildContext(client));
  ads.addCommand(buildSyncSpend(client));
  ads.addCommand(buildConversions(client));
  ads.addCommand(buildMcp(client, version));
  program.addCommand(ads);
}
function buildMcp(client, version) {
  return new Command("mcp").description("Helyi Google Ads MCP szerver (stdio) Claude-hoz \u2014 olvas\xF3 \xE9s (execute=true eset\xE9n) \xEDr\xF3 eszk\xF6z\xF6k").addHelpText("after", "\nP\xE9lda:\n  claude mcp add haszno-ads -- haszno ads mcp\n\nAz \xEDr\xE1si eszk\xF6z\xF6k alapb\xF3l csak tervet adnak (dry-run); a k\xF6lts\xE9gkeret-v\xE9delem fel\xFCl\xEDr\xE1sa csak a CLI-ben lehets\xE9ges (--force-budget).\n").action(async (_o, cmd) => {
    const { runAdsMcp } = await import("./ads-mcp-NWVQHPER.js");
    await runAdsMcp(client, version, cmd.optsWithGlobals().customer);
  });
}

export {
  searchCommands,
  SECRET_NAME,
  distance,
  closest,
  commandNames,
  shellQuote,
  invocationResult,
  reportCliInvocation,
  SZAMLAZO_PAGE,
  szamlazoHint,
  SZAMLAZZHU_PAGE,
  szamlazzhuHint,
  McpToolError,
  parseRpcBody,
  callMcpTool,
  callMcpBlocks,
  listMcpTools,
  clean,
  cut,
  whole,
  wantsJson,
  terminalJson,
  printJson,
  printLines,
  table,
  refuseExtraWords,
  requireLogin,
  notOffered,
  answer,
  visible2 as visible,
  visibleError,
  localDateTime,
  localTimeOf,
  configureCliErrors,
  configureCommandErrors,
  redactGitHubTokens,
  redactSecrets,
  CliCapturedError,
  captureCliErrors,
  writeCliError,
  failCli,
  declined,
  CliExit,
  deferCliExit,
  commandDiagnosticOutcome,
  exitCli,
  ADS_SKILLS,
  defaultSkillsDir,
  adsConfigPath,
  normalizeCustomerId,
  readConfig,
  getAccessToken,
  resolveCtx,
  AdsCallError,
  adsSend,
  gaqlRows,
  customerCurrency,
  toMicros,
  dateFilter,
  requireId,
  parseKeywordList,
  parseMatch,
  buildDryRunPreview,
  monthlyBudgetFor,
  resolveMaxDaily,
  evaluateBudgetGuard,
  guardLabel,
  readBudget,
  requireDailyBudget,
  fetchPerf,
  campaignEnableGuard,
  shapeCampaignList,
  CAMPAIGN_LIST_GAQL,
  keywordPerformanceGaql,
  shapeKeywords,
  reportTotals,
  DEFAULT_CONTEXT_PATH,
  computeContextStats,
  renderProductMarketing,
  lastDaysRange,
  CONVERSION_BATCH_SIZE,
  SPEND_BATCH_SIZE,
  buildClickConversions,
  chunk,
  classifyPartialFailure,
  buildConversionAdjustments,
  parsePartialFailure,
  validateWindow,
  loadSpendRows,
  registerAdsCommands
};
//# sourceMappingURL=chunk-QUOQHJ7Z.js.map