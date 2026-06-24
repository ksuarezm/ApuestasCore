// ============================================================
//   CONFIGURACIÓN DE FIREBASE  (proyecto: apuestas-mundial)
// ============================================================
// Estos valores son los de tu app web de Firebase. Son públicos por diseño
// (van en el cliente); la seguridad real está en las Reglas de la base de datos.
//
// Reglas publicadas en Realtime Database > Reglas (ver database.rules.json):
//   { "rules": { "rooms": { "$sala": { ".read": true, ".write": true } } } }
// ============================================================

window.firebaseConfig = {
  apiKey: "AIzaSyAVgC6hMpq-uef3pZyKxZIaglOeYSkcjGY",
  authDomain: "apuestas-mundial-8ea0b.firebaseapp.com",
  databaseURL: "https://apuestas-mundial-8ea0b-default-rtdb.firebaseio.com",
  projectId: "apuestas-mundial-8ea0b",
  storageBucket: "apuestas-mundial-8ea0b.firebasestorage.app",
  messagingSenderId: "539780324940",
  appId: "1:539780324940:web:29e2c39d233011d3e81ee9",
};
