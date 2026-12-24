#!/usr/bin/env bash
# Tests fuer berechtigungen_pruefen.sh: der Gutfall jeder Variante und jeder
# Weg, ein unnoetiges Recht oder einen Bau ohne Manifest durchzubringen.
set -euo pipefail
cd "$(dirname "$0")"
t="$(mktemp -d)"
trap 'rm -rf "$t"' EXIT
ok=0; schlecht=0

manifest() { # weitere Zeilen im Manifest
  {
    echo '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="digital.aequitas.app">'
    echo '    <uses-permission android:name="android.permission.CAMERA" />'
    printf '%b\n' "$@"
    echo '    <application android:name=".MainApplication" />'
    echo '</manifest>'
  } > "$t/m"
}
recht() { printf '    <uses-permission android:name="android.permission.%s" />' "$1"; }
soll() { # erwartung beschreibung argumente...
  local erwartet="$1" was="$2" ist; shift 2
  if bash ./berechtigungen_pruefen.sh "$@" > "$t/aus" 2>&1; then ist=an; else ist=ab; fi
  if [ "$ist" = "$erwartet" ]; then ok=$((ok + 1)); else echo "FALSCH: $was (erwartet $erwartet, war $ist)"; schlecht=$((schlecht + 1)); fi
}

grund() { # beschreibung text: die letzte Ablehnung nennt ihn, sie ist kein Absturz
  if grep -qF -- "$2" "$t/aus" && ! grep -q Traceback "$t/aus"; then ok=$((ok + 1)); else echo "FALSCH: $1: $(tail -1 "$t/aus")"; schlecht=$((schlecht + 1)); fi
}

for v in release bundle debug; do
  manifest ''; soll an "$v: nur die Kamera" "$t/m" "$v"
  for r in RECORD_AUDIO READ_EXTERNAL_STORAGE WRITE_EXTERNAL_STORAGE ACTIVITY_RECOGNITION FOREGROUND_SERVICE FOREGROUND_SERVICE_MEDIA_PLAYBACK FOREGROUND_SERVICE_MICROPHONE ACCESS_FINE_LOCATION ACCESS_COARSE_LOCATION READ_CONTACTS READ_MEDIA_IMAGES READ_MEDIA_VIDEO READ_MEDIA_AUDIO \
    ACCESS_BACKGROUND_LOCATION READ_SMS QUERY_ALL_PACKAGES POST_NOTIFICATIONS ERFUNDEN; do
    manifest "$(recht "$r")"; soll ab "$v: $r" "$t/m" "$v"
  done
done

# Die Rechte, die die App heute hat, gehen in jeder Variante durch.
rechte="ACCESS_NETWORK_STATE ACCESS_WIFI_STATE CAMERA INTERNET MODIFY_AUDIO_SETTINGS USE_BIOMETRIC USE_FINGERPRINT VIBRATE WAKE_LOCK"
heute=()
for r in $rechte; do heute+=("$(recht "$r")"); done
eigenes='    <uses-permission android:name="digital.aequitas.app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION" />'
manifest "${heute[@]}" "$eigenes"
for v in release bundle debug; do soll an "$v: alle heutigen Rechte" "$t/m" "$v"; done

# Kein weiteres Recht steht auf der Liste: Wer eines ergaenzt, aendert auch hier.
# Jede Zeile der Liste zaehlt, gleich wie sie geschrieben ist.
liste="$(sed -n '/^ERLAUBT = {$/,/^}$/p' berechtigungen_pruefen.sh | sed '1d;$d' | sed -E 's/^ +"([A-Za-z_.]+)", +# .*$/\1/' | sort)"
soll_liste="$(for r in $rechte; do echo "android.permission.$r"; done | sort)"
if [ "$liste" = "$soll_liste" ]; then ok=$((ok + 1)); else echo "FALSCH: Liste der erlaubten Rechte: $liste"; schlecht=$((schlecht + 1)); fi
# Was mit der Liste geschieht, steht hier Zeile fuer Zeile (ohne Kommentare):
# Ein anderer Weg, ein Recht zu erlauben, faellt damit auf.
regel="$(sed -n '/^erlaubt = /,/^if zuviel:$/p' berechtigungen_pruefen.sh | grep -v '^ *#' | grep -v '^$')"
soll_regel='erlaubt = set(ERLAUBT)
erlaubt.add(APP + ".DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION")
if variante == "debug":
    erlaubt |= NUR_DEBUG
