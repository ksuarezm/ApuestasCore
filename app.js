// ====== Apuestas Mundial 2026 — tiempo real con Firebase ======
// Pura web (HTML + JS). Sincronización entre dispositivos vía Realtime Database.

// ---------- Formato de dinero (pesos COP) ----------
const fmt = new Intl.NumberFormat("es-CO", {
  style: "currency",
  currency: "COP",
  maximumFractionDigits: 0,
});
const dinero = (n) => fmt.format(Math.round(n || 0));

// ---------- Elementos ----------
const $ = (id) => document.getElementById(id);
const setupOverlay = $("setup-overlay");
const gate = $("gate");
const appMain = $("app");

// ---------- Estado ----------
let db = null;
let roomCode = null; // código de sala actual
let me = null; // { id, name }
let roomData = {}; // último snapshot de la sala
let roomRef = null; // referencia con listener activo

const TS = () => firebase.database.ServerValue.TIMESTAMP;
const UN_DIA_MS = 24 * 60 * 60 * 1000;
// Si está cerrado, faltan ms para poder eliminarlo (0 = ya se puede).
function msParaEliminar(m) {
  if (!m || m.status !== "closed" || !m.closedAt) return 0;
  const restante = m.closedAt + UN_DIA_MS - Date.now();
  return restante > 0 ? restante : 0;
}
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = (s) => {
  const d = document.createElement("div");
  d.textContent = s == null ? "" : s;
  return d.innerHTML;
};

// ============================================================
//   ARRANQUE
// ============================================================
function init() {
  const cfg = window.firebaseConfig;
  if (!cfg || !cfg.apiKey || cfg.apiKey.startsWith("TU_")) {
    show(setupOverlay);
    return;
  }
  try {
    firebase.initializeApp(cfg);
    db = firebase.database();
  } catch (e) {
    console.error(e);
    show(setupOverlay);
    return;
  }

  // ¿Sesión guardada?
  const saved = leerSesion();
  if (saved && saved.code && saved.id && saved.name) {
    roomCode = saved.code;
    me = { id: saved.id, name: saved.name };
    entrarSala();
  } else {
    show(gate);
    const last = localStorage.getItem("wc26-last-name");
    if (last) $("gate-nombre").value = last;
  }
}

function show(el) {
  [setupOverlay, gate, appMain].forEach((e) => (e.hidden = e !== el));
}

// ---------- Sesión local ----------
function guardarSesion() {
  localStorage.setItem("wc26-session", JSON.stringify({ code: roomCode, id: me.id, name: me.name }));
  localStorage.setItem("wc26-last-name", me.name);
}
function leerSesion() {
  try { return JSON.parse(localStorage.getItem("wc26-session")); } catch { return null; }
}
function borrarSesion() {
  localStorage.removeItem("wc26-session");
}

// ============================================================
//   ENTRAR / SALIR DE SALA
// ============================================================
function onEntrar() {
  const nombre = $("gate-nombre").value.trim();
  const codigo = $("gate-codigo").value.trim().toUpperCase().replace(/\s+/g, "");
  const err = $("gate-error");
  err.hidden = true;
  if (!nombre) return mostrarError("Escribe tu nombre.");
  if (!/^[A-Z0-9_-]{3,16}$/.test(codigo)) {
    return mostrarError("El código debe tener 3-16 caracteres (letras, números, - o _).");
  }
  roomCode = codigo;
  me = { id: null, name: nombre }; // el id se resuelve en entrarSala (reusa si el nombre ya existe)
  entrarSala();
}

function mostrarError(msg) {
  const err = $("gate-error");
  err.textContent = msg;
  err.hidden = false;
}

function entrarSala() {
  show(appMain);
  $("sala-codigo").textContent = roomCode;
  $("mi-nombre").textContent = me.name;

  // Resolver mi id: reusar el de mi sesión, o el de un jugador con el mismo nombre,
  // o crear uno nuevo. Así, salir y volver a entrar NO crea duplicados.
  const idDeseado = me.id; // de la sesión guardada (o null)
  db.ref(`rooms/${roomCode}/members`).once("value")
    .then((snap) => {
      const members = snap.val() || {};
      const norm = (s) => (s || "").trim().toLowerCase();
      const mismoNombre = Object.keys(members).filter((id) => norm(members[id].name) === norm(me.name));

      let keep;
      if (idDeseado && members[idDeseado]) keep = idDeseado;
      else if (mismoNombre.length) keep = mismoNombre[0];
      else keep = idDeseado || uid();

      // Eliminar nodos duplicados con el mismo nombre (fantasmas de entradas previas).
      const dedupe = {};
      mismoNombre.filter((id) => id !== keep).forEach((id) => {
        dedupe[`rooms/${roomCode}/members/${id}`] = null;
      });
      if (Object.keys(dedupe).length) db.ref().update(dedupe);

      me.id = keep;
      guardarSesion();
      registrarYescuchar();
    })
    .catch(() => {
      if (!me.id) me.id = uid();
      guardarSesion();
      registrarYescuchar();
    });
}

function registrarYescuchar() {
  // Registrar miembro + presencia
  const meRef = db.ref(`rooms/${roomCode}/members/${me.id}`);
  meRef.update({ name: me.name, joinedAt: TS(), online: true });

  // El primero que entra queda como DUEÑO de la sala (solo él podrá cerrar partidos).
  db.ref(`rooms/${roomCode}/meta/owner`).transaction((actual) =>
    actual === null ? { id: me.id, name: me.name } : undefined
  );
  const connRef = db.ref(".info/connected");
  connRef.on("value", (snap) => {
    if (snap.val() === true) {
      meRef.onDisconnect().update({ online: false, lastSeen: TS() });
      meRef.update({ online: true });
    }
  });

  // Escuchar la sala en tiempo real
  roomRef = db.ref(`rooms/${roomCode}`);
  roomRef.on("value", (snap) => {
    roomData = snap.val() || {};
    render();
  });
}

