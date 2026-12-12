# Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v54.0.0/ before writing any code.

Stand 03.12.2026: Diese Adresse leitet auf die neueste Doku um (dort SDK 56
bis 58). Die Doku zu SDK 54 steht auf docs.expo.dev nicht mehr. Fuer SDK 54
gelten die Typen und Quellen der installierten Pakete in `node_modules`
(expo 54, react-native 0.81). Die allgemeinen Seiten (Bibliotheken einbinden,
Expo Doctor) gelten weiter. Ein Update auf ein neueres SDK ist ein eigener,
grosser Schritt.

# Aequitas-App: Regeln fuer Sitzungen

Diese App (Expo, React Native) haelt die Wallet und ihre Schluessel,
unterschreibt Ueberweisungen und nimmt die Biometrie auf. Jede Aenderung ist
deshalb sicherheits- und datenschutzrelevant.

## Uebergabe und offene Punkte

Alles, was offen ist, steht seit dem 12.12.2026 in **einer** Datei im
Haupt-Repo `hanoi96international-gif/aequitas`: `docs/OFFEN.md`. Dort stehen
die Auftraege des Betreibers, die Reihenfolge der Arbeit, was nur der
Betreiber tun kann, die Fehler im Code (auch die dieses Repos) und die
Arbeitsweise der Sitzungen. Zu Beginn jeder Sitzung dort lesen und dort
weitermachen. Die Datei wird in jeder Sitzung aktualisiert, bis alles
abgearbeitet ist, auch von Sitzungen, die nur in diesem Repo arbeiten (was
erledigt, gefunden oder begonnen ist). Hier keine weiteren Listen offener
Punkte anlegen.

> 12.12.2026 abends: „Die Fehlerbeseitigung muss komplett auf das
> Quantengeld ausgelegt werden“; „in jeder Sitzung aktualisiert werden bis
> alles abgearbeitet ist“; „Dieses dokument muss der Reihe nach abgearbeitet
> werden und immer aktuell bleiben“

Die Datei wird der Reihe nach abgearbeitet. Die Reihenfolge der Arbeit, auf
das Quantengeld ausgelegt, steht in `docs/OFFEN.md`, Abschnitt 3.

## Auftrag des Betreibers (02.12.2026)

> „Alle Fehler müssen behoben werden bevor wir weiter machen mit Quantengeld etc“

Bis dahin: Fehler- und Sicherheitskorrekturen, Tests, Doku, Aufraeumen. Keine
neuen Funktionen. Grund und Befunde: `docs/ANALYSE_UEBERBLICK_2026-12-02.md`
im Haupt-Repo.

Seit dem 11.12.2026 abends gilt dazu der Umbau auf Quantengeld: „Es soll
komplett auf Quantengeld umgestellt werden. Also gar keine andere Auswahl
mehr“, „Das muss alles vollständig auf Website und App implementiert
werden“. Die Schritte der App (QA1 bis QA4) stehen in `docs/OFFEN.md` im
Haupt-Repo, Abschnitt 5. Die Fehler werden trotzdem alle behoben (12.12.:
„Bei 1 alle Fehler beheben“).

## Pruefbarkeit

1. **Merge nur mit gruener, fertiger CI.** Nie mergen, solange eine Pruefung
   laeuft oder rot ist. Der Hauptzweig heisst hier `aequitas-app`.
2. **Kleine PRs.** Richtwert: hoechstens etwa 400 geaenderte Zeilen, ohne
   erzeugte Dateien wie `package-lock.json`. Groesseres in Schritte teilen.
3. **Die Sicherheitspruefung macht eine andere Sitzung** als die, die den Code
   geschrieben hat (frischer Kontext, nur Diff und betroffene Dateien). Das
   Ergebnis steht als PR-Kommentar. Eine KI-Pruefung ersetzt keine
   menschliche.
4. **Kommentare beschreiben, was der Code tut.** Wer Verhalten aendert, passt
   die Kommentare an derselben Stelle im selben PR an. Keine Verweise auf
   Zeilennummern.
5. **Veroeffentlichen nur auf ausdrueckliches Wort des Betreibers**, nie
   unbeaufsichtigt. Das Signieren braucht die Freigabe der Umgebung
   `app-signatur` (`build-apk.yml`); `release-apk.yml` prueft den Lauf mit
   `scripts/release_lauf_pruefen.sh`.

## Sicherheit (gilt fuer jede Aenderung)

Vor dem ersten Code-Zeichen einer Aenderung werden diese Fragen beantwortet,
und die Antworten stehen im PR unter **Sicherheit**:

1. **Wer erreicht diesen Code?** Die Person am Geraet, Antworten von Knoten
   und Diensten (RPC, Coordinator, WalletConnect), Deep Links, QR-Codes, eine
   andere App? Alles, was von aussen kommt, ist feindlich, bis es geprueft
   ist, auch Antworten des eigenen Knotens.
2. **Was ist begrenzt?** Jede Nutzlast, Liste, Wiederholung und Wartezeit hat
   eine feste Obergrenze.
3. **Was passiert im Fehlerfall?** Pruefungen schliessen ab (fail-closed). Ein
   Fehler darf nie dazu fuehren, dass eine Signatur-, Ketten-, Adress-,
   Betrags- oder Berechtigungspruefung uebersprungen oder ohne Bestaetigung
   der Person unterschrieben wird.
4. **Bleibt jede Pruefung?** Was die App vor dem Unterschreiben prueft, prueft
   sie selbst, nie nur dem Server oder einem Link geglaubt.
5. **Missbrauchstest:** zu jeder neuen Pruefung oder Grenze ein Test, der den
   Angriff zeigt (Faelschung, Wiederholung, Ueberlauf, fremder Absender),
   nicht nur der Gutfall.

Feste Regeln:

- Seed und private Schluessel der Wallets nur im sicheren Speicher des
  Geraets (`expo-secure-store`), nie in Logs, Fehlermeldungen oder
  Telemetrie.
- Keine echten Gesichtsdaten in Tests, Logs, Issues oder Commits.
- Schutzgrenzen werden nie fuer Messungen oder Bequemlichkeit gelockert.
- Kein Test wird uebersprungen, abgeschaltet oder abgeschwaecht, um gruen zu
  werden. `tsc`, `expo lint`, `jest` und die Skript-Tests laufen in der CI.
- Keine Geheimnisse (Schluessel, Tokens, Passwoerter) in Code, Logs,
  Workflows oder Fehlermeldungen. Workflows bekommen nur die Rechte, die sie
  brauchen, und Actions mit fester SHA. `persist-credentials: false` beim
  Checkout, ausser ein Workflow pusht selbst (Zweige aufraeumen).
- Neue Abhaengigkeiten nur mit Begruendung, ueber `package-lock.json`
  (`npm ci`). `npm audit --omit=dev`: eine kritische Meldung bricht die CI
  immer ab, eine hohe nur dann nicht, wenn sie als befristete Ausnahme mit
  Grund in `audit-ausnahmen.json` steht (`scripts/audit_pruefen.sh`).