verlangt = set()
for e in wurzel.iter():
    if not isinstance(e.tag, str) or not e.tag.rsplit("}", 1)[-1].startswith("uses-permission"):
        continue
    name = e.get(ANDROID + "name")
    if not name:
        fehler("Manifest unlesbar", "uses-permission ohne android:name")
    verlangt.add(name)
print("\n".join(ascii(n)[1:-1] for n in sorted(verlangt)))
zuviel = sorted(verlangt - erlaubt)
if zuviel:'
if [ "$regel" = "$soll_regel" ]; then ok=$((ok + 1)); else echo "FALSCH: Umgang mit der Liste: $regel"; schlecht=$((schlecht + 1)); fi
# Davor werden die beiden Listen nur angelegt, nicht geaendert.
davor="$(sed '/^erlaubt = /,$d' berechtigungen_pruefen.sh | grep -v '^ *#' | grep -E 'ERLAUBT|NUR_DEBUG')"
soll_davor='ERLAUBT = {
NUR_DEBUG = {"android.permission.SYSTEM_ALERT_WINDOW"}'
if [ "$davor" = "$soll_davor" ]; then ok=$((ok + 1)); else echo "FALSCH: vor dem Vergleich geaendert: $davor"; schlecht=$((schlecht + 1)); fi

# Rechte ausserhalb von android.permission
for r in com.google.android.gms.permission.AD_ID com.android.vending.BILLING fremd.app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION digital.aequitas.app.ANDERES; do
  manifest "    <uses-permission android:name=\"$r\" />"; soll ab "$r" "$t/m" release
done

# Die Fehleranzeige von React Native: nur im Debug-Bau, und nur dieses Recht.
manifest "$(recht SYSTEM_ALERT_WINDOW)"
soll an "debug: SYSTEM_ALERT_WINDOW" "$t/m" debug
soll ab "release: SYSTEM_ALERT_WINDOW" "$t/m" release
soll ab "bundle: SYSTEM_ALERT_WINDOW" "$t/m" bundle
manifest "$(recht SYSTEM_ALERT_WINDOW)" "$(recht RECORD_AUDIO)"
soll ab "debug: RECORD_AUDIO neben SYSTEM_ALERT_WINDOW" "$t/m" debug

# Andere Schreibweisen desselben Rechts
manifest '    <uses-permission\n        android:maxSdkVersion="32"\n        android:name="android.permission.READ_EXTERNAL_STORAGE" />'
soll ab "Attribute auf eigenen Zeilen" "$t/m" release
manifest '    <uses-permission-sdk-23 android:name="android.permission.ACCESS_FINE_LOCATION" />'
soll ab "uses-permission-sdk-23" "$t/m" release

manifest "    <uses-permission android:name='android.permission.READ_SMS' />"
soll ab "einfache Anfuehrungszeichen" "$t/m" release
manifest '    <uses-permission android:name="android.permission.READ&#95;SMS" />'
soll ab "Zeichenverweis im Namen" "$t/m" release
manifest '    <uses-permission android:name = "android.permission.READ_SMS"></uses-permission>'
soll ab "Leerzeichen um das Gleichheitszeichen, eigenes Ende" "$t/m" release
manifest '    <uses-permission-sdk-m android:name="android.permission.READ_SMS" />'
soll ab "uses-permission-sdk-m" "$t/m" release
manifest '    <queries><uses-permission android:name="android.permission.READ_SMS" /></queries>'
soll ab "verschachtelt" "$t/m" release
manifest '    <!-- <uses-permission android:name="android.permission.READ_SMS" /> -->'
soll an "nur in einem Kommentar" "$t/m" release
sed 's/xmlns:android/xmlns:a/; s/android:name/a:name/g' > "$t/m" <<'X'
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="digital.aequitas.app">
  <uses-permission android:name="android.permission.READ_SMS" />
