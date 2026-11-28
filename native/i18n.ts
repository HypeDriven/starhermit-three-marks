// Localization: assets/strings.json (generated from the browser build's tables:
// flat keys plus group.id keys for stages, chapters, lessons, challenges, themes,
// rulesets and achievements, the nine StarHermit locales) on the engine's
// strings, which follow the interface language the runtime reports (the
// player's choice in Options › Language, else the account's preferred language
// or the device's) and own the locale fallback and the account strings
// (`starhermit.*`). Every string is drawn through T() each frame, so a change
// shows on the next frame while the match keeps running.
import {files, preferences, strings} from "starhermit:engine";

// Locale tables are split per language. Only the player's fallback chain is
// parsed and kept (en-US first, so it remains the default). Other locales stay
// in the package until the language changes.
const __stringLocales = new Set<string>();
let __stringsBusy = false;
let __stringsWatching = false;
function loadGameStrings(dir: string): void {
  if (__stringsBusy) return;
  __stringsBusy = true;
  try {
    let tag = "en";
    try {
      const language = preferences().language;
      if (language) tag = language;
    } catch { /* preferences are not ready while the module is still loading */ }
    const want = stringLocalesFor(tag);
    const ordered = [...want.filter((locale) => locale === "en-US"), ...want.filter((locale) => locale !== "en-US")];
    const batch: { [locale: string]: unknown } = {};
    for (const locale of ordered) {
      if (__stringLocales.has(locale)) continue;
      const path = `${dir}/${locale}.json`;
      if (!files.exists(path)) continue;
      const table = files.readJson(path);
      if (!table || typeof table !== "object" || Array.isArray(table)) continue;
      batch[locale] = table;
    }
    const added = Object.keys(batch);
    if (added.length) {
      strings.load(batch);
      for (const locale of added) __stringLocales.add(locale);
    }
  } finally {
    __stringsBusy = false;
  }
  if (!__stringsWatching) {
    __stringsWatching = true;
    strings.onChange(() => loadGameStrings(dir));
  }
}
function stringLocalesFor(tag: string): string[] {
  const out: string[] = [];
  const add = (locale: string): void => { if (locale && !out.includes(locale)) out.push(locale); };
  const bits = tag.replace(/_/g, "-").split("-").filter(Boolean);
  const language = (bits[0] || "en").toLowerCase();
  const regionBit = bits.slice(1).find((part) => /^[A-Za-z]{2}$/.test(part) || /^\d{3}$/.test(part));
  const region = regionBit ? (/^\d{3}$/.test(regionBit) ? regionBit : regionBit.toUpperCase()) : "";
  add(region ? `${language}-${region}` : language);
  if (bits.length > 2) {
    add(bits.map((part, index) => index === 0 ? language : (/^[A-Za-z]{2}$/.test(part) ? part.toUpperCase() : part)).join("-"));
  }
  if (language === "en" && region && region !== "US" && region !== "CA") add("en-001");
  if (language === "en" && region && region !== "US") add("en-GB");
  if (language === "es" && region !== "ES") add("es-419");
  if (language === "es") add("es-ES");
  if (language === "fr") add("fr-FR");
  if (language === "fr" && region === "CA") add("fr-CA");
  if (language === "de") add("de-DE");
  if (language === "pt" && region !== "BR") add("pt-PT");
  if (language === "pt") add("pt-BR");
  if (language === "it") add("it-IT");
  if (language === "nl") add("nl-NL");
  if (language === "ja") add("ja-JP");
  if (language === "zh") {
    const traditional = region === "HK" || region === "TW" || region === "MO";
    add(traditional ? "zh-HK" : "zh-CN");
    if (!traditional) add("zh-SG");
  }
  if (language === "yue") add("yue-HK");
  if (language === "ru") add("ru-FI");
  add(language);
  add("en-US");
  return out;
}
import * as ui from "starhermit:ui";

loadGameStrings("assets/l10n/strings");
strings.defaultLocale = "en-US";
ui.setLanguage(strings.locale);
strings.onChange((locale) => ui.setLanguage(locale));

export type Vars = Record<string, string | number>;
/** A string of assets/strings.json in the player's language, `{name}` placeholders from vars. */
export function T(key: string, vars?: Vars): string { return strings.t(key, vars); }
/** The engine's account strings (signIn, invite, inviteCopied, inviteFailed, signedOut, leaderboard…). */
export function S(key: string, vars?: Vars): string { return strings.t(`starhermit.${key}`, vars); }
export function locale(): string { return strings.locale; }

/** A content entry by its group.id key. */
const tn = (key: string, fallback: string): string => (strings.has(key) && strings.t(key)) || fallback;
const SCORE_KEYS: Record<string, string> = {
  "Round completed": "scBase", "Objective complete": "scObjective", Stalemate: "scStalemate", "Objective missed": "scMissed",
  "Speed bonus": "scSpeed", "Efficiency bonus": "scEfficiency", "Clean play": "scClean",
};
// The content's names (js/i18n.js).
export const L = {
  stageName: (s: { index: number; name: string }): string => tn(`stages.${s.index}.0`, s.name),
  stageBlurb: (s: { index: number; blurb: string }): string => tn(`stages.${s.index}.1`, s.blurb),
  chapterName: (i: number, fallback: string): string => tn(`chapters.${i}`, fallback),
  lessonText: (l: { id: string }, field: string, fallback: string): string => tn(`lessons.${l.id}.${field}`, fallback),
  lessonStep: (id: string, index: number, fallback: string): string => tn(`lessons.${id}.steps.${index}`, fallback),
  challengeText: (c: { id: string }, i: number, fallback: string): string => tn(`challengeList.${c.id}.${i}`, fallback),
  themeName: (th: { id: string; name: string }): string => tn(`themes.${th.id}`, th.name),
  rulesetName: (name: string): string => tn(`rulesets.${name}`, name),
  achievementText: (a: { key: string; name: string; desc: string }, i: number): string => tn(`achievementsList.${a.key}.${i}`, i ? a.desc : a.name),
  aiName: (id: string): string => ({ casual: T("aiCasual"), skilled: T("aiSkilled"), expert: T("aiExpert") } as Record<string, string>)[id] ?? id,
  /** Built-in fallback names ('Player <id>') are localized at render time. */
  playerName(name: string): string {
    const m = /^Player (\S+)$/.exec(String(name || ""));
    return m ? T("playerN", { id: m[1]! }) : name;
  },
  /** Score-component label (rules.js / session.js emit English data labels). */
  scoreLabel(label: string): string {
    const key = SCORE_KEYS[label];
    if (key) return T(key);
    let m: RegExpExecArray | null;
    if ((m = /^Difficulty x(.+)$/.exec(label))) return T("scDifficulty", { x: m[1]! });
    if ((m = /^Series won \(best of (\d+)\)$/.exec(label))) return T("scSeries", { n: m[1]! });
    return label;
  },
};