function salir() {
  if (roomRef) roomRef.off();
  if (db && roomCode && me) {
    db.ref(`rooms/${roomCode}/members/${me.id}`).update({ online: false, lastSeen: TS() });
  }
  borrarSesion();
  roomCode = null; me = null; roomData = {};
  show(gate);
}

// ============================================================
//   PARTIDOS
// ============================================================
function crearPartido(e) {
  e.preventDefault();
  const local = $("p-local").value.trim();
  const visitante = $("p-visitante").value.trim();
  const fase = $("p-fase").value;
  const fecha = $("p-fecha").value.trim();
  const sede = $("p-sede").value.trim();
  const monto = Math.floor(Number($("p-monto").value));
  if (!local || !visitante) return alert("Escribe los dos equipos.");
  if (!(monto >= 0)) return alert("Monto inválido.");

  const id = uid();
  db.ref(`rooms/${roomCode}/matches/${id}`).set({
    id, local, visitante, fase, fecha, sede,
    stake: monto,
    status: "open",
    orden: Date.now(),
    createdAt: TS(),
    createdBy: me.name,
    predictions: {},
    result: null,
    settlement: null,
  });
  e.target.reset();
  $("p-monto").value = 10000;
}

// ---------- Fixture real Mundial 2026 (fase de grupos restante, 24-27 jun) ----------
// Fuente: ESPN. Equipos / fecha (hora ET) / sede.
// kickoff en ISO con offset ET de verano (EDT = -04:00) para bloquear apuestas al iniciar.
const FIXTURE_WC26 = [
  { local: "Suiza", visitante: "Canadá", fecha: "24 jun, 3:00 p.m. ET", sede: "Vancouver", kickoff: "2026-06-24T15:00:00-04:00" },
  { local: "Bosnia y Herzegovina", visitante: "Catar", fecha: "24 jun, 3:00 p.m. ET", sede: "Seattle", kickoff: "2026-06-24T15:00:00-04:00" },
  { local: "Escocia", visitante: "Brasil", fecha: "24 jun, 6:00 p.m. ET", sede: "Miami Gardens", kickoff: "2026-06-24T18:00:00-04:00" },
  { local: "Marruecos", visitante: "Haití", fecha: "24 jun, 6:00 p.m. ET", sede: "Atlanta", kickoff: "2026-06-24T18:00:00-04:00" },
  { local: "Chequia", visitante: "México", fecha: "24 jun, 9:00 p.m. ET", sede: "Ciudad de México", kickoff: "2026-06-24T21:00:00-04:00" },
  { local: "Sudáfrica", visitante: "Corea del Sur", fecha: "24 jun, 9:00 p.m. ET", sede: "Guadalupe (Monterrey)", kickoff: "2026-06-24T21:00:00-04:00" },
  { local: "Ecuador", visitante: "Alemania", fecha: "25 jun, 4:00 p.m. ET", sede: "East Rutherford", kickoff: "2026-06-25T16:00:00-04:00" },
  { local: "Curazao", visitante: "Costa de Marfil", fecha: "25 jun, 4:00 p.m. ET", sede: "Filadelfia", kickoff: "2026-06-25T16:00:00-04:00" },
  { local: "Japón", visitante: "Suecia", fecha: "25 jun, 7:00 p.m. ET", sede: "Arlington", kickoff: "2026-06-25T19:00:00-04:00" },
  { local: "Túnez", visitante: "Países Bajos", fecha: "25 jun, 7:00 p.m. ET", sede: "Kansas City", kickoff: "2026-06-25T19:00:00-04:00" },
  { local: "Turquía", visitante: "Estados Unidos", fecha: "25 jun, 10:00 p.m. ET", sede: "Inglewood", kickoff: "2026-06-25T22:00:00-04:00" },
  { local: "Paraguay", visitante: "Australia", fecha: "25 jun, 10:00 p.m. ET", sede: "Santa Clara", kickoff: "2026-06-25T22:00:00-04:00" },
  { local: "Noruega", visitante: "Francia", fecha: "26 jun, 3:00 p.m. ET", sede: "Foxborough", kickoff: "2026-06-26T15:00:00-04:00" },
  { local: "Senegal", visitante: "Irak", fecha: "26 jun, 3:00 p.m. ET", sede: "Toronto", kickoff: "2026-06-26T15:00:00-04:00" },
  { local: "Cabo Verde", visitante: "Arabia Saudita", fecha: "26 jun, 8:00 p.m. ET", sede: "Houston", kickoff: "2026-06-26T20:00:00-04:00" },
  { local: "Uruguay", visitante: "España", fecha: "26 jun, 8:00 p.m. ET", sede: "Guadalajara", kickoff: "2026-06-26T20:00:00-04:00" },
  { local: "Egipto", visitante: "Irán", fecha: "26 jun, 11:00 p.m. ET", sede: "Seattle", kickoff: "2026-06-26T23:00:00-04:00" },
  { local: "Nueva Zelanda", visitante: "Bélgica", fecha: "26 jun, 11:00 p.m. ET", sede: "Vancouver", kickoff: "2026-06-26T23:00:00-04:00" },
  { local: "Panamá", visitante: "Inglaterra", fecha: "27 jun, 5:00 p.m. ET", sede: "East Rutherford", kickoff: "2026-06-27T17:00:00-04:00" },
  { local: "Croacia", visitante: "Ghana", fecha: "27 jun, 5:00 p.m. ET", sede: "Filadelfia", kickoff: "2026-06-27T17:00:00-04:00" },
  { local: "Colombia", visitante: "Portugal", fecha: "27 jun, 7:30 p.m. ET", sede: "Miami Gardens", kickoff: "2026-06-27T19:30:00-04:00" },
  { local: "RD Congo", visitante: "Uzbekistán", fecha: "27 jun, 7:30 p.m. ET", sede: "Atlanta", kickoff: "2026-06-27T19:30:00-04:00" },
  { local: "Argelia", visitante: "Austria", fecha: "27 jun, 10:00 p.m. ET", sede: "Kansas City", kickoff: "2026-06-27T22:00:00-04:00" },
  { local: "Jordania", visitante: "Argentina", fecha: "27 jun, 10:00 p.m. ET", sede: "Arlington", kickoff: "2026-06-27T22:00:00-04:00" },
];