</manifest>
X
soll ab "anderer Namensraum-Kuerzel" "$t/m" release

# Was kein lesbares Manifest ist, gibt nichts frei
manifest '    <uses-permission android:maxSdkVersion="32" />'
soll ab "Recht ohne Namen" "$t/m" release
grund "Recht ohne Namen" "uses-permission ohne android:name"
manifest '    <uses-permission name="android.permission.CAMERA" />'
soll ab "Name ausserhalb des Namensraums" "$t/m" release
echo '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="digital.aequitas.app"><application>' > "$t/m"
soll ab "kaputtes XML" "$t/m" release
echo '<html package="digital.aequitas.app"></html>' > "$t/m"; soll ab "kein Manifest" "$t/m" release
grund "kein Manifest" "kein manifest von digital.aequitas.app"
echo '<manifest xmlns:android="http://schemas.android.com/apk/res/android" />' > "$t/m"; soll ab "ohne package" "$t/m" release
grund "ohne package" "kein manifest von digital.aequitas.app"
manifest '    <uses-permission android:name="com.fremd.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION" />'
sed -i 's/package="digital.aequitas.app"/package="com.fremd"/' "$t/m"
soll ab "Manifest einer anderen App" "$t/m" release
grund "Manifest einer anderen App" "kein manifest von digital.aequitas.app"
manifest ''; sed -i 's/package=/android:sharedUserId="digital.aequitas.alle" package=/' "$t/m"
soll ab "gemeinsame Nutzerkennung" "$t/m" release
grund "gemeinsame Nutzerkennung" "sharedUserId"
echo '<!DOCTYPE m [<!ENTITY r "android.permission.CAMERA">]><manifest xmlns:android="http://schemas.android.com/apk/res/android" package="digital.aequitas.app"><uses-permission android:name="&r;" /></manifest>' > "$t/m"
soll ab "eigene Dokumentart" "$t/m" release
grund "eigene Dokumentart" "eigener Dokumentart"
# UTF-16, mit und ohne Kennung am Anfang, auch mit externer Dokumentart
for k in UTF-16 UTF-16LE; do
  { echo '<?xml version="1.0" encoding="UTF-16"?>'; echo '<!DOCTYPE m SYSTEM "x">'; manifest ''; cat "$t/m"; } | iconv -f UTF-8 -t "$k" > "$t/utf16"
  soll ab "$k" "$t/utf16" release
  grund "$k" "kein UTF-8"
done
manifest ''; printf '\377' >> "$t/m"; soll ab "kein UTF-8" "$t/m" release
grund "kein UTF-8" "kein UTF-8"
{ manifest ''; cat "$t/m"; head -c 4000001 /dev/zero | tr '\0' ' '; } > "$t/gross"; soll ab "zu gross" "$t/gross" release

# Ohne Manifest oder ohne bekannte Variante keine Freigabe
manifest ''
: > "$t/leer"
soll ab "Manifest fehlt" "$t/gibtesnicht" release
soll ab "Manifest nicht gefunden (leerer Pfad)" "" debug
soll ab "Manifest leer" "$t/leer" release
soll ab "Variante unbekannt" "$t/m" Release
soll ab "Variante leer" "$t/m" ""
soll ab "ohne Variante" "$t/m"

echo "$ok bestanden, $schlecht falsch"
[ "$schlecht" -eq 0 ]
