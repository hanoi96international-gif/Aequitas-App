/**
 * Die Phrase der Wallet (ihre 12 oder 24 Woerter) heisst in jeder Sprache
 * ueberall so wie beim Anlegen der Wallet: in der Ueberschrift ueber den
 * Woertern (onboarding.yourSeedPhrase), beim Bestaetigen und beim Import.
 * Ein zweites Wort fuer dieselben Woerter laesst die Person zweifeln, ob die
 * App etwas anderes meint, etwa den Wiederherstellungscode (umzug.*) oder die
 * Phrase des Unternehmenskontos (firma.*).
 *
 * Der Test prueft zweierlei:
 * 1. Jeder Text, der die Phrase der Wallet nennt (NENNT_PHRASE), enthaelt den
 *    Begriff seiner Sprache.
 * 2. Kein Text ausserhalb von firma.* enthaelt einen der anderen Begriffe,
 *    die frueher fuer dieselbe Phrase standen.
 */
import { RESOURCES, LOCALES, type Locale } from '../i18n';

type Tabelle = Record<string, Record<string, string>>;

/** Texte, die die Phrase der Wallet mit ihrem Begriff nennen. */
const NENNT_PHRASE = [
  'onboarding.yourSeedPhrase',
  'onboarding.seedCopiedMsg',
  'onboarding.seedConfirmCheckbox',
  'onboarding.importDesc',
  'onboarding.importPlaceholder',
  'onboarding.invalidSeed',
  'wallet.removeWalletDesc',
  'wallet.schluesselText',
  'wallet.schluesselFremd',
  'wallet.schluesselWeg',
  'wallet.kontoEinrichten',
  'wallet.kontoUnlesbar',
  'wallet.holenText',
  'wallet.holenFremd',
  'wallet.holenKonto',
  'wallet.holenAndere',
  'node.dienstPQDesc',
  'pq.nichtsNeues',
  'pq.phraseHinweis',
  'pq.phraseFalsch',
  'pq.fertig',
  'pq.karteText',
  'pq.fremd',
  'tresor.einrichtenHinweis',
  'tresor.neuHinweis',
  'tresor.entfernenText',
];

/**
 * Je Sprache: der Begriff (mit Grossschreibung und Beugung) und die anderen
 * Begriffe, die nur fuer das Unternehmenskonto (firma.*) stehen duerfen oder
 * gar nicht mehr vorkommen. Im Franzoesischen, Portugiesischen und
 * Tuerkischen heisst die Phrase des Unternehmenskontos wie die der Wallet.
 */
const BEGRIFF: Record<Locale, { begriff: RegExp; andere: RegExp[] }> = {
  de: { begriff: /Seed-Phrase/i, andere: [/Wiederherstellungsphrase/i, /seed phrase/i] },
  en: { begriff: /seed phrase/i, andere: [/recovery phrase/i] },
  es: { begriff: /frase semilla/i, andere: [/frase de recuperación/i] },
  fr: { begriff: /phrase de récupération/i, andere: [] },
  pt: { begriff: /frase de recuperação/i, andere: [/frase[- ]semente/i] },
  ru: { begriff: /семенн(ая|ой|ую) фраз/iu, andere: [/сид-фраз/iu, /фраз\S* восстановления/iu] },
  zh: { begriff: /助记词/u, andere: [/恢复短语/u] },
  ar: { begriff: /عبار\S* (ال)?أساسية/u, andere: [/عبارة الاسترداد/u] },
  hi: { begriff: /सीड फ्रेज़/u, andere: [/वाक्यांश/u, /फ़्रेज़/u, /सीड-/u] },
  id: { begriff: /frasa seed/i, andere: [/frasa pemulihan/i] },
  it: { begriff: /frase seme/i, andere: [/frase di recupero/i, /seed phrase/i, /frase seed/i] },
  tr: { begriff: /kurtarma [iİ]fade/iu, andere: [] },
};

function text(sprache: Locale, pfad: string): string {
  const [abschnitt, schluessel] = pfad.split('.');
  return (RESOURCES[sprache] as unknown as Tabelle)[abschnitt]?.[schluessel];
}

describe('Begriff fuer die Phrase der Wallet', () => {
  it('kennt fuer jede Sprache der App einen Begriff', () => {
    expect([...LOCALES].sort()).toEqual(Object.keys(BEGRIFF).sort());
  });

  it.each([...LOCALES])('%s: jeder Text, der die Phrase nennt, nennt sie mit dem Begriff der Sprache', (sprache) => {
    const ohne = NENNT_PHRASE.filter((pfad) => {
      const t = text(sprache, pfad);
      return typeof t !== 'string' || !BEGRIFF[sprache].begriff.test(t);
    });
    expect(ohne).toEqual([]);
  });

  it.each([...LOCALES])('%s: ausserhalb des Unternehmenskontos kein anderer Begriff fuer die Phrase', (sprache) => {
    const funde: string[] = [];
    for (const [abschnitt, texte] of Object.entries(RESOURCES[sprache] as unknown as Tabelle)) {
      if (abschnitt === 'firma') continue;
      for (const [schluessel, t] of Object.entries(texte)) {
        for (const anderer of BEGRIFF[sprache].andere) {
          if (anderer.test(t)) funde.push(`${abschnitt}.${schluessel}: ${anderer}`);
        }
      }
    }
    expect(funde).toEqual([]);
  });

  it('die Phrase des Unternehmenskontos behaelt ihren eigenen Begriff, wo die Sprache einen hat', () => {
    // Gegenprobe zu Punkt 2: ohne diese Zeilen fiele nicht auf, wenn ein
    // Muster aus BEGRIFF[...].andere gar nichts mehr trifft.
    expect(text('de', 'firma.phraseTitel')).toMatch(BEGRIFF.de.andere[0]);
    expect(text('en', 'firma.phraseTitel')).toMatch(BEGRIFF.en.andere[0]);
    expect(text('es', 'firma.phraseTitel')).toMatch(BEGRIFF.es.andere[0]);
    expect(text('ru', 'firma.phraseTitel')).toMatch(BEGRIFF.ru.andere[1]);
    expect(text('zh', 'firma.phraseTitel')).toMatch(BEGRIFF.zh.andere[0]);
    expect(text('ar', 'firma.phraseTitel')).toMatch(BEGRIFF.ar.andere[0]);
    expect(text('hi', 'firma.phraseTitel')).toMatch(BEGRIFF.hi.andere[0]);
    expect(text('id', 'firma.phraseTitel')).toMatch(BEGRIFF.id.andere[0]);
    expect(text('it', 'firma.phraseTitel')).toMatch(BEGRIFF.it.andere[0]);
  });
});
