// Zeigt eine eben erzeugte Phrase zum Aufschreiben: die Warnung, die Woerter
// mit Nummern, das Kopieren und das Haekchen "gesichert" (app/onboarding.tsx, app/tresor.tsx).
// Die Komponente speichert die Phrase nicht; nur kopieren() haelt sie im
// Speicher, bis die Zwischenablage geleert ist oder die Versuche oder ihre Zeit um sind.
import React from 'react';
import { Alert, AppState, Platform, StyleSheet, Text, TouchableOpacity, View, type NativeEventSubscription } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useLanguage } from '@/contexts/LanguageContext';
import { theme } from '@/constants/aequitas-theme';
import { withTimeout } from '@/lib/signer';

/** So lange bleibt eine kopierte Phrase in der Zwischenablage, solange die App vorn ist. */
export const ZWISCHENABLAGE_MS = 45_000;
/** So oft versucht kopieren() das Leeren danach hoechstens. */
export const LEER_VERSUCHE = 10;
/** Antwortet das System so lange nicht, gilt ein Versuch als gescheitert. Genug Zeit fuer die Frage von iOS, ob die App einfuegen darf. */
export const LEER_VERSUCH_MS = 60_000;
/** So lange nach dem ersten Versuch wartet es hoechstens auf einen, der gelingt. */
export const LEER_HOECHSTENS_MS = 3_600_000;
/** Ist diese Zeit bei der Rueckkehr der App schon um, bleibt noch so viel fuer den Fokus. */
export const LEER_NACHFRIST_MS = 5_000;

/** Beendet das Leeren der vorigen Kopie; es wartet immer nur eines. */
let beenden: (() => void) | null = null;
let kopieNr = 0;

/**
 * Kopiert die Phrase und leert die Zwischenablage nach ZWISCHENABLAGE_MS, wenn
 * dann noch genau sie darin steht: Andere Apps koennen die Zwischenablage
 * lesen, und was die Person inzwischen kopiert hat, bleibt.
 *
 * Im Hintergrund stehen die Uhren der App still, und Android gibt die
 * Zwischenablage nur der App mit Fokus; sonst ist sie leer zu lesen. Darum
 * versucht kopieren() es nach der Frist bei jeder Rueckkehr der App wieder, bis
 * es etwas gelesen hat. Android meldet eine Rueckkehr meist zweimal (aktiv, dann
 * Fokus): LEER_VERSUCHE sind dort etwa halb so viele Rueckkehren.
 */
async function kopieren(phrase: string): Promise<void> {
  await Clipboard.setStringAsync(phrase);
  beenden?.();
  const nr = ++kopieNr;
  let versuche = 0;
  let liest = false;
  let nochmal = false;
  let warWeg = false;
  const hoerer: NativeEventSubscription[] = [];
  const uhren: ReturnType<typeof setTimeout>[] = [];
  const nach = (ms: number, tu: () => void) => void uhren.push(setTimeout(tu, ms));
  const ende = () => {
    uhren.forEach((u) => clearTimeout(u));
    hoerer.forEach((h) => h.remove());
    if (kopieNr === nr) beenden = null;
  };
  const leeren = async () => {
    // Immer nur ein Versuch zugleich: Zwei koennten beide die Phrase lesen, und
    // der zweite leerte, was die Person dazwischen kopiert hat.
    nochmal = liest;
    if (liest) return;
    liest = true;
    // Eine spaete Antwort nach LEER_VERSUCH_MS zaehlt nicht mehr.
    warWeg = AppState.currentState !== 'active';
    const da = await withTimeout(Clipboard.getStringAsync(), LEER_VERSUCH_MS, 'zwischenablage').catch(() => null);
    // Inzwischen neu kopiert: Dann gilt deren Frist.
    if (kopieNr !== nr) return;
    // iOS kennt die Regel mit dem Fokus nicht: Was vorn leer zu lesen ist, ist
    // leer, oder die Person hat das Lesen abgelehnt. Sie wird nicht noch einmal
    // gefragt. Die Frage selbst macht die App hoechstens inaktiv.
    const leerGilt = Platform.OS === 'ios' && !warWeg;
    const fertig =
      da === phrase
        ? await withTimeout(Clipboard.setStringAsync(''), LEER_VERSUCH_MS, 'zwischenablage').then(() => true, () => false)
        : da !== null && (da !== '' || leerGilt);
    liest = false;
    if (fertig || ++versuche >= LEER_VERSUCHE) ende();
    else if (nochmal) void leeren();
  };
  nach(ZWISCHENABLAGE_MS, () => {
    hoerer.push(
      AppState.addEventListener('change', (stand) => {
        if (stand === 'background') warWeg = true;
        if (stand === 'active') void leeren();
      })
    );
    if (Platform.OS === 'android') hoerer.push(AppState.addEventListener('focus', () => void leeren()));
    nach(LEER_HOECHSTENS_MS, () => nach(LEER_NACHFRIST_MS, ende));
    void leeren();
  });
  beenden = ende;
}

