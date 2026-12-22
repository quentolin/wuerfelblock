<?php
// Diese Datei nach config.php kopieren und dort den Code eintragen.
// config.php steht in .gitignore und landet so nicht im Repository.
//
// Familien-Code für die Bestenliste.
// Leer lassen: jeder mit der Adresse kann lesen und Spiele eintragen; "Bestenliste löschen" ist gesperrt.
// Gesetzt (empfohlen): jedes Gerät fragt einmal danach.
return [
    'code' => '',

    // Nur auf true setzen, wenn die Seite hinter einem eigenen Reverse-Proxy oder CDN läuft.
    // Sonst zählen dort alle Besucher als ein Anschluss, und einer kann alle anderen aussperren.
    // Ohne Proxy unbedingt false lassen, sonst lässt sich die Bremse gegen Durchprobieren umgehen.
    'proxy' => false,
];