// ---------- Eliminatorias (placeholders por posición; fechas y sedes reales) ----------
// Round of 32 = "Dieciseisavos". Octavos en adelante: equipos por definir.
const FIXTURE_KO = [
  // Dieciseisavos (Round of 32)
  { fase: "Dieciseisavos", local: "2° Grupo A", visitante: "2° Grupo B", fecha: "28 jun, 3:00 p.m. ET", sede: "Inglewood", kickoff: "2026-06-28T15:00:00-04:00" },
  { fase: "Dieciseisavos", local: "1° Grupo C", visitante: "2° Grupo F", fecha: "29 jun, 1:00 p.m. ET", sede: "Houston", kickoff: "2026-06-29T13:00:00-04:00" },
  { fase: "Dieciseisavos", local: "1° Grupo E", visitante: "3° (A/B/C/D/F)", fecha: "29 jun, 4:30 p.m. ET", sede: "Foxborough", kickoff: "2026-06-29T16:30:00-04:00" },
  { fase: "Dieciseisavos", local: "1° Grupo F", visitante: "2° Grupo C", fecha: "29 jun, 9:00 p.m. ET", sede: "Guadalupe (Monterrey)", kickoff: "2026-06-29T21:00:00-04:00" },
  { fase: "Dieciseisavos", local: "2° Grupo E", visitante: "2° Grupo I", fecha: "30 jun, 1:00 p.m. ET", sede: "Arlington", kickoff: "2026-06-30T13:00:00-04:00" },
  { fase: "Dieciseisavos", local: "1° Grupo I", visitante: "3° (C/D/F/G/H)", fecha: "30 jun, 5:00 p.m. ET", sede: "East Rutherford", kickoff: "2026-06-30T17:00:00-04:00" },
  { fase: "Dieciseisavos", local: "1° Grupo A", visitante: "3° (C/E/F/H/I)", fecha: "30 jun, 9:00 p.m. ET", sede: "Ciudad de México", kickoff: "2026-06-30T21:00:00-04:00" },
  { fase: "Dieciseisavos", local: "1° Grupo L", visitante: "3° (E/H/I/J/K)", fecha: "1 jul, 12:00 p.m. ET", sede: "Atlanta", kickoff: "2026-07-01T12:00:00-04:00" },
  { fase: "Dieciseisavos", local: "1° Grupo G", visitante: "3° (A/E/H/I/J)", fecha: "1 jul, 4:00 p.m. ET", sede: "Seattle", kickoff: "2026-07-01T16:00:00-04:00" },
  { fase: "Dieciseisavos", local: "1° Grupo D", visitante: "3° (B/E/F/I/J)", fecha: "1 jul, 8:00 p.m. ET", sede: "Santa Clara", kickoff: "2026-07-01T20:00:00-04:00" },
  { fase: "Dieciseisavos", local: "1° Grupo H", visitante: "2° Grupo J", fecha: "2 jul, 3:00 p.m. ET", sede: "Inglewood", kickoff: "2026-07-02T15:00:00-04:00" },
  { fase: "Dieciseisavos", local: "2° Grupo K", visitante: "2° Grupo L", fecha: "2 jul, 7:00 p.m. ET", sede: "Toronto", kickoff: "2026-07-02T19:00:00-04:00" },
  { fase: "Dieciseisavos", local: "1° Grupo B", visitante: "3° (E/F/G/I/J)", fecha: "2 jul, 11:00 p.m. ET", sede: "Vancouver", kickoff: "2026-07-02T23:00:00-04:00" },
  { fase: "Dieciseisavos", local: "2° Grupo D", visitante: "2° Grupo G", fecha: "3 jul, 2:00 p.m. ET", sede: "Arlington", kickoff: "2026-07-03T14:00:00-04:00" },
  { fase: "Dieciseisavos", local: "1° Grupo J", visitante: "2° Grupo H", fecha: "3 jul, 6:00 p.m. ET", sede: "Miami Gardens", kickoff: "2026-07-03T18:00:00-04:00" },
  { fase: "Dieciseisavos", local: "1° Grupo K", visitante: "3° (D/E/I/J/L)", fecha: "3 jul, 9:30 p.m. ET", sede: "Kansas City", kickoff: "2026-07-03T21:30:00-04:00" },
  // Octavos de final (Round of 16)
  { fase: "Octavos de final", local: "Por definir", visitante: "Por definir", fecha: "4 jul, 1:00 p.m. ET", sede: "Houston", kickoff: "2026-07-04T13:00:00-04:00" },
  { fase: "Octavos de final", local: "Por definir", visitante: "Por definir", fecha: "4 jul, 5:00 p.m. ET", sede: "Filadelfia", kickoff: "2026-07-04T17:00:00-04:00" },
  { fase: "Octavos de final", local: "Por definir", visitante: "Por definir", fecha: "5 jul, 4:00 p.m. ET", sede: "East Rutherford", kickoff: "2026-07-05T16:00:00-04:00" },
  { fase: "Octavos de final", local: "Por definir", visitante: "Por definir", fecha: "5 jul, 8:00 p.m. ET", sede: "Ciudad de México", kickoff: "2026-07-05T20:00:00-04:00" },
  { fase: "Octavos de final", local: "Por definir", visitante: "Por definir", fecha: "6 jul, 3:00 p.m. ET", sede: "Arlington", kickoff: "2026-07-06T15:00:00-04:00" },
  { fase: "Octavos de final", local: "Por definir", visitante: "Por definir", fecha: "6 jul, 5:00 p.m. ET", sede: "Seattle", kickoff: "2026-07-06T17:00:00-04:00" },
  { fase: "Octavos de final", local: "Por definir", visitante: "Por definir", fecha: "7 jul, 12:00 p.m. ET", sede: "Atlanta", kickoff: "2026-07-07T12:00:00-04:00" },
  { fase: "Octavos de final", local: "Por definir", visitante: "Por definir", fecha: "7 jul, 4:00 p.m. ET", sede: "Vancouver", kickoff: "2026-07-07T16:00:00-04:00" },
  // Cuartos de final
  { fase: "Cuartos de final", local: "Por definir", visitante: "Por definir", fecha: "9 jul, 4:00 p.m. ET", sede: "Foxborough", kickoff: "2026-07-09T16:00:00-04:00" },
  { fase: "Cuartos de final", local: "Por definir", visitante: "Por definir", fecha: "10 jul, 3:00 p.m. ET", sede: "Inglewood", kickoff: "2026-07-10T15:00:00-04:00" },
  { fase: "Cuartos de final", local: "Por definir", visitante: "Por definir", fecha: "11 jul, 5:00 p.m. ET", sede: "Miami Gardens", kickoff: "2026-07-11T17:00:00-04:00" },
  { fase: "Cuartos de final", local: "Por definir", visitante: "Por definir", fecha: "11 jul, 9:00 p.m. ET", sede: "Kansas City", kickoff: "2026-07-11T21:00:00-04:00" },
  // Semifinales
  { fase: "Semifinal", local: "Por definir", visitante: "Por definir", fecha: "14 jul, 3:00 p.m. ET", sede: "Arlington", kickoff: "2026-07-14T15:00:00-04:00" },
  { fase: "Semifinal", local: "Por definir", visitante: "Por definir", fecha: "15 jul, 3:00 p.m. ET", sede: "Atlanta", kickoff: "2026-07-15T15:00:00-04:00" },
  // Tercer puesto y Final
  { fase: "Tercer puesto", local: "Por definir", visitante: "Por definir", fecha: "18 jul, 5:00 p.m. ET", sede: "Miami Gardens", kickoff: "2026-07-18T17:00:00-04:00" },
  { fase: "Final", local: "Por definir", visitante: "Por definir", fecha: "19 jul, 3:00 p.m. ET", sede: "East Rutherford", kickoff: "2026-07-19T15:00:00-04:00" },
];

