import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StatusBar, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import * as Clipboard from 'expo-clipboard';
import QRCode from 'react-native-qrcode-svg';
import { useQuantengeld } from '@/contexts/QuantengeldContext';
import { useWallet } from '@/contexts/WalletContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { formatBalance, formatWeiToAEQ, shortWallet } from '@/lib/format';
import { getWirtschaftKonto, getWirtschaftRegeln, postFaucet } from '@/lib/api';
import { anteilProzent, leseRegeln, nettoMonat, zweiStellen, type WirtschaftRegeln } from '@/lib/fairerAnteil';
import { betragText, freierRest, gebuehrFuer, hoechstbetrag, imGleichgewicht, type WirtschaftKonto } from '@/lib/ueberweisung';
import { leseZahlungsziel } from '@/lib/zahlungslink';
import { leseQr as leseBuergschaftsQr } from '@/lib/altersbuergschaft';
import { aufgabeAusLink } from '@/lib/anmelden';
import { tresorAdresseGelesen, tresorStand, type TresorStand } from '@/lib/tresor';
import { pruefeSenden, SENDE_FEHLER_TEXT, tresorFehler } from '@/lib/tresorSenden';
import { empfangsAdresse, gesamt, sendeQuelle, tokenFachLaden, tokenTeil, wert, type TokenFach, type TresorFach } from '@/lib/walletFaecher';
import { standardUmgebung, zustandAnzeigen } from '@/lib/quantenSInhaberin';
import { WALLET_MELDUNG_MAX, fehlerMeldung } from '@/lib/quantenS';
import { fehlerAngabe, fehlerText } from '@/lib/quantenSFehlerText';
import { holeQuantenWStand } from '@/lib/quantenW';
import { fetchMitFrist, FRIST_MS } from '@/lib/frist';
import { useTresorSenden } from '@/hooks/use-tresor-senden';
import { useZahlung } from '@/hooks/use-zahlung';
import { QrScanner } from '@/components/QrScanner';
import { Kasse } from '@/components/Kasse';
import { Verlauf } from '@/components/Verlauf';
import { zahlungKurz } from '@/components/ZahlungKarte';
import { withTimeout } from '@/lib/signer';
import { theme, redTintBorder, goldTint, goldTintBorder, purpleTint, purpleTintBorder } from '@/constants/aequitas-theme';

// FIX (Monster Audit follow-up, 2026-07-12, P1): matches trade.tsx's own
// SIGN_TIMEOUT_MS/withTimeout usage — see lib/signer.ts's comment for why a
// WalletConnect signing call needs a timeout at all. Here it covers the faucet.
const SIGN_TIMEOUT_MS = 60_000;