export default function PhraseSichern(props: {
  phrase: string;
  warnung: string;
  /** Text am Haekchen. */
  bestaetigung: string;
  gesichert: boolean;
  /** Schaltet das Haekchen um. */
  onGesichert: () => void;
  /** Text nach dem Kopieren, vor dem Hinweis auf die Frist. */
  kopiert?: string;
  /** testID des Haekchens. */
  testID: string;
}) {
  const { t } = useLanguage();
  const { phrase, gesichert } = props;
  return (
    <View>
      <View style={S.warnung}>
        <Text style={S.warnText}>{props.warnung}</Text>
      </View>
      <View style={S.woerter}>
        {phrase.split(' ').map((wort, i) => (
          <View key={i} style={S.wort}>
            <Text style={S.nummer}>{i + 1}</Text>
            <Text style={S.wortText}>{wort}</Text>
          </View>
        ))}
      </View>
      <TouchableOpacity
        style={S.kopieren}
        onPress={async () => {
          try {
            await kopieren(phrase);
            const frist = t('onboarding.kopiertFrist').replace('{s}', String(ZWISCHENABLAGE_MS / 1000));
            Alert.alert(t('common.copied'), props.kopiert ? `${props.kopiert} ${frist}` : frist);
          } catch {
            Alert.alert(t('common.failedTryAgain'));
          }
        }}
        activeOpacity={0.8}
        accessibilityRole="button"
        testID="phrase-kopieren"
      >
        <Text style={S.kopierenText}>{t('onboarding.copyToClipboard')}</Text>
      </TouchableOpacity>
      <TouchableOpacity
        testID={props.testID}
        style={S.zeile}
        onPress={props.onGesichert}
        activeOpacity={0.8}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: gesichert }}
      >
        <View style={[S.kasten, gesichert && S.kastenAn]}>{gesichert ? <Text style={S.haken}>✓</Text> : null}</View>
        <Text style={S.zeileText}>{props.bestaetigung}</Text>
      </TouchableOpacity>
    </View>
  );
}

const S = StyleSheet.create({
  warnung: { backgroundColor: 'rgba(245,165,36,0.06)', borderWidth: 1, borderColor: 'rgba(245,165,36,0.2)', borderRadius: theme.radiusSm, padding: 12, marginBottom: 16 },
  warnText: { color: theme.gold, fontSize: 12, lineHeight: 18 },
  woerter: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
  wort: { flexDirection: 'row', alignItems: 'center', backgroundColor: theme.card2, borderWidth: 1, borderColor: theme.border, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8, gap: 6, width: '31%' },
  nummer: { color: theme.muted, fontSize: 10 },
  wortText: { color: theme.text, fontSize: 13, fontWeight: '600' },
  kopieren: { borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusPill, padding: 15, alignItems: 'center', marginTop: 12 },
  kopierenText: { color: theme.text, fontSize: 12, letterSpacing: 1.5 },
  zeile: { flexDirection: 'row', alignItems: 'center', marginTop: 18, gap: 10 },
  kasten: { width: 22, height: 22, borderRadius: 5, borderWidth: 1.5, borderColor: theme.borderStrong, alignItems: 'center', justifyContent: 'center' },
  kastenAn: { backgroundColor: theme.purple, borderColor: theme.purple },
  haken: { color: '#fff', fontWeight: 'bold', fontSize: 13 },
  zeileText: { color: theme.text, fontSize: 12, flex: 1 },
});