// Sembrador genérico de partidos (reusado por ambos botones).
function seedMatches(lista, prefix, ordenBase, label) {
  const monto = Math.floor(Number($("p-monto").value)) || 10000;
  if (!confirm(`¿Cargar ${lista.length} ${label} con apuesta de ${dinero(monto)} por persona?\n\nLos partidos que ya tengan apuestas o estén cerrados NO se sobrescriben.`)) return;

  const matches = roomData.matches || {};
  const update = {};
  lista.forEach((f, i) => {
    const id = prefix + String(i).padStart(2, "0");
    const ex = matches[id];
    if (ex && (ex.status === "closed" || (ex.predictions && Object.keys(ex.predictions).length))) return;
    update[`rooms/${roomCode}/matches/${id}`] = {
      id, local: f.local, visitante: f.visitante, fase: f.fase || "Fase de grupos",
      fecha: f.fecha, sede: f.sede, kickoff: f.kickoff ? Date.parse(f.kickoff) : null,
      stake: monto, status: "open", orden: ordenBase + i, createdAt: TS(), createdBy: "Fixture",
      predictions: {}, result: null, settlement: null,
    };
  });
  if (Object.keys(update).length === 0) return alert("No hay partidos nuevos por cargar.");
  db.ref().update(update);
}

function cargarFixture() {
  seedMatches(FIXTURE_WC26, "wc26g", 0, "partidos del Mundial (grupos, 24–27 jun)");
}
function cargarEliminatorias() {
  seedMatches(FIXTURE_KO, "wc26k", 100, "partidos de eliminatorias (con placeholders por definir)");
}

// ¿El partido ya inició? (se cierran las apuestas)
function yaInicio(m) {
  return !!(m && m.kickoff && Date.now() >= m.kickoff);
}

function guardarPrediccion(matchId, local, visitante) {
  const m = (roomData.matches || {})[matchId];
  if (!m || m.status === "closed") return;
  if (yaInicio(m)) {
    return alert("Las apuestas se cerraron: este partido ya inició.");
  }
  if (!Number.isInteger(local) || !Number.isInteger(visitante) || local < 0 || visitante < 0) {
    return alert("Marcador inválido.");
  }
  db.ref(`rooms/${roomCode}/matches/${matchId}/predictions/${me.id}`).set({
    name: me.name, local, visitante, ts: TS(),
  });
}