export default function Wallet() {
  const { address, mode, balance, signer, refreshBalance, disconnectWallet, verbindungSteht } = useWallet();
  const { t, lang } = useLanguage();
  const { stand: geld, entsperren } = useQuantengeld();
  const { zahlung: eintrag, fehler: leseFehler, neuLesen } = useZahlung();
  const [entsperrFehler, setEntsperrFehler] = useState('');
  // Adresse, Senden aus dem Tresor und die Seiten fuer Fachleute; bezahlt wird mit Quantengeld (app/bezahlen.tsx).
  const [erweitert, setErweitert] = useState(false);
  const [showReceive, setShowReceive] = useState(false);
  const [kasseFehler, setKasseFehler] = useState('');
  const [sendTo, setSendTo] = useState('');
  const [sendAmount, setSendAmount] = useState('');
  const [sendBusy, setSendBusy] = useState(false);
  const [sendStatus, setSendStatus] = useState('');
  const [faucetBusy, setFaucetBusy] = useState(false);
  const [faucetStatus, setFaucetStatus] = useState('');
  const [scannerOffen, setScannerOffen] = useState(false);
  // Das Trennen einer fremden Wallet kann ohne Netz bis zu 10 s dauern.
  const [trennt, setTrennt] = useState(false);
  const [konto, setKonto] = useState<WirtschaftKonto | null>(null);
  const [regeln, setRegeln] = useState<WirtschaftRegeln | null>(null);
  // Fach Konto (Tresor): was der Tab fuer die Wallet fuer gelesen hat. Gehoert
  // es zu einer anderen Wallet (nach einem Wechsel), gilt es als 'laedt', bis
  // es fuer diese gelesen ist; bis dahin sendet und empfaengt der Tab nicht
  // (lib/walletFaecher.ts). WalletConnect hat keinen Tresor.
  const [fach, setFach] = useState<{ fuer: string; tresor: TresorFach; stand: TresorStand | null; konto: WirtschaftKonto | null } | null>(null);
  const [neuLaden, setNeuLaden] = useState(0);
  const ladeNr = useRef(0);
  // Fach Token: der Quanten-Token dieser App; nur die zuletzt begonnene Ladung zaehlt.
  const [token, setToken] = useState<TokenFach>({ art: 'laedt' });
  const tokenNr = useRef(0);
  // Ein Senden zur Zeit: Ein zweites Bestaetigen (etwa im zweiten Dialog nach
  // doppeltem Tippen) tut nichts, solange eines laeuft.
  const sendet = useRef(false);
  // Senden aus dem Tresor mit Frist und Schutz vor doppeltem Zahlen (hooks/use-tresor-senden.ts).
  const { senden } = useTresorSenden();
  const fuer = mode === 'local' && address ? address.toLowerCase() : '';
  const gelesen = fach && fach.fuer === fuer ? fach : null;
  const tresor: TresorFach = mode !== 'local' ? { art: 'keiner' } : gelesen ? gelesen.tresor : { art: 'laedt' };
  const tresorSt = gelesen ? gelesen.stand : null;
  const tresorKonto = gelesen ? gelesen.konto : null;

  // Tresor-Adresse aus dem Speicher, Stand und Kontoauskunft vom Knoten. Nur
  // die zuletzt begonnene Ladung zaehlt. Ist der Speicher nicht lesbar oder
  // antwortet er nicht binnen FRIST_MS, ist offen, ob es einen Tresor gibt
  // ('unlesbar'), nie 'keiner'. Kommt die Antwort danach doch noch, gilt sie,
  // solange keine neuere Ladung begonnen hat.
  const ladeTresor = useCallback(async () => {
    const nr = ++ladeNr.current;
    if (!fuer) return;
    const zeige = async (neu: TresorFach) => {
      const [stand, kt] = neu.art === 'da' ? await Promise.all([tresorStand(neu.adresse), getWirtschaftKonto(neu.adresse).catch(() => null)]) : [null, null];
      if (nr === ladeNr.current) setFach({ fuer, tresor: neu, stand, konto: kt });
    };
    const lesen = tresorAdresseGelesen(fuer).then(
      (a): TresorFach => (a ? { art: 'da', adresse: a } : { art: 'keiner' }),
      (): TresorFach => ({ art: 'unlesbar' }),
    );
    const neu = await withTimeout(lesen, FRIST_MS, 'frist').catch(() => null);
    await zeige(neu ?? { art: 'unlesbar' });
    if (!neu) await zeige(await lesen);
  }, [fuer]);
  // Der Quanten-Token gehoert dem Geraet, nicht der Wallet (lib/walletFaecher.ts).
  // Ist der Zustand im Geraet nicht lesbar oder antwortet das Lesen nicht
  // binnen FRIST_MS, ist offen, ob es einen Token gibt ('unlesbar'). Den Wert
  // fragt die App die Kette, ebenfalls hoechstens FRIST_MS lang; ohne Antwort
  // ist er unbekannt. Eine spaetere Antwort zaehlt nicht mehr.
  const ladeToken = useCallback(async () => {
    const nr = ++tokenNr.current;
    const neu = await tokenFachLaden(
      () => withTimeout(zustandAnzeigen(standardUmgebung()), FRIST_MS, 'frist'),
      (k) => withTimeout(holeQuantenWStand(k, (u, i) => fetchMitFrist(String(u), i ?? {})), FRIST_MS, 'frist'),
    );
    if (nr === tokenNr.current) setToken(neu);
  }, []);
  // Geladen wird beim Oeffnen des Tabs (etwa zurueck vom Einrichten des
  // Tresors), nach einem Wechsel der Wallet, wenn sich das Guthaben aendert
  // und nach einem Senden; vor dem ersten Oeffnen nicht.
  useFocusEffect(
    useCallback(() => {
      setNeuLaden((n) => n + 1);
      neuLesen(); // Auf der Seite „Bezahlen“ hat die Person die Zahlung vielleicht gerade beendet.
    }, [neuLesen]),
  );
  useEffect(() => {
    if (neuLaden > 0) {
      void ladeTresor();
      void ladeToken();
    }
  }, [ladeTresor, ladeToken, neuLaden, balance?.balance]);

  // Wirtschaftsregeln dieses Kontos (gebuehrenfreier Monatsrest,
  // Umlaufabgabe). Faellt die Auskunft aus, rechnet die App mit der vollen
  // Gebuehr -- siehe lib/ueberweisung.ts.
  const ladeKonto = useCallback(async () => {
    if (!address) return;
    try {
      setKonto(await getWirtschaftKonto(address));
    } catch {
      setKonto(null);
    }
  }, [address]);
  useEffect(() => {
    ladeKonto();
  }, [ladeKonto, balance?.balance]);
  // Fairer Anteil und Grundeinkommen der letzten 30 Tage (nur Anzeige).
  useEffect(() => {
    let weg = false;
    getWirtschaftRegeln().then(
      (d) => { if (!weg) setRegeln(leseRegeln(d)); },
      () => { if (!weg) setRegeln(null); },
    );
    return () => { weg = true; };
  }, []);

  // Die Faecher (lib/walletFaecher.ts). Guthaben im Tresor: undefined ohne
  // Tresor, null, solange es unbekannt oder offen ist, ob es ihn gibt.
  const quelle = sendeQuelle(mode, tresor);
  const altGuthaben = wert(balance?.balance);
  const tresorGuthaben = tresor.art === 'keiner' ? undefined : tresorSt ? tresorSt.guthaben : null;
  const tokenGuthaben = tokenTeil(token);
  const summe = gesamt([altGuthaben, tresorGuthaben, tokenGuthaben]);
  const empfang = empfangsAdresse(mode, address, tresor, konto?.art, tresorKonto?.art);
  // Das Menschsein liegt auf der alten Adresse oder, nach dem Umzug, im Tresor.
  const mensch = tresorKonto?.art === 'mensch' ? tresorKonto : konto;
  // Ohne Quelle gibt es weder Hoechstbetrag noch Gebuehr und Summe: Aus der
  // alten Adresse sendet der Tab nicht, also rechnet er auch nicht mit ihr.
  const quellKonto = quelle === 'tresor' ? tresorKonto : null;
  const quellGuthaben = quelle === 'tresor' && tresorSt ? tresorSt.guthaben : null;
  // Aus dem Tresor nimmt die Kette erst ab stand.ab an (wie app/tresor.tsx).
  const tresorAb = tresorSt?.ab ?? 0;
  const tresorInaktiv = quelle === 'tresor' && tresorSt !== null && !(tresorAb > 0 && tresorAb <= Date.now() / 1000);
  const ohneQuelle = quelle === 'keine' || tresorInaktiv;
  // Quantengeld: worauf der Lauf im Hintergrund wartet. Dass Zahlungen nur bei offener
  // Wallet ankommen, steht nur da, wo welche ankommen koennen (Mensch auf dieser Adresse).
  const eigene = mode === 'local' && address ? address.toLowerCase() : null;
  // Liess sich der Eintrag noch nie lesen, steht der Grund da; sonst gilt der letzte.
  const zahlung = eigene && eintrag === undefined && leseFehler ? t('geld.fehler', { grund: fehlerText(t, leseFehler) }) : zahlungKurz(t, eintrag, geld, eigene);
  // Die Zahlung einer anderen Wallet geht auch entsperrt nicht weiter.
  const fremd = !!eintrag && eintrag !== 'unlesbar' && eintrag.ausgeber !== eigene;
  const gesperrt = geld.gesperrt.zahlung && !fremd
    ? ('geld.gesperrtZahlung' as const)
    : geld.gesperrt.empfang && (konto?.art === 'mensch' || geld.offen.length > 0)
      ? ('geld.gesperrtEmpfang' as const)
      : null;
  const prozent = summe !== null ? anteilProzent(summe, regeln) : null;
  const netto = nettoMonat(regeln, mensch);
  const betragZahl = Number(String(sendAmount).replace(',', '.'));
  const betragGueltig = Number.isFinite(betragZahl) && betragZahl > 0;
  const gebuehr = betragGueltig ? gebuehrFuer(betragZahl, quellKonto) : 0;
  const frei = freierRest(mensch);
  const gg = imGleichgewicht(mensch) || imGleichgewicht(quellKonto);
  const zuWenig = betragGueltig && quellGuthaben !== null && betragZahl + gebuehr > quellGuthaben + 1e-9;

  // Ein Nein der Person braucht keinen Satz. Antwortet das Geraet nicht, steht da, was hilft.
  const entsperrenJetzt = () => {
    setEntsperrFehler('');
    entsperren().catch((e) => {
      const f = fehlerAngabe(e);
      if (f.art === 'geraet') setEntsperrFehler(t('geld.fehler', { grund: fehlerText(t, f) }));
    });
  };

  function onScan(data: string) {
    setScannerOffen(false);
    // Altersbuergschaft (lib/altersbuergschaft.ts): kein Zahlungsziel.
    const buergschaft = leseBuergschaftsQr(data);
    if (buergschaft) {
      router.push({ pathname: '/alter-buergen', params: buergschaft });
      return;
    }
    // Mit Aequitas anmelden (lib/anmelden.ts): erst pruefen, dann die Seite.
    if (typeof data === 'string' && data.startsWith('aequitasapp://anmelden?')) {
      const a = aufgabeAusLink(data, Math.floor(Date.now() / 1000));
      if (!a) {
        setSendStatus('✗ ' + t('anmelden.ungueltig'));
        return;
      }
      router.push({ pathname: '/anmelden', params: { ursprung: a.ursprung, nonce: a.nonce, bis: String(a.bis), rueckweg: a.rueckweg } });
      return;
    }
    const ziel = leseZahlungsziel(data);
    if (!ziel) {
      setSendStatus('✗ ' + t('wallet.scanInvalid'));
      return;
    }
    if (ziel.fremdeKette) {
      setSendStatus('✗ ' + t('wallet.scanOtherChain'));
      return;
    }
    if (mode === 'walletconnect') {
      setSendStatus('✗ ' + t('wallet.wcHinweis'));
      return;
    }
    setSendTo(ziel.adresse);
    if (ziel.betrag) setSendAmount(ziel.betrag);
    setSendStatus('');
  }

  function setzeMaximum() {
    const max = hoechstbetrag(quellGuthaben ?? 0, quellKonto);
    setSendAmount(max > 0 ? String(max) : '');
  }

  async function copyAddress() {
    if (!empfang) return;
    await Clipboard.setStringAsync(empfang);
    Alert.alert(t('common.copied'), t('wallet.addressCopiedMsg'));
  }

  // Senden aus dem Konto (Tresor): erst pruefen (lib/tresorSenden.ts), dann
  // bestaetigen lassen, dann mit dem ML-DSA-Schluessel unterschreiben.
  function doSendTresor() {
    if (tresor.art !== 'da' || tresorInaktiv || sendet.current) return;
    const von = tresor.adresse;
    const p = pruefeSenden({ an: sendTo, betrag: sendAmount, eigene: [address, von], guthaben: tresorSt ? tresorSt.guthaben : null, konto: tresorKonto });
    if (!p.ok) {
      setSendStatus('✗ ' + t(SENDE_FEHLER_TEXT[p.fehler]));
      return;
    }
    Alert.alert(
      t('wallet.confirmSendTitle'),
      t('wallet.confirmSendDetail', { amount: formatWeiToAEQ(p.wei, 18), fee: betragText(p.gebuehr), total: betragText(p.betrag + p.gebuehr), address: p.an }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('tresor.sendenKnopf'), onPress: () => void sendeTresor(p.an, p.wei, von) },
      ]
    );
  }

  async function sendeTresor(ziel: string, wei: bigint, von: string) {
    if (sendet.current) return;
    sendet.current = true;
    setSendBusy(true);
    setSendStatus(t('wallet.sendingTx'));
    try {
      await senden(ziel, wei, von, (r) => {
        if (r === 'unklar') {
          // Eingereicht sein kann die Ueberweisung trotzdem.
          setSendStatus('✗ ' + t('wallet.unklar'));
        } else if (r.ok) {
          setSendStatus(r.txHash ? t('wallet.sentTx') + r.txHash.slice(0, 12) + '…' : t('tresor.fertig'));
          setSendTo('');
          setSendAmount('');
          setTimeout(() => {
            refreshBalance();
            setNeuLaden((n) => n + 1);
          }, 3000);
        } else {
          const f = tresorFehler(r);
          setSendStatus('✗ ' + t(f.key, f.grund !== undefined ? { grund: f.grund } : undefined));
          // Ein frueheres Senden ist oder kann gebucht sein: Guthaben neu laden.
          if (r.meldung === 'offen_gebucht' || r.meldung === 'offen_unklar') setNeuLaden((n) => n + 1);
        }
      });
    } finally {
      sendet.current = false;
      setSendBusy(false);
    }
  }

  async function doFaucet() {
    if (!signer || !address) return;
    setFaucetBusy(true);
    setFaucetStatus(t('wallet.faucetRequesting'));
    try {
      const ts = Math.floor(Date.now() / 1000);
      const msg = 'Aequitas tUSD Faucet Claim: ' + address.toLowerCase() + ' ts:' + ts;
      const sig = await withTimeout(signer.signMessage(msg), SIGN_TIMEOUT_MS, t('trade.signTimeout'));
      const d = await postFaucet({ wallet: address, timestamp: ts, signature: sig });
      if (!d.success) throw new Error(d.message || t('wallet.faucetFailed'));
      setFaucetStatus(t('wallet.faucetSent'));
      setTimeout(refreshBalance, 2000);
    } catch (e: any) {
      setFaucetStatus('✗ ' + (fehlerMeldung(e, WALLET_MELDUNG_MAX) || t('wallet.faucetError')));
    } finally {
      setFaucetBusy(false);
    }
  }

  function confirmDisconnect() {
    Alert.alert(
      mode === 'local' ? t('wallet.removeWalletTitle') : t('wallet.disconnectTitle'),
      mode === 'local' ? t('wallet.removeWalletDesc') : t('wallet.disconnectDesc'),
      [
        { text: t('wallet.cancel'), style: 'cancel' },
        {
          text: mode === 'local' ? t('wallet.remove') : t('wallet.disconnect'),
          style: 'destructive',
          onPress: async () => {
            const wasWalletConnect = mode === 'walletconnect';
            setTrennt(true);
            try {
              await disconnectWallet();
            } catch {
              // Gescheitert; der Kontext hat seinen Zustand nicht geaendert.
              // Eine lokale Wallet bleibt angezeigt. Seed, Merker und gemerkte
              // Adresse des Tresors oder ihr Schluessel koennen dann schon
              // geloescht sein (disconnectWallet loescht erst den Tresor,
              // deleteWallet dann zuerst den Schluessel); ein neuer Versuch
              // loescht den Rest. Bei WalletConnect bleibt die Verbindung
              // angezeigt, solange die Sitzung besteht. Ist sie schon
              // getrennt, wechselt der Kontext die Ansicht selbst, und die
              // uebrigen Schluessel von WalletConnect und AppKit loescht
              // openWalletConnect vor der naechsten Verbindung.
              Alert.alert(
                mode === 'local' ? t('wallet.removeWalletTitle') : t('wallet.disconnectTitle'),
                t('common.failedTryAgain'),
              );
              return;
            } finally {
              setTrennt(false);
            }
            // A wedged WalletConnect session can leave stale listeners alive
            // in the current JS process even after its keys are removed from
            // storage (see resetWalletConnectStorage's comment) — only a fresh
            // process guarantees a clean SignClient instance for the next
            // connection.
            if (wasWalletConnect) {
              Alert.alert(t('wallet.resetTitle'), t('wallet.resetDesc'));
            }
          },
        },
      ]
    );
  }

  return (
    <SafeAreaView style={S.safe} edges={['top']}>
      <StatusBar barStyle="light-content" backgroundColor={theme.bg} />
      <ScrollView contentContainerStyle={S.content} showsVerticalScrollIndicator={false}>
        <View style={S.header}>
          <Text style={S.title}>{t('wallet.title')}</Text>
          <TouchableOpacity onPress={copyAddress} style={S.addressRow} activeOpacity={0.7}>
            <Text style={S.address}>{shortWallet(empfang)}</Text>
            <Text style={S.copyHint}>{t('wallet.copyHint')}</Text>
          </TouchableOpacity>
        </View>

        <View style={S.balanceCard}>
          <Text style={S.balanceLabel}>AEQ</Text>
          <Text style={S.balanceValue} testID="wallet-summe">{summe === null ? '—' : formatBalance(summe)}</Text>
          {/* Die Faecher, sobald es einen Tresor gibt oder das Fach Token fertig geladen ist und zaehlt
              (mit Wert oder offen, auch wenn der Zustand nicht lesbar ist). Sonst steht nur die Summe da,
              auch offen („—“): wenn der Tresor fehlt, laedt oder nicht lesbar ist und das Fach Token laedt
              oder nicht zaehlt. */}
          {tresor.art === 'da' || (tokenGuthaben !== undefined && token.art !== 'laedt') ? (
            <View style={S.faecher}>
              {[
                ...(tresor.art === 'da' ? [[t('wallet.fachKonto'), tresorGuthaben] as const] : []),
                ...(tokenGuthaben !== undefined && token.art !== 'laedt' ? [[t('wallet.fachToken'), tokenGuthaben] as const] : []),
                [t('wallet.fachAlt'), altGuthaben] as const,
              ].map(([name, v]) => (
                <View key={name} style={S.row}>
                  <Text style={S.rowLabel}>{name}</Text>
                  <Text style={S.rowValue}>{v === null || v === undefined ? '—' : formatBalance(v) + ' AEQ'}</Text>
                </View>
              ))}
            </View>
          ) : null}
          {prozent !== null && regeln ? (
            <Text style={S.fairAnteil}>
              {t('wallet.fairAnteil', { p: String(prozent), fair: betragText(regeln.fairerAnteil) })}
            </Text>
          ) : null}
          {netto ? (
            <Text style={S.fairNetto}>
              {t(netto.netto >= 0 ? 'wallet.nettoPlus' : 'wallet.nettoMinus', {
                netto: zweiStellen(Math.abs(netto.netto)),
                ge: zweiStellen(netto.grundeinkommen),
                abgabe: zweiStellen(netto.abgabe),
              })}
            </Text>
          ) : null}
          <View style={S.divider} />
          <Text style={S.balanceLabel}>tUSD</Text>
          <Text style={S.balanceValueSmall}>{formatBalance(balance?.tusd_balance)}</Text>
          {(mensch?.abgabe_pro_monat_bei_diesem_stand ?? 0) > 0 && (
            <View style={S.demurrageWarn}>
              <Text style={S.demurrageText}>
                {t(gg ? 'wallet.levyNoticeGG' : 'wallet.levyNotice', { levy: betragText(mensch?.abgabe_pro_monat_bei_diesem_stand ?? 0) })}
              </Text>
            </View>
          )}
        </View>

        {/* Quantengeld: bezahlen und empfangen. Was laeuft, macht der Lauf im Hintergrund; hier steht, worauf er wartet. */}
        <View style={S.actionsRow}>
          <TouchableOpacity style={S.haelfte} onPress={() => router.push('/bezahlen')} activeOpacity={0.85} accessibilityRole="button" testID="wallet-bezahlen">
            <LinearGradient colors={theme.buttonGradient} start={theme.gradientAngle.start} end={theme.gradientAngle.end} style={S.btnPrimary}>
              <Text style={S.btnPrimaryText}>{t('geld.bezahlenTitel')}</Text>
            </LinearGradient>
          </TouchableOpacity>
          <TouchableOpacity style={S.haelfte} onPress={() => router.push('/empfangen')} activeOpacity={0.85} accessibilityRole="button" testID="wallet-empfangen">
            <LinearGradient colors={theme.buttonGradient} start={theme.gradientAngle.start} end={theme.gradientAngle.end} style={S.btnPrimary}>
              <Text style={S.btnPrimaryText}>{t('geld.empfangenTitel')}</Text>
            </LinearGradient>
          </TouchableOpacity>
        </View>
        {mode === 'walletconnect' ? (
          <View style={[S.card, S.hinweisKarte]} testID="wallet-fremd">
            <Text style={[S.hinweisText, S.abstandUnten]}>{t('wallet.wcHinweis')}</Text>
            <TouchableOpacity style={S.fachKnopf} onPress={() => router.push('/wallet-holen')} activeOpacity={0.85} accessibilityRole="button" testID="wallet-holen-oeffnen">
              <Text style={S.einstiegText}>{t('wallet.holenKnopf')}</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        {mode === 'local' && verbindungSteht ? (
          <View style={[S.card, S.hinweisKarte]} testID="wallet-verbindung-offen">
            <Text style={[S.hinweisText, S.abstandUnten]}>{t('wallet.holenOffen')}</Text>
            <TouchableOpacity style={S.fachKnopf} onPress={() => router.push('/wallet-holen')} activeOpacity={0.85} accessibilityRole="button" testID="wallet-verbindung-trennen">
              <Text style={S.einstiegText}>{t('wallet.disconnect')}</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        {zahlung ? (
          <TouchableOpacity style={S.card} onPress={() => router.push('/bezahlen')} activeOpacity={0.85} testID="wallet-zahlung">
            <Text style={S.cardTitle}>{t('geld.bezahlenTitel').toLocaleUpperCase(lang)}</Text>
            <Text style={S.fachText}>{zahlung}</Text>
          </TouchableOpacity>
        ) : null}
        {geld.offen.length > 0 ? (
          <TouchableOpacity style={S.card} onPress={() => router.push('/empfangen')} activeOpacity={0.85} testID="wallet-eingang">
            <Text style={S.cardTitle}>{t('geld.empfangenTitel').toLocaleUpperCase(lang)}</Text>
            <Text style={S.fachText}>{t('geld.ePruefen')}</Text>
          </TouchableOpacity>
        ) : null}
        {gesperrt ? (
          <View style={[S.card, S.hinweisKarte]} testID="wallet-gesperrt">
            <Text style={[S.hinweisText, S.abstandUnten]}>{t(gesperrt)}</Text>
            <TouchableOpacity style={S.fachKnopf} onPress={entsperrenJetzt} activeOpacity={0.85} accessibilityRole="button" testID="wallet-entsperren">
              <Text style={S.einstiegText}>{t('geld.entsperren')}</Text>
            </TouchableOpacity>
            {entsperrFehler ? <Text style={[S.hinweisText, S.abstandOben]} testID="wallet-entsperren-fehler">{entsperrFehler}</Text> : null}
          </View>
        ) : null}

        {/* Fach Konto (Tresor): einrichten oder neu einrichten (app/tresor.tsx), Grenze bis zum Umzug des Menschseins, Rest der alten Adresse. */}
        {mode === 'local' && (tresor.art === 'keiner' || tresor.art === 'unlesbar') ? (
          <View style={[S.card, S.hinweisKarte]} testID={'konto-' + tresor.art}>
            <Text style={[S.hinweisText, S.abstandUnten]}>{t(tresor.art === 'keiner' ? 'wallet.kontoEinrichten' : 'wallet.kontoUnlesbar')}</Text>
            <TouchableOpacity style={S.fachKnopf} onPress={() => router.push('/tresor')} activeOpacity={0.85}>
              <Text style={S.einstiegText}>{t('tresor.einrichtenKnopf')}</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        {tresor.art === 'da' && tresorKonto?.aktiv && tresorKonto.art === 'frei' ? (
          <View style={[S.card, S.hinweisKarte]}>
            <Text style={[S.hinweisText, konto?.art === 'mensch' && S.abstandUnten]}>
              {konto?.art === 'mensch' ? t('tresor.menschText') : t('wallet.freeAddressNote', { limit: betragText(tresorKonto.grenze ?? 250) })}
            </Text>
            {konto?.art === 'mensch' ? (
              <TouchableOpacity style={S.fachKnopf} onPress={() => router.push('/tresor')} activeOpacity={0.85}>
                <Text style={S.einstiegText}>{t('tresor.menschKnopf')}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}
        {tresor.art === 'da' && (altGuthaben ?? 0) > 0 ? (
          <View style={S.card}>
            <Text style={[S.fachText, S.abstandUnten]}>{t('wallet.altInTresor', { betrag: formatBalance(altGuthaben) })}</Text>
            <TouchableOpacity style={S.fachKnopf} onPress={() => router.push('/tresor')} activeOpacity={0.85}>
              <Text style={S.einstiegText}>{t('tresor.einzahlen')}</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {mensch?.aktiv && mensch.art === 'mensch' && (
          <View style={S.card}>
            <Text style={S.cardTitle}>{t('wallet.monthTitle')}</Text>
            {!gg && (
              <View style={S.row}>
                <Text style={S.rowLabel}>{t('wallet.monthFeeFree')}</Text>
                <Text style={S.rowValue}>{betragText(frei)} AEQ</Text>
              </View>
            )}
            <View style={S.row}>
              <Text style={S.rowLabel}>{t('wallet.monthLevy')}</Text>
              <Text style={S.rowValue}>{betragText(mensch.abgabe_pro_monat_bei_diesem_stand ?? 0)} AEQ</Text>
            </View>
            <Text style={S.monthNote}>{t(gg ? 'wallet.monthNoteGG' : 'wallet.monthNote')}</Text>
          </View>
        )}
        {tresor.art !== 'da' && konto?.aktiv && konto.art === 'frei' && (
          <View style={[S.card, S.hinweisKarte]}>
            <Text style={S.hinweisText}>{t('wallet.freeAddressNote', { limit: betragText(konto.grenze ?? 250) })}</Text>
          </View>
        )}

        {tresor.art === 'da' ? (
          <Verlauf address={tresor.adresse} neuLaden={tresorSt?.guthaben} titel={t('history.title') + ' · ' + t('wallet.fachKonto').toLocaleUpperCase(lang)} />
        ) : null}
        {address ? (
          <Verlauf address={address} neuLaden={balance?.balance} titel={tresor.art === 'da' ? t('history.title') + ' · ' + t('wallet.fachAlt').toLocaleUpperCase(lang) : undefined} />
        ) : null}

        {/* Unternehmen: Verzeichnis fuer alle, eigenes Unternehmen fuer Laeden (app/verzeichnis.tsx, app/unternehmen.tsx). */}
        <View style={S.einstiege}>
          <TouchableOpacity style={S.einstieg} onPress={() => router.push('/verzeichnis')} activeOpacity={0.85}>
            <Text style={S.einstiegText}>{t('verzeichnis.einstieg')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={S.einstieg} onPress={() => router.push('/unternehmen')} activeOpacity={0.85}>
            <Text style={S.einstiegText}>{t('firma.einstieg')}</Text>
          </TouchableOpacity>
          {/* Mitbestimmung Stufe 1 (app/mitbestimmung.tsx): Meinungsbild, eine Stimme je Mensch. */}
          <TouchableOpacity style={S.einstieg} onPress={() => router.push('/mitbestimmung')} activeOpacity={0.85} testID="einstieg-mitbestimmung">
            <Text style={S.einstiegText}>{t('mitbestimmung.einstieg')}</Text>
          </TouchableOpacity>
        </View>

        <TouchableOpacity
          style={S.erweitert}
          onPress={() => setErweitert((v) => !v)}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityState={{ expanded: erweitert }}
          testID="wallet-erweitert"
        >
          <Text style={S.actionBtnText}>{(erweitert ? '▾ ' : '▸ ') + t('wallet.erweitert')}</Text>
        </TouchableOpacity>
        {erweitert ? (
          <>
            <View style={[S.actionsRow, S.abstandOben]}>
              <TouchableOpacity style={S.actionBtn} onPress={() => setShowReceive((v) => !v)} activeOpacity={0.8} testID="wallet-adresse">
                <Text style={S.actionBtnText}>{t('wallet.yourAddress')}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={S.actionBtn} onPress={doFaucet} disabled={faucetBusy} activeOpacity={0.8}>
                {faucetBusy ? <ActivityIndicator color={theme.purple} /> : <Text style={S.actionBtnText}>{t('wallet.faucet')}</Text>}
              </TouchableOpacity>
            </View>
            {faucetStatus ? <Text style={S.statusText}>{faucetStatus}</Text> : null}

            {/* Die eigene Adresse, fuer Ueberweisungen aus einem Tresor: ins Konto (Tresor), ausser das Menschsein liegt noch auf der alten Adresse (empfangsAdresse). */}
            {showReceive && empfang && (
              <View style={S.card}>
                <Text style={S.cardTitle}>{t('wallet.yourAddress')}</Text>
                <View style={S.qrWrap}>
                  <QRCode value={empfang} size={180} backgroundColor={theme.card} color={theme.text} />
                </View>
                <Text style={S.fullAddress} testID="empfangsadresse">{empfang}</Text>
              </View>
            )}
            {/* Betrag anfordern (Kasse) auch auf dem eigenen Konto -- fuer den Pilotladen ohne Unternehmenskonto. */}
            {showReceive && empfang && <Kasse adresse={empfang} setFehler={setKasseFehler} />}
            {showReceive && kasseFehler ? <Text style={S.statusText}>{'✗ ' + kasseFehler}</Text> : null}

            {/* Senden aus dem Konto (Tresor), quantensicher unterschrieben; die klassische Ueberweisung gibt es nicht mehr (sendeQuelle). */}
            {mode === 'walletconnect' ? (
              <View style={S.card}>
                <TouchableOpacity style={S.fachKnopf} onPress={() => setScannerOffen(true)} activeOpacity={0.85} testID="wallet-scannen">
                  <Text style={S.einstiegText}>{t('geld.scannen')}</Text>
                </TouchableOpacity>
                {sendStatus ? <Text style={S.statusText}>{sendStatus}</Text> : null}
              </View>
            ) : (
              <View style={S.card}>
                <Text style={S.cardTitle}>{t('tresor.senden').toLocaleUpperCase(lang)}</Text>
                {quelle === 'keine' && tresor.art !== 'laedt' ? (
                  <Text style={[S.fachText, S.abstandUnten]}>{t('wallet.sendenErstKonto')}</Text>
                ) : null}
                {tresorInaktiv ? (
                  <Text style={[S.fachText, S.abstandUnten]}>{t('tresor.inaktiv', { datum: tresorAb ? new Date(tresorAb * 1000).toLocaleString() : '—' })}</Text>
                ) : null}
                <View style={S.inputRow}>
                  <TextInput
                    style={[S.input, S.inputFlex]}
                    placeholder={t('wallet.recipientPlaceholder')}
                    placeholderTextColor={theme.muted}
                    value={sendTo}
                    onChangeText={setSendTo}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  <TouchableOpacity style={S.sideBtn} onPress={() => setScannerOffen(true)} activeOpacity={0.8} accessibilityLabel={t('wallet.scanTitle')}>
                    <Text style={S.sideBtnText}>{t('wallet.scanBtn')}</Text>
                  </TouchableOpacity>
                </View>
                <View style={S.inputRow}>
                  <TextInput
                    style={[S.input, S.inputFlex]}
                    placeholder={t('wallet.amountPlaceholder')}
                    placeholderTextColor={theme.muted}
                    value={sendAmount}
                    onChangeText={setSendAmount}
                    keyboardType="decimal-pad"
                  />
                  {quelle !== 'keine' ? (
                    <TouchableOpacity style={S.sideBtn} onPress={setzeMaximum} activeOpacity={0.8} testID="wallet-alles">
                      <Text style={S.sideBtnText}>{t('wallet.maxBtn')}</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
                {betragGueltig && quelle !== 'keine' && (
                  <View style={S.feeBox} testID="wallet-gebuehr">
                    <View style={S.row}>
                      <Text style={S.rowLabel}>{t('wallet.feeLabel')}</Text>
                      <Text style={S.rowValue}>{gebuehr > 0 ? betragText(gebuehr) + ' AEQ' : t('wallet.feeFree')}</Text>
                    </View>
                    <View style={S.row}>
                      <Text style={S.rowLabel}>{t('wallet.totalLabel')}</Text>
                      <Text style={[S.rowValue, zuWenig && { color: theme.red }]}>{betragText(betragZahl + gebuehr)} AEQ</Text>
                    </View>
                    <Text style={S.monthNote}>{t(gg ? 'wallet.feeNoteGG' : 'wallet.feeNote')}</Text>
                  </View>
                )}
                {sendStatus ? <Text style={S.statusText}>{sendStatus}</Text> : null}
                <TouchableOpacity
                  onPress={doSendTresor}
                  disabled={sendBusy || zuWenig || ohneQuelle}
                  activeOpacity={0.85}
                  testID="wallet-senden"
                >
                  <LinearGradient colors={theme.buttonGradient} start={theme.gradientAngle.start} end={theme.gradientAngle.end} style={[S.btnPrimary, (sendBusy || zuWenig || ohneQuelle) && S.btnDisabled]}>
                    {sendBusy ? <ActivityIndicator color="#fff" /> : <Text style={S.btnPrimaryText}>{t('tresor.sendenKnopf')}</Text>}
                  </LinearGradient>
                </TouchableOpacity>
              </View>
            )}

            {/* Fach Token: der Quanten-Token dieser App (app/quanten-token.tsx). */}
            <View style={S.card} testID={'fach-token-' + token.art}>
              <Text style={S.cardTitle}>{t('wallet.fachToken').toLocaleUpperCase(lang)}</Text>
              <Text style={[S.fachText, S.abstandUnten]}>
                {token.art === 'token'
                  ? t('node.qtToken', { k: token.k.slice(0, 12) + '…' }) + ' ' + (token.wert === null ? '—' : formatBalance(token.wert) + ' AEQ')
                  : token.art === 'bestellt'
                    ? t('node.qtBestellt')
                    : token.art === 'unlesbar'
                      ? t('wallet.tokenUnlesbar')
                      : token.art === 'leer'
                        ? t('node.qtKeiner')
                        : '—'}
              </Text>
              <TouchableOpacity style={S.fachKnopf} onPress={() => router.push('/quanten-token')} activeOpacity={0.85}>
                <Text style={S.einstiegText}>{t('wallet.tokenOeffnen')}</Text>
              </TouchableOpacity>
            </View>

            <View style={S.einstiege}>
              {/* Quantensicherer Tresor (app/tresor.tsx): nur mit eigener Wallet in der App (Seed-Phrase). */}
              {mode === 'local' ? (
                <TouchableOpacity style={S.einstieg} onPress={() => router.push('/tresor')} activeOpacity={0.85} testID="einstieg-tresor">
                  <Text style={S.einstiegText}>{t('tresor.link')}</Text>
                </TouchableOpacity>
              ) : null}
              {/* Schluessel nicht mehr lesbar, etwa nach einer Aenderung der Biometrie (app/schluessel-wiederherstellen.tsx). */}
              {mode === 'local' ? (
                <TouchableOpacity
                  style={S.einstieg}
                  onPress={() => router.push('/schluessel-wiederherstellen')}
                  activeOpacity={0.85}
                  testID="einstieg-schluessel"
                >
                  <Text style={S.einstiegText}>{t('wallet.schluesselTitel')}</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </>
        ) : null}

        <TouchableOpacity
          style={[S.btnDanger, trennt && { opacity: 0.5 }]}
          onPress={confirmDisconnect}
          disabled={trennt}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityLabel={mode === 'local' ? t('wallet.removeWallet') : t('wallet.disconnect')}
          accessibilityState={{ disabled: trennt, busy: trennt }}
          testID="wallet-entfernen"
        >
          {trennt ? <ActivityIndicator color={theme.text} /> : <Text style={S.btnDangerText}>{mode === 'local' ? t('wallet.removeWallet') : t('wallet.disconnect')}</Text>}
        </TouchableOpacity>
      </ScrollView>
      <QrScanner visible={scannerOffen} onScanned={onScan} onClose={() => setScannerOffen(false)} />
    </SafeAreaView>
  );
}

const S = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.bg },
  content: { paddingBottom: 40 },
  header: { paddingTop: 12, paddingBottom: 16, paddingHorizontal: 20 },
  title: { fontSize: 22, fontWeight: '900', color: theme.text, letterSpacing: 2 },
  addressRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  address: { color: theme.teal, fontSize: 13, fontFamily: theme.fontMono },
  copyHint: { color: theme.muted, fontSize: 10, borderWidth: 1, borderColor: theme.border, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2 },

  balanceCard: { marginHorizontal: 20, backgroundColor: theme.card, borderRadius: theme.radius, padding: 24, borderWidth: 1, borderColor: theme.border, marginBottom: 16, alignItems: 'center' },
  balanceLabel: { color: theme.muted, fontSize: 11, letterSpacing: 2 },
  balanceValue: { color: theme.gold, fontSize: 38, fontWeight: '900', marginTop: 4 },
  fairAnteil: { color: theme.text, fontSize: 13, marginTop: 6, textAlign: 'center' },
  fairNetto: { color: theme.muted, fontSize: 12, marginTop: 4, textAlign: 'center' },
  balanceValueSmall: { color: theme.text, fontSize: 20, fontWeight: '700', marginTop: 4 },
  divider: { height: 1, backgroundColor: theme.border, width: '100%', marginVertical: 16 },
  demurrageWarn: { marginTop: 14, backgroundColor: 'rgba(245,165,36,0.06)', borderWidth: 1, borderColor: 'rgba(245,165,36,0.2)', borderRadius: 8, padding: 10 },
  demurrageText: { color: theme.gold, fontSize: 11, textAlign: 'center' },

  actionsRow: { flexDirection: 'row', gap: 10, paddingHorizontal: 20, marginBottom: 8 },
  haelfte: { flex: 1 },
  abstandOben: { marginTop: 16 },
  erweitert: { marginHorizontal: 20, marginTop: 20, padding: 12, alignItems: 'center' },
  actionBtn: { flex: 1, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSm, paddingVertical: 14, alignItems: 'center' },
  actionBtnText: { color: theme.text, fontSize: 12, letterSpacing: 1 },
  statusText: { color: theme.muted, fontSize: 11, textAlign: 'center', marginTop: 8, marginHorizontal: 20 },

  card: { marginHorizontal: 20, backgroundColor: theme.card, borderRadius: theme.radius, padding: 20, marginTop: 16, borderWidth: 1, borderColor: theme.border },
  cardTitle: { fontSize: 11, color: theme.muted, letterSpacing: 3, marginBottom: 14, fontWeight: '600' },
  qrWrap: { alignItems: 'center', backgroundColor: theme.card, padding: 12, borderRadius: 12, alignSelf: 'center' },
  fullAddress: { color: theme.muted, fontSize: 11, textAlign: 'center', marginTop: 14, fontFamily: theme.fontMono },

  input: { backgroundColor: theme.card2, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSm, padding: 14, color: theme.text, fontSize: 13, marginBottom: 10 },
  btnPrimary: { borderRadius: theme.radiusPill, padding: 16, alignItems: 'center', marginTop: 4 },
  btnPrimaryText: { color: '#fff', fontWeight: '700', fontSize: 14, letterSpacing: 0.8 },
  btnDisabled: { opacity: 0.45 },
  inputRow: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  inputFlex: { flex: 1 },
  sideBtn: { borderWidth: 1, borderColor: purpleTintBorder, backgroundColor: purpleTint, borderRadius: theme.radiusPill, paddingHorizontal: 14, height: 48, justifyContent: 'center' },
  sideBtnText: { color: theme.accent, fontSize: 12, fontWeight: '700' },
  feeBox: { backgroundColor: theme.card2, borderRadius: theme.radiusSm, padding: 12, marginBottom: 12, borderWidth: 1, borderColor: theme.border },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 4, gap: 12 },
  rowLabel: { color: theme.muted, fontSize: 13, flexShrink: 1 },
  rowValue: { color: theme.text, fontSize: 14, fontWeight: '700' },
  monthNote: { color: theme.muted, fontSize: 12, marginTop: 8, lineHeight: 17 },
  hinweisKarte: { backgroundColor: goldTint, borderColor: goldTintBorder },
  hinweisText: { color: theme.gold, fontSize: 13, lineHeight: 19 },
  faecher: { width: '100%', marginTop: 14 },
  fachText: { color: theme.text, fontSize: 13, lineHeight: 19 },
  abstandUnten: { marginBottom: 12 },
  fachKnopf: { borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusPill, padding: 13, alignItems: 'center' },

  einstiege: { flexDirection: 'row', gap: 10, marginHorizontal: 20, marginTop: 16 },
  einstieg: { flex: 1, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusPill, padding: 13, alignItems: 'center' },
  einstiegText: { color: theme.text, fontSize: 12.5, fontWeight: '600', textAlign: 'center' },
  btnDanger: { marginHorizontal: 20, marginTop: 24, borderWidth: 1, borderColor: redTintBorder, borderRadius: theme.radiusPill, padding: 14, alignItems: 'center' },
  btnDangerText: { color: theme.red, fontSize: 11, letterSpacing: 1.5 },
});
