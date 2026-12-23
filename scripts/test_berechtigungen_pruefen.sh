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
  for r in RECORD_AUDIO READ_EXTERNAL_STORAGE WRITE_EXTERNAL_STORAGE ACTIVITY_RECOGNITION FOREGROUND_SERVICE_MEDIA_PLAYBACK FOREGROUND_SERVICE_MICROPHONE ACCESS_FINE_LOCATION ACCESS_COARSE_LOCATION READ_CONTACTS READ_MEDIA_IMAGES READ_MEDIA_VIDEO READ_MEDIA_AUDIO \
    ACCESS_BACKGROUND_LOCATION READ_SMS QUERY_ALL_PACKAGES POST_NOTIFICATIONS ERFUNDEN; do
    manifest "$(recht "$r")"; soll ab "$v: $r" "$t/m" "$v"
  done
done

# Die Rechte, die die App heute hat, gehen in jeder Variante durch.
heute=()
for r in INTERNET ACCESS_NETWORK_STATE ACCESS_WIFI_STATE USE_BIOMETRIC USE_FINGERPRINT VIBRATE MODIFY_AUDIO_SETTINGS FOREGROUND_SERVICE WAKE_LOCK; do heute+=("$(recht "$r")"); done
eigenes='    <uses-permission android:name="digital.aequitas.app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION" />'
manifest "${heute[@]}" "$eigenes"
for v in release bundle debug; do soll an "$v: alle heutigen Rechte" "$t/m" "$v"; done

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
echo '<html package="x"></html>' > "$t/m"; soll ab "kein Manifest" "$t/m" release
echo '<manifest xmlns:android="http://schemas.android.com/apk/res/android" />' > "$t/m"; soll ab "ohne package" "$t/m" release
grund "ohne package" "kein manifest mit package"
echo '<!DOCTYPE m [<!ENTITY r "android.permission.CAMERA">]><manifest xmlns:android="http://schemas.android.com/apk/res/android" package="x"><uses-permission android:name="&r;" /></manifest>' > "$t/m"
soll ab "eigene Dokumentart" "$t/m" release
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