function eliminarPartido(matchId) {
  if (!soyDueno()) return alert("Solo el creador de la sala puede eliminar partidos.");
  const m = (roomData.matches || {})[matchId];
  const falta = msParaEliminar(m);
  if (falta > 0) {
    const horas = Math.ceil(falta / 3600000);
    return alert(`Este partido se cerró hace poco. Podrás eliminarlo dentro de ~${horas} h (debe pasar 1 día desde el cierre).`);
  }
  if (!confirm("¿Eliminar este partido para todos?")) return;
  db.ref(`rooms/${roomCode}/matches/${matchId}`).remove();
}

function editarPartido(matchId, datos) {
  const local = datos.local.trim();
  const visitante = datos.visitante.trim();
  if (!local || !visitante) return alert("Los dos equipos son obligatorios.");
  db.ref(`rooms/${roomCode}/matches/${matchId}`).update({
    local, visitante, fase: datos.fase,
    fecha: datos.fecha.trim(), sede: datos.sede.trim(),
  });
}

// ---------- Cerrar y repartir ----------
function cerrarPartido(matchId, rLocal, rVisitante) {
  if (!soyDueno()) return alert("Solo el creador de la sala puede cerrar partidos.");
  const m = (roomData.matches || {})[matchId];
  if (!m || m.status === "closed") return;
  if (!Number.isInteger(rLocal) || !Number.isInteger(rVisitante) || rLocal < 0 || rVisitante < 0) {
    return alert("Marcador final inválido.");
  }
  const preds = m.predictions || {};
  const participantes = Object.entries(preds); // [memberId, {name,local,visitante}]
  if (participantes.length === 0) {
    return alert("Nadie ha apostado en este partido.");
  }

  const boteActual = roomData.bote || 0;
  const fondoBase = participantes.length * (m.stake || 0);
  const fondoTotal = fondoBase + boteActual;

  const ganadores = participantes
    .filter(([, p]) => p.local === rLocal && p.visitante === rVisitante)
    .map(([id, p]) => ({ id, name: p.name }));

  const update = {};
  update[`rooms/${roomCode}/matches/${matchId}/result`] = { local: rLocal, visitante: rVisitante };
  update[`rooms/${roomCode}/matches/${matchId}/status`] = "closed";
  update[`rooms/${roomCode}/matches/${matchId}/closedAt`] = TS();

  if (ganadores.length > 0) {
    const porGanador = Math.floor(fondoTotal / ganadores.length);
    const sobrante = fondoTotal - porGanador * ganadores.length;
    update[`rooms/${roomCode}/matches/${matchId}/settlement`] = {
      type: "win",
      fondoTotal, boteUsado: boteActual,
      participantes: participantes.length,
      porGanador, sobrante,
      ganadores,
    };
    update[`rooms/${roomCode}/bote`] = 0; // el bote se entregó
    db.ref().update(update);
    return;
  }

  // Nadie acertó: devolver o acumular
  const acumular = confirm(
    "Nadie acertó el marcador exacto.\n\n" +
    "Aceptar = ACUMULAR el fondo al bote (cada quien pierde su apuesta y se suma al siguiente partido).\n" +
    "Cancelar = DEVOLVER (push): cada quien recupera su apuesta, nadie pierde."
  );

  if (acumular) {
    update[`rooms/${roomCode}/matches/${matchId}/settlement`] = {
      type: "acumulado",
      fondoTotal, boteUsado: boteActual,
      participantes: participantes.length,
      acumuladoAlBote: fondoBase,
    };
    update[`rooms/${roomCode}/bote`] = boteActual + fondoBase;
  } else {
    update[`rooms/${roomCode}/matches/${matchId}/settlement`] = {
      type: "push",
      fondoTotal, boteUsado: boteActual,
      participantes: participantes.length,
    };
    // bote intacto, nadie pierde
  }
  db.ref().update(update);
}

// ¿Soy el dueño (creador) de la sala?
function soyDueno() {
  return !!(roomData.meta && roomData.meta.owner && me && roomData.meta.owner.id === me.id);
}

// Reclamar una sala sin dueño (p. ej. salas creadas antes de esta función).
function reclamarSala() {
  if (roomData.meta && roomData.meta.owner) {
    return alert("La sala ya tiene dueño: " + roomData.meta.owner.name);
  }
  db.ref(`rooms/${roomCode}/meta/owner`)
    .transaction((actual) => (actual === null ? { id: me.id, name: me.name } : undefined))
    .then((res) => {
      if (res.committed) {
        alert("¡Listo! Ahora eres el creador de la sala 👑");
      } else {
        const o = res.snapshot.val();
        alert("Otro jugador la reclamó primero: " + (o && o.name));
      }
    })
    .catch((e) => alert("No se pudo reclamar: " + e.message));
}

// ============================================================
//   RENDER
// ============================================================
function render() {
  $("bote-monto").textContent = dinero(roomData.bote || 0);
  // Botón "Reclamar sala": solo si la sala no tiene dueño asignado
  $("btn-reclamar").hidden = !!(roomData.meta && roomData.meta.owner);
  renderMiembros();
  renderRanking();
  renderHistorial();
  renderPartidos();
}

