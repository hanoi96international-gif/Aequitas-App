// Die laufende oder zuletzt beendete Zahlung mit Quantengeld: was gerade
// geschieht, und Knoepfe nur dort, wo es ohne die Person nicht weitergeht. Alles
// andere macht der Lauf im Hintergrund (lib/quantenSHintergrund.ts).
//
// Was Geld kostet oder freigibt, fragt vorher nach und nennt den Betrag.
import React, { useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

import { goldTint, goldTintBorder, theme } from '@/constants/aequitas-theme';
import { useLanguage, type TranslationKey } from '@/contexts/LanguageContext';
import { useQuantengeld } from '@/contexts/QuantengeldContext';
import type { ZahlungEintrag } from '@/hooks/use-zahlung';
import { datum } from '@/lib/datum';
import { nachfuellen, pfandAngebot, zahlungAufgeben, type BezahlWege, type Rueckfrage } from '@/lib/quantenSBezahlAblauf';
import { aeqGenau } from '@/lib/quantenSBezahlCode';
import { Hindernis, pfandFuer } from '@/lib/quantenSDeckung';
import { fehlerText } from '@/lib/quantenSFehlerText';
import type { HintergrundStand } from '@/lib/quantenSHintergrund';
import { briefLiegt, zahlungAbbrechen, zahlungErneuern, zahlungZurueckholen, type Zahlung, type ZahlungErgebnis, type ZahlungStand } from '@/lib/quantenSZahlung';

const STAND_TEXT: Record<Exclude<ZahlungStand, 'beendet'>, TranslationKey> = {
  ausgabe: 'geld.sAusgabe',
  bezahlen: 'geld.sBezahlen',
  zugestellt: 'geld.sZugestellt',
  zurueckholen: 'geld.sZurueckholen',
  aufgeben: 'geld.sAufgeben',
};
const ERGEBNIS_TEXT: Record<ZahlungErgebnis, TranslationKey> = {
  eingeloest: 'geld.rEingeloest',
  zurueckgeholt: 'geld.rZurueckgeholt',
  tot: 'geld.rTot',
  unbekannt: 'geld.rUnbekannt',
  verloren: 'geld.rVerloren',
  gescheitert: 'geld.rGescheitert',
  abgelaufen: 'geld.rAbgelaufen',
  abgebrochen: 'geld.rAbgebrochen',
};

/** Der letzte Schritt des Laufs, wenn er zu dieser Zahlung gehoert; er kann noch der einer frueheren sein. */
const schrittZu = (z: Zahlung, s: HintergrundStand) => (s.zahlung?.stand === z.stand && s.zahlung.k === z.k ? s.zahlung : null);

/** Zugestellt heisst: Das Geld ist fuer die andere Person bestimmt. Ob ihr Briefkasten den Brief hat, sagt erst angekommen, und nur, solange er dort liegt. */
const imBriefkasten = (z: Zahlung, jetzt: number): boolean => z.stand === 'zugestellt' && z.angekommen !== undefined && briefLiegt(z.angekommen, jetzt);

/** Was gerade geschieht, solange die Zahlung laeuft. */
const standText = (z: Zahlung, s: HintergrundStand, jetzt: number): TranslationKey =>
  schrittZu(z, s)?.ergebnis ? 'geld.sPruefen' : z.stand === 'zugestellt' && !imBriefkasten(z, jetzt) ? 'geld.sZustellen' : STAND_TEXT[z.stand as Exclude<ZahlungStand, 'beendet'>];

const jetztSek = (): number => Math.floor(Date.now() / 1000);

/**
 * Die Zahlung in einem Satz, fuer den Wallet-Tab; null: Es gibt nichts zu sagen, auch
 * nach einem guten Ende. Jedes andere Ende steht da, bis die Person es auf der Karte
 * bestaetigt. Geht es ohne die Person nicht weiter, steht das da; was zu tun ist, zeigt
 * die Karte. wallet: die offene Wallet der App (klein geschrieben), null: keine.
 */
export function zahlungKurz(t: ReturnType<typeof useLanguage>['t'], z: ZahlungEintrag, s: HintergrundStand, wallet: string | null, jetzt = jetztSek()): string | null {
  if (!z || wallet === null) return null;
  if (z === 'unlesbar') return t('geld.wartetAufDich');
  const andere = z.ausgeber !== wallet ? t('geld.andereWallet', { adresse: z.ausgeber }) : '';
  if (z.stand === 'beendet') return z.ergebnis === 'eingeloest' ? null : `${t(ERGEBNIS_TEXT[z.ergebnis!])} ${andere}`.trim();
  if (andere) return andere;
  const weiter = schrittZu(z, s)?.weiter;
  const wartet = s.fehler.zahlung?.art === 'geraet' || weiter === 'aufladen' || weiter === 'bestaetigen' || (z.stand === 'zurueckholen' && z.untauglich === 'offen');
  return t(wartet ? 'geld.wartetAufDich' : standText(z, s, jetzt));
}

/**
 * Eine Rueckfrage mit zwei Knoepfen. Wegtippen des Fensters heisst Nein. nein: der
 * Text des Nein-Knopfs. Wo gefragt wird, ob etwas enden soll, hiesse „Abbrechen“
 * fuer viele Ja; dort steht deshalb, was bei Nein geschieht.
 */
function useFragen() {
  const { t } = useLanguage();
  return (titel: string, text: string, ja: string, nein = t('common.cancel')) =>
    new Promise<boolean>((fertig) =>
      Alert.alert(titel, text, [{ text: nein, style: 'cancel', onPress: () => fertig(false) }, { text: ja, onPress: () => fertig(true) }], { cancelable: true, onDismiss: () => fertig(false) }),
    );
}

/** Die Zahlung aufgeben, mit allem, was dabei verloren gehen kann, in der Rueckfrage. Bleibt etwas im Geraet, das jede neue Zahlung sperrt, wirft es Hindernis `belegt`: Die Seite fuehrt dann zur Token-Seite. */
export function useAufgeben(): () => Promise<void> {
  const sprache = useLanguage();
  const { t } = sprache;
  const { u } = useQuantengeld();
  const fragen = useFragen();
  return async () => {
    const r = await zahlungAufgeben(u, (x) => fragen(t('geld.aufgeben'), aufgebenText(sprache, x), t('geld.aufgeben'), t('geld.nichtAufgeben')));
    if (r === 'belegt') throw new Hindernis('belegt', 'im Geraet liegt noch ein Token, eine Bestellung oder eine Ausgabe', 'reihenfolge');
  };
}

function aufgebenText({ t, lang }: ReturnType<typeof useLanguage>, r: Rueckfrage): string {
  if (r.art === 'beschaedigt') {
    const saetze = [t('geld.aufgebenBeschaedigt')];
    if (r.verlust) saetze.push(t('geld.aufgebenUnklar'));
    if (r.verlust && r.deckung !== undefined) saetze.push(t('geld.aufgebenBetrag', { betrag: aeqGenau(r.deckung, lang) }));
    return saetze.join(' ');
  }
  const ab = r.laeuftAb;
  const saetze = [ab === null ? t('geld.aufgebenVerlust', { betrag: aeqGenau(r.deckung, lang) }) : t('geld.aufgebenKommt', { betrag: aeqGenau(r.deckung, lang), datum: datum(ab, lang) })];
  if (r.gesendet) saetze.push(t('geld.aufgebenGesendet'));
  if (r.pfand > 0) saetze.push(t(ab === null ? 'geld.aufgebenPfand' : 'geld.aufgebenPfandKommt', { betrag: aeqGenau(r.pfand, lang) }));
  return `${saetze.join(' ')}\n\n${r.k}`;
}

/** z = null: Der Eintrag der Zahlung ist nicht lesbar. tun fuehrt eine Handlung aus, zeigt ihren Fehler und laesst keine zweite zugleich zu. */
export function ZahlungKarte({ z, b, tun, laeuft }: { z: Zahlung | null; b: BezahlWege; tun: (f: () => Promise<void>) => void; laeuft: boolean }) {
  const { t, lang } = useLanguage();
  const { stand, u, wege, entsperren, anstossen } = useQuantengeld();
  const fragen = useFragen();
  const aufgebenJetzt = useAufgeben();
  const [ganz, setGanz] = useState(false);
  const schritt = z && schrittZu(z, stand);
  const fehler = stand.fehler.zahlung;
  const betrag = z ? aeqGenau(z.deckung, lang) : '';
  /** Der Satz, dazu, wann das Geld ohne Zutun kommt, wenn der Token eine Laufzeit hat (ab: ihr Ende). */
  const oderWarten = (satz: string, ab: number | undefined) => (ab === undefined ? satz : `${satz} ${t('geld.wartenKommt', { datum: datum(ab, lang) })}`);

  const dann = (f: () => Promise<unknown>) => tun(async () => {
    await f();
    anstossen();
  });

  const nochmal = () => dann(async () => {
    if (!(await fragen(t('geld.nochmalBezahlen'), t('geld.nochmalFrage', { betrag, adresse: z!.an.adresse }), t('geld.nochmalBezahlen')))) return;
    await entsperren();
    await zahlungErneuern(u, wege);
  });
  const nichtBezahlen = () => dann(async () => {
    if (await fragen(t('geld.nichtBezahlen'), t('geld.nichtBezahlenFrage', { betrag, pfand: aeqGenau(pfandFuer(z!.deckung), lang) }), t('geld.nichtBezahlen'), t('geld.weiterBezahlen'))) await zahlungZurueckholen(u);
  });
  const wertAufgeben = () => dann(async () => {
    if (await fragen(t('geld.untauglichKnopf'), oderWarten(t('geld.untauglichFrage', { betrag }), z!.laeuftAb), t('geld.untauglichKnopf'), t('geld.nichtAufgeben'))) await zahlungZurueckholen(u, { trotzdem: z!.k });
  });
  const pfandHolen = () => dann(async () => {
    const plan = await pfandAngebot(b, z!.deckung);
    if (!plan?.ausTresor) return; // Das Pfand ist schon gebunden, oder das Guthaben reicht inzwischen.
    const { mikro, gebuehr } = plan.ausTresor;
    if (await fragen(t('geld.ausTresor'), t('geld.ausTresorText', { betrag: aeqGenau(mikro, lang), gebuehr: aeqGenau(gebuehr, lang) }), t('geld.nachfuellen'))) {
      await nachfuellen(b, plan);
      await entsperren(); // Die Abfrage des Tresors hat die Wallet gesperrt.
    }
  });
  const aufgeben = () => dann(aufgebenJetzt);

  const knopf = (text: string, onPress: () => void, id: string, zweit = false) => (
    <TouchableOpacity style={[zweit ? S.btnZweit : S.btn, laeuft && S.aus]} disabled={laeuft} onPress={onPress} activeOpacity={0.85} accessibilityRole="button" testID={id}>
      {laeuft ? <ActivityIndicator color={zweit ? theme.text : '#fff'} /> : <Text style={zweit ? S.btnZweitText : S.btnText}>{text}</Text>}
    </TouchableOpacity>
  );

  if (!z) {
    return (
      <View style={[S.card, S.hinweis]} testID="zahlung-beschaedigt">
        <Text style={S.body}>{t('geld.beschaedigt')}</Text>
        {knopf(t('geld.aufgeben'), aufgeben, 'zahlung-aufgeben')}
      </View>
    );
  }
  // Mit einer anderen offenen Wallet geht die Zahlung nicht weiter: Unterschreiben kann nur z.ausgeber.
  const fremd = z.ausgeber !== b.wallet;
  if (z.stand === 'beendet') {
    return (
      <View style={S.card} testID={`zahlung-${z.ergebnis}`}>
        <Text style={S.betrag}>{betrag}</Text>
        <Text style={S.muted}>{z.an.adresse}</Text>
        <Text style={S.stand}>{t(ERGEBNIS_TEXT[z.ergebnis!])}{z.ergebnis === 'verloren' && z.gesendet ? ` ${t('geld.aufgebenGesendet')}` : ''}</Text>
        {fremd ? <Text style={S.muted} testID="zahlung-andere-wallet">{t('geld.andereWallet', { adresse: z.ausgeber })}</Text> : null}
        {knopf(t('geld.fertig'), () => dann(() => zahlungAbbrechen(u)), 'zahlung-fertig')}
      </View>
    );
  }

  const jetzt = jetztSek();
  const abgelaufen = z.stand === 'bezahlen' && schritt?.weiter === 'bestaetigen';
  return (
    <View style={S.card} testID={`zahlung-${z.stand}`}>
      <Text style={S.betrag}>{betrag}</Text>
      <Text style={S.muted}>{z.an.adresse}</Text>
      <Text style={S.stand}>{t(standText(z, stand, jetzt))}</Text>
      {!imBriefkasten(z, jetzt) ? <Text style={S.muted}>{t('geld.laeuftWeiter')}</Text> : null}
      {fremd ? (
        <View style={[S.kasten, S.hinweis]}>
          <Text style={S.body} testID="zahlung-andere-wallet">{`${t('geld.andereWallet', { adresse: z.ausgeber })} ${t('geld.andereWalletWeiter')}`}</Text>
        </View>
      ) : null}
      {stand.gesperrt.zahlung && !fremd ? (
        <View style={[S.kasten, S.hinweis]}>
          <Text style={S.body}>{t('geld.gesperrtZahlung')}</Text>
          {knopf(t('geld.entsperren'), () => tun(entsperren), 'zahlung-entsperren')}
        </View>
      ) : null}
      {schritt?.weiter === 'aufladen' && schritt.pfand !== undefined && !fremd ? (
        <View style={[S.kasten, S.hinweis]}>
          <Text style={S.body}>{t('geld.pfandFehlt', { betrag: aeqGenau(schritt.pfand, lang) })}</Text>
          {knopf(t('geld.nachfuellen'), pfandHolen, 'zahlung-nachfuellen')}
        </View>
      ) : null}
      {abgelaufen && !fremd ? (
        <View style={[S.kasten, S.hinweis]}>
          <Text style={S.body}>{oderWarten(t(z.zurueck ? 'geld.zuSpaet' : 'geld.bestaetigenNeu'), schritt.laeuftAb)}</Text>
          {knopf(t('geld.nochmalBezahlen'), nochmal, 'zahlung-nochmal')}
        </View>
      ) : null}
      {z.stand === 'zurueckholen' && z.untauglich === 'offen' ? (
        <View style={[S.kasten, S.hinweis]}>
          <Text style={S.body}>{oderWarten(t('geld.untauglich'), z.laeuftAb)}</Text>
          {knopf(t('geld.untauglichKnopf'), wertAufgeben, 'zahlung-untauglich')}
        </View>
      ) : null}
      {fehler ? (
        <View style={[S.kasten, S.hinweis]}>
          <Text style={S.fehler} testID="zahlung-fehler">{t('geld.fehler', { grund: fehlerText(t, fehler) })}</Text>
          {fehler.art === 'geraet' ? knopf(t('geld.aufgeben'), aufgeben, 'zahlung-aufgeben', true) : null}
        </View>
      ) : null}
      {(z.stand === 'ausgabe' || z.stand === 'bezahlen') && !z.zurueck ? knopf(t('geld.nichtBezahlen'), nichtBezahlen, 'zahlung-nicht-bezahlen', true) : null}
      {z.k ? (
        <TouchableOpacity onPress={() => setGanz((x) => !x)} accessibilityRole="button" testID="zahlung-token">
          <Text style={S.muted} numberOfLines={ganz ? undefined : 1}>{`${t('geld.token')} ${z.k}`}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const S = StyleSheet.create({
  card: { backgroundColor: theme.card, borderRadius: theme.radius, padding: 20, marginTop: 16, borderWidth: 1, borderColor: theme.border },
  hinweis: { backgroundColor: goldTint, borderColor: goldTintBorder },
  kasten: { borderRadius: theme.radiusSm, borderWidth: 1, padding: 14, marginTop: 14 },
  betrag: { color: theme.text, fontSize: 24, fontWeight: '800' },
  stand: { color: theme.text, fontSize: 15, fontWeight: '600', marginTop: 12, marginBottom: 4 },
  body: { color: theme.text, fontSize: 14, lineHeight: 20 },
  muted: { color: theme.muted, fontSize: 12, lineHeight: 17, marginTop: 4 },
  btn: { marginTop: 14, backgroundColor: theme.accent, borderRadius: theme.radiusPill, padding: 14, alignItems: 'center' },
  btnZweit: { marginTop: 14, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusPill, padding: 12, alignItems: 'center' },
  aus: { opacity: 0.6 },
  btnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  btnZweitText: { color: theme.text, fontSize: 13, fontWeight: '600' },
  fehler: { color: '#ff6b6b', fontSize: 13 },
});