// Historial de MIS apuestas, en orden cronológico, con monto acumulado corrido.
function calcularHistorial() {
  const arr = Object.values(roomData.matches || {});
  arr.sort((a, b) => (a.orden ?? a.createdAt ?? 0) - (b.orden ?? b.createdAt ?? 0));
  let acum = 0;
  const filas = [];
  arr.forEach((m) => {
    const p = (m.predictions || {})[me.id];
    if (!p) return; // solo los partidos en los que YO aposté
    const cerrado = m.status === "closed" && !!m.settlement;
    let net = null, gane = false;
    if (cerrado) {
      const s = m.settlement;
      if (s.type === "push") {
        net = 0;
      } else {
        net = -(m.stake || 0);
        if (s.type === "win" && (s.ganadores || []).some((g) => g.id === me.id)) {
          net += s.porGanador;
          gane = true;
        }
      }
      acum += net;
    }
    filas.push({
      local: m.local, visitante: m.visitante,
      miPred: `${p.local}-${p.visitante}`,
      result: m.result ? `${m.result.local}-${m.result.visitante}` : null,
      cerrado, net, gane, acumulado: cerrado ? acum : null,
    });
  });
  return filas;
}

function renderHistorial() {
  const ul = $("historial");
  ul.innerHTML = "";
  const filas = calcularHistorial();
  if (filas.length === 0) {
    ul.innerHTML = '<li class="empty">Aún no has apostado.</li>';
    return;
  }
  filas.reverse().forEach((f) => {
    const li = document.createElement("li");
    let pie;
    if (!f.cerrado) {
      pie = '<span class="hint">Pendiente</span>';
    } else {
      const sg = (n) => (n > 0 ? "+" : n < 0 ? "−" : "");
      const cl = (n) => (n > 0 ? "pos" : n < 0 ? "neg" : "cero");
      pie = `<span class="gan ${cl(f.net)}">${sg(f.net)}${dinero(Math.abs(f.net))}</span>` +
            ` · acum: <span class="gan ${cl(f.acumulado)}">${sg(f.acumulado)}${dinero(Math.abs(f.acumulado))}</span>`;
    }
    li.innerHTML = `
      <div class="hist-top"><strong>${esc(f.local)}</strong> <span class="vs">vs</span> <strong>${esc(f.visitante)}</strong></div>
      <div class="hist-mid">Mi marcador: <strong>${f.miPred}</strong>${f.result ? ` · Final: <strong>${f.result}</strong>${f.gane ? " 🏆" : ""}` : ""}</div>
      <div class="hist-bot">${pie}</div>`;
    ul.appendChild(li);
  });
}

// Calcula el neto (ganado - apostado) de cada jugador sobre los partidos cerrados.
function calcularRanking() {
  const acc = {};
  const asegurar = (id, name) => { if (!acc[id]) acc[id] = { name: name || "?", net: 0 }; };
  // Partir de los miembros para que todos aparezcan (aunque lleven 0)
  Object.entries(roomData.members || {}).forEach(([id, m]) => asegurar(id, m.name));

  Object.values(roomData.matches || {}).forEach((m) => {
    if (m.status !== "closed" || !m.settlement) return;
    const stake = m.stake || 0;
    const s = m.settlement;
    const ganadores = new Set((s.ganadores || []).map((g) => g.id));
    Object.entries(m.predictions || {}).forEach(([id, p]) => {
      asegurar(id, p.name);
      if (s.type === "push") return; // devuelto: nadie gana ni pierde
      acc[id].net -= stake; // cada participante apostó su monto
      if (s.type === "win" && ganadores.has(id)) acc[id].net += s.porGanador;
    });
  });
  return acc;
}

function renderRanking() {
  const ol = $("ranking-ganancias");
  ol.innerHTML = "";
  const acc = calcularRanking();
  const arr = Object.values(acc);
  if (arr.length === 0) {
    ol.innerHTML = '<li class="empty">Sin jugadores aún.</li>';
    return;
  }
  arr.sort((a, b) => b.net - a.net);
  arr.forEach((r) => {
    const li = document.createElement("li");
    const cls = r.net > 0 ? "pos" : r.net < 0 ? "neg" : "cero";
    const signo = r.net > 0 ? "+" : r.net < 0 ? "−" : "";
    li.innerHTML = `<span>${esc(r.name)}</span> <span class="gan ${cls}">${signo}${dinero(Math.abs(r.net))}</span>`;
    ol.appendChild(li);
  });
}

function renderMiembros() {
  const ul = $("lista-miembros");
  ul.innerHTML = "";
  const members = roomData.members || {};
  const arr = Object.entries(members);
  if (arr.length === 0) {
    ul.innerHTML = '<li class="empty">Nadie más por ahora. Comparte el código.</li>';
    return;
  }
  const ownerId = roomData.meta && roomData.meta.owner ? roomData.meta.owner.id : null;
  arr.sort((a, b) => (a[1].joinedAt || 0) - (b[1].joinedAt || 0));
  arr.forEach(([id, m]) => {
    const li = document.createElement("li");
    const yo = id === me.id ? " (tú)" : "";
    const corona = id === ownerId ? ' <span title="Creador de la sala">👑</span>' : "";
    li.innerHTML = `
      <span><span class="dot ${m.online ? "on" : "off"}"></span>${esc(m.name)}${yo}${corona}</span>`;
    ul.appendChild(li);
  });
}

function renderPartidos() {
  const cont = $("lista-partidos");
  cont.innerHTML = "";
  const matches = roomData.matches || {};
  const arr = Object.values(matches);
  if (arr.length === 0) {
    cont.innerHTML = '<p class="empty">No hay partidos todavía. Crea uno arriba.</p>';
    return;
  }
  // Prioridad: apostables primero, luego en juego, luego finalizados; dentro, cronológico.
  const prioridad = (m) => (m.status === "closed" ? 2 : yaInicio(m) ? 1 : 0);
  arr.sort((a, b) => {
    const d = prioridad(a) - prioridad(b);
    return d !== 0 ? d : (a.orden ?? a.createdAt ?? 0) - (b.orden ?? b.createdAt ?? 0);
  });
  arr.forEach((m) => cont.appendChild(cardPartido(m)));
}

function cardPartido(m) {
  const cerrado = m.status === "closed";
  const iniciado = !cerrado && yaInicio(m); // ya empezó pero aún no se cierra/reparte
  const preds = m.predictions || {};
  const nPred = Object.keys(preds).length;
  const bote = roomData.bote || 0;
  const fondo = nPred * (m.stake || 0) + bote;
  const miPred = preds[me.id];

  const art = document.createElement("article");
  art.className = "partido" + (cerrado ? " cerrada" : iniciado ? " enjuego" : "");
  art.dataset.id = m.id;

  // Cabecera
  const marcadorFinal = cerrado && m.result ? ` · Final ${m.result.local}-${m.result.visitante}` : "";
  const badgeTxt = cerrado ? "Finalizado" : iniciado ? "🔴 En juego" : "Abierto";
  const badgeCls = cerrado ? "cerrada" : iniciado ? "enjuego" : "";
  art.innerHTML = `
    <div class="partido-head">
      <h4>${esc(m.local)} <span class="vs">vs</span> ${esc(m.visitante)}</h4>
      <span class="badge ${badgeCls}">${badgeTxt}</span>
    </div>
    <p class="partido-info">${esc(m.fase)}${m.fecha ? " · 📅 " + esc(m.fecha) : ""}${m.sede ? " · 📍 " + esc(m.sede) : ""}</p>
    <p class="partido-info">${dinero(m.stake)} por persona · ${nPred} apuesta(s)${marcadorFinal}</p>
    <p class="fondo-info">Fondo en juego: <strong>${dinero(fondo)}</strong>${bote ? ` <span class="hint">(incluye bote ${dinero(bote)})</span>` : ""}</p>
  `;

  // Predicciones de todos (tiempo real)
  const predBox = document.createElement("div");
  predBox.className = "predicciones";
  const members = roomData.members || {};
  const ids = new Set([...Object.keys(members), ...Object.keys(preds)]);
  if (ids.size === 0) {
    predBox.innerHTML = '<span class="hint">Aún sin marcadores.</span>';
  } else {
    [...ids].forEach((id) => {
      const p = preds[id];
      const nombre = (p && p.name) || (members[id] && members[id].name) || "?";
      const acierto = cerrado && m.result && p && p.local === m.result.local && p.visitante === m.result.visitante;
      const chip = document.createElement("span");
      chip.className = "pred-chip" + (acierto ? " ganador" : "") + (p ? "" : " pendiente");
      chip.innerHTML = p
        ? `${esc(nombre)}: <strong>${p.local}-${p.visitante}</strong>${acierto ? " 🏆" : ""}`
        : `${esc(nombre)}: <em>sin marcador</em>`;
      predBox.appendChild(chip);
    });
  }
  art.appendChild(predBox);

  // Liquidación (si está cerrado)
  if (cerrado && m.settlement) {
    art.appendChild(bannerLiquidacion(m.settlement));
  }

  // Acciones (si está abierto)
  const dueno = soyDueno();
  let editor = null;
  if (!cerrado) {
    if (iniciado) {
      // Ya inició: apuestas cerradas. Se muestra el marcador propio (si lo hizo) pero no se puede editar.
      const aviso = document.createElement("p");
      aviso.className = "partido-info bloqueo";
      aviso.innerHTML = `🔴 Apuestas cerradas: el partido ya inició.${miPred ? ` Tu marcador: <strong>${miPred.local}-${miPred.visitante}</strong>` : " (no apostaste)"}`;
      art.appendChild(aviso);
    } else {
      art.appendChild(formPrediccion(m, miPred));
    }
    if (dueno) {
      art.appendChild(formCierre(m));
      editor = formEditar(m);
      art.appendChild(editor);
    } else if (!iniciado) {
      const nombreDueno = roomData.meta && roomData.meta.owner ? roomData.meta.owner.name : "el creador";
      const aviso = document.createElement("p");
      aviso.className = "partido-info bloqueo";
      aviso.innerHTML = `🔒 Solo <strong>${esc(nombreDueno)}</strong> (creador de la sala) puede cerrar este partido.`;
      art.appendChild(aviso);
    }
  }

  const acc = document.createElement("div");
  acc.className = "partido-acciones";
  if (editor) {
    const edit = document.createElement("button");
    edit.className = "ghost small";
    edit.textContent = "✏️ Editar";
    edit.onclick = () => { editor.hidden = !editor.hidden; };
    acc.appendChild(edit);
  }
  if (dueno) {
    const falta = msParaEliminar(m);
    if (falta > 0) {
      const horas = Math.ceil(falta / 3600000);
      const aviso = document.createElement("span");
      aviso.className = "hint candado";
      aviso.innerHTML = `🔒 Eliminable en ~${horas} h (1 día tras el cierre)`;
      acc.appendChild(aviso);
    } else {
      const del = document.createElement("button");
      del.className = "ghost small";
      del.textContent = "Eliminar partido";
      del.onclick = () => eliminarPartido(m.id);
      acc.appendChild(del);
    }
  }
  if (acc.children.length) art.appendChild(acc);

  return art;
}

function bannerLiquidacion(s) {
  const div = document.createElement("div");
  div.className = "liquidacion";
  if (s.type === "win") {
    const nombres = s.ganadores.map((g) => esc(g.name)).join(", ");
    div.innerHTML = `🏆 <strong>${nombres}</strong> ${s.ganadores.length > 1 ? "ganan" : "gana"}
      <strong>${dinero(s.porGanador)}</strong> cada uno
      <span class="hint">(fondo ${dinero(s.fondoTotal)}${s.sobrante ? `, sobrante ${dinero(s.sobrante)}` : ""})</span>`;
  } else if (s.type === "acumulado") {
    div.innerHTML = `😬 Nadie acertó. Se acumularon <strong>${dinero(s.acumuladoAlBote)}</strong> al bote para el próximo partido.`;
  } else {
    div.innerHTML = `↩️ Nadie acertó. Apuestas devueltas (push): nadie pierde.`;
  }
  return div;
}

function formPrediccion(m, miPred) {
  const wrap = document.createElement("div");
  wrap.className = "form-pred";
  wrap.innerHTML = `
    <span class="form-pred-label">Tu marcador:</span>
    <input type="number" class="score" min="0" value="${miPred ? miPred.local : ""}" placeholder="0" aria-label="${esc(m.local)}" />
    <span class="guion">-</span>
    <input type="number" class="score" min="0" value="${miPred ? miPred.visitante : ""}" placeholder="0" aria-label="${esc(m.visitante)}" />
    <button class="small">${miPred ? "Actualizar" : "Apostar"}</button>`;
  const [iL, iV] = wrap.querySelectorAll(".score");
  wrap.querySelector("button").onclick = () => {
    guardarPrediccion(m.id, Number(iL.value), Number(iV.value));
  };
  return wrap;
}

function formCierre(m) {
  const wrap = document.createElement("div");
  wrap.className = "form-cierre";
  wrap.innerHTML = `
    <span class="form-pred-label">Resultado real:</span>
    <input type="number" class="score" min="0" placeholder="0" aria-label="final ${esc(m.local)}" />
    <span class="guion">-</span>
    <input type="number" class="score" min="0" placeholder="0" aria-label="final ${esc(m.visitante)}" />
    <button class="small danger">Cerrar y repartir 🏁</button>`;
  const [iL, iV] = wrap.querySelectorAll(".score");
  wrap.querySelector("button").onclick = () => {
    if (iL.value === "" || iV.value === "") return alert("Ingresa el marcador final.");
    cerrarPartido(m.id, Number(iL.value), Number(iV.value));
  };
  return wrap;
}

const FASES = ["Fase de grupos", "Dieciseisavos", "Octavos de final", "Cuartos de final", "Semifinal", "Tercer puesto", "Final"];

function formEditar(m) {
  const wrap = document.createElement("div");
  wrap.className = "form-editar";
  wrap.hidden = true;
  const opciones = FASES.map((f) => `<option ${f === m.fase ? "selected" : ""}>${f}</option>`).join("");
  wrap.innerHTML = `
    <div class="row gap">
      <input type="text" class="ed-local" maxlength="24" placeholder="Local" value="${esc(m.local)}" />
      <input type="text" class="ed-visitante" maxlength="24" placeholder="Visitante" value="${esc(m.visitante)}" />
    </div>
    <div class="row gap">
      <select class="ed-fase">${opciones}</select>
      <input type="text" class="ed-fecha" maxlength="40" placeholder="Fecha" value="${esc(m.fecha || "")}" />
    </div>
    <div class="row gap">
      <input type="text" class="ed-sede" maxlength="40" placeholder="Sede" value="${esc(m.sede || "")}" />
      <button class="small">Guardar cambios</button>
    </div>`;
  wrap.querySelector("button").onclick = () => {
    editarPartido(m.id, {
      local: wrap.querySelector(".ed-local").value,
      visitante: wrap.querySelector(".ed-visitante").value,
      fase: wrap.querySelector(".ed-fase").value,
      fecha: wrap.querySelector(".ed-fecha").value,
      sede: wrap.querySelector(".ed-sede").value,
    });
  };
  return wrap;
}

// ============================================================
//   EVENTOS
// ============================================================
$("btn-entrar").onclick = onEntrar;
$("gate-codigo").addEventListener("keydown", (e) => { if (e.key === "Enter") onEntrar(); });
$("btn-generar-codigo").onclick = () => {
  $("gate-codigo").value = "WC26-" + Math.random().toString(36).slice(2, 6).toUpperCase();
};
$("btn-salir").onclick = salir;
$("btn-reclamar").onclick = reclamarSala;

// Tiempo real: cuando un partido llega a su hora de inicio, re-renderizar para cerrar
// sus apuestas. Solo re-renderiza si hace falta (no molesta mientras escribes un marcador).
setInterval(() => {
  if (!roomCode) return;
  const matches = roomData.matches || {};
  const hayQueBloquear = Object.values(matches).some((m) => {
    if (m.status === "closed" || !yaInicio(m)) return false;
    const card = document.querySelector(`.partido[data-id="${m.id}"]`);
    return card && card.querySelector(".form-pred"); // aún muestra el formulario de apostar
  });
  if (hayQueBloquear) render();
}, 15000);
$("btn-copiar").onclick = async () => {
  try {
    await navigator.clipboard.writeText(roomCode);
    $("btn-copiar").textContent = "✓ Copiado";
    setTimeout(() => ($("btn-copiar").textContent = "📋 Copiar código"), 1500);
  } catch { alert("Código de sala: " + roomCode); }
};
$("form-partido").addEventListener("submit", crearPartido);
$("btn-fixture").onclick = cargarFixture;
$("btn-eliminatorias").onclick = cargarEliminatorias;

// Arranque
init();
