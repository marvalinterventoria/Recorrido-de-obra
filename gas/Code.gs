/**
 * ============================================================================
 * SISTEMA DE CONTROL DE RECORRIDOS DE OBRA - BACKEND API (Google Apps Script)
 * ============================================================================
 * Hojas gestionadas automáticamente (4 hojas):
 *   1. Proyectos_Config : Configuración de proyectos, actividades y contratistas
 *   2. Unidades         : Torres, pisos y apartamentos generados por proyecto
 *   3. Revisiones_Log   : Historial cronológico de calificaciones, pendientes y fotos
 *   4. Config_Sistema   : Metadatos generales del sistema
 *
 * Seguridad:
 *   - Lectura pública (GET / POST action=bootstrap)
 *   - Escritura protegida por contraseña única validada en servidor (SHA-256 + HMAC token)
 *   - Control de concurrencia con LockService
 * ============================================================================
 */

const SHEETS = {
  PROYECTOS: 'Proyectos_Config',
  UNIDADES: 'Unidades',
  REVISIONES: 'Revisiones_Log',
  SISTEMA: 'Config_Sistema'
};

const HEADERS = {
  Proyectos_Config: [
    'ID_Proyecto',
    'Nombre',
    'Actividades_JSON',
    'Asignaciones_JSON',
    'Fecha_Creacion',
    'Activo'
  ],
  Unidades: [
    'ID_Apto',
    'ID_Proyecto',
    'Proyecto',
    'Torre',
    'Piso',
    'Apto',
    'Orden',
    'Activo'
  ],
  Revisiones_Log: [
    'ID_Registro',
    'Fecha_Hora',
    'ID_Proyecto',
    'Proyecto',
    'Torre',
    'Piso',
    'ID_Apto',
    'Apto',
    'Actividad',
    'Estado',
    'Contratista',
    'Fecha_Compromiso',
    'Comentario',
    'Fotos_JSON',
    'Inspector'
  ],
  Config_Sistema: [
    'Clave',
    'Valor',
    'Actualizado'
  ]
};

const ESTADOS_VALIDOS = ['Realizado', 'Pendiente', 'N/A'];
const DEFAULT_PASSWORD = 'admin123'; // Se puede cambiar desde el menú del Sheet o desde la App
const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 días de sesión en el dispositivo autorizado
const FOTOS_ROOT_FOLDER = 'Recorrido_Obra_Fotos';

/* ============================================================================
 * MENÚ EN GOOGLE SHEETS (Administración rápida)
 * ============================================================================ */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Recorrido de Obra')
    .addItem('1. Inicializar / Verificar hojas', 'menuInicializar')
    .addItem('2. Cambiar contraseña de edición', 'menuCambiarPassword')
    .addToUi();
}

function menuInicializar() {
  asegurarEstructura_();
  SpreadsheetApp.getUi().alert(
    'Base de datos lista.\n\n' +
    'Las 4 hojas (Proyectos_Config, Unidades, Revisiones_Log, Config_Sistema) están configuradas.\n' +
    'Si aún no has cambiado la contraseña de edición, la clave inicial es: ' + DEFAULT_PASSWORD
  );
}

function menuCambiarPassword() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt(
    'Cambiar contraseña de edición',
    'Ingresa la nueva contraseña única que se pedirá en la Web App para editar:',
    ui.ButtonSet.OK_CANCEL
  );
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const nueva = String(res.getResponseText() || '').trim();
  if (nueva.length < 4) {
    ui.alert('La contraseña debe tener al menos 4 caracteres.');
    return;
  }
  guardarPassword_(nueva);
  ui.alert('Contraseña actualizada correctamente. Los dispositivos deberán volver a ingresarla.');
}

/* ============================================================================
 * ENDPOINTS HTTP (Conexión con GitHub Pages sin errores CORS)
 * ============================================================================ */
function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || 'bootstrap';
    if (action === 'ping') {
      return jsonResponse_({ ok: true, status: 'online', timestamp: ahoraStr_() });
    }
    if (action === 'bootstrap') {
      return jsonResponse_({ ok: true, data: obtenerBootstrap_() });
    }
    return jsonResponse_({ ok: false, error: 'Acción GET no soportada: ' + action });
  } catch (err) {
    return jsonResponse_({ ok: false, error: err.message || String(err) });
  }
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const body = JSON.parse(raw);
    const action = body.action || '';

    // Acciones públicas (no requieren token de edición)
    if (action === 'bootstrap') {
      return jsonResponse_({ ok: true, data: obtenerBootstrap_() });
    }
    if (action === 'login') {
      return jsonResponse_(procesarLogin_(body.password, body.inspector));
    }
    if (action === 'verifyToken') {
      const v = validarToken_(body.token);
      return jsonResponse_({ ok: true, valid: v.valid, inspector: v.inspector || '' });
    }

    // Todas las demás acciones requieren token válido de edición
    const auth = validarToken_(body.token);
    if (!auth.valid) {
      return jsonResponse_({
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Sesión de edición no válida o expirada. Ingresa nuevamente la contraseña.'
      });
    }

    // Subida de foto individual (fuera del lock de hojas para no bloquear escrituras rápidas)
    if (action === 'uploadPhoto') {
      const foto = subirFotoDrive_(body);
      return jsonResponse_({ ok: true, photo: foto });
    }

    // Operaciones que escriben en Google Sheets usan LockService
    const lock = LockService.getScriptLock();
    lock.waitLock(25000);
    try {
      asegurarEstructura_();

      switch (action) {
        case 'createProject':
          return jsonResponse_({ ok: true, data: crearProyecto_(body.payload, auth.inspector) });

        case 'updateProjectConfig':
          return jsonResponse_({ ok: true, data: actualizarProyectoConfig_(body.payload) });

        case 'addTower':
          return jsonResponse_({ ok: true, data: agregarTorre_(body.payload) });

        case 'toggleUnits':
          return jsonResponse_({ ok: true, data: actualizarEstadoUnidades_(body.payload) });

        case 'saveReviews':
          return jsonResponse_({ ok: true, data: guardarRevisionesLote_(body.payload, auth.inspector) });

        case 'changePassword':
          return jsonResponse_(cambiarPasswordDesdeApp_(body.currentPassword, body.newPassword, body.inspector));

        default:
          return jsonResponse_({ ok: false, error: 'Acción POST desconocida: ' + action });
      }
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return jsonResponse_({ ok: false, error: err.message || String(err) });
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ============================================================================
 * INICIALIZACIÓN AUTOMÁTICA DE LA BASE DE DATOS
 * ============================================================================ */
function asegurarEstructura_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(HEADERS).forEach(nombreHoja => {
    let sh = ss.getSheetByName(nombreHoja);
    const cols = HEADERS[nombreHoja];
    if (!sh) {
      sh = ss.insertSheet(nombreHoja);
      sh.getRange(1, 1, 1, cols.length).setValues([cols]);
      sh.getRange(1, 1, 1, cols.length)
        .setFontWeight('bold')
        .setBackground('#0a2540')
        .setFontColor('#ffffff');
      sh.setFrozenRows(1);
    } else if (sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, cols.length).setValues([cols]);
      sh.setFrozenRows(1);
    }
  });

  // Asegurar contraseña y secreto de tokens en ScriptProperties
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('TOKEN_SECRET')) {
    props.setProperty('TOKEN_SECRET', Utilities.getUuid() + '_' + Date.now());
  }
  if (!props.getProperty('EDIT_PASSWORD_HASH')) {
    props.setProperty('EDIT_PASSWORD_HASH', sha256_(DEFAULT_PASSWORD));
  }
}

/* ============================================================================
 * AUTENTICACIÓN Y TOKENS (Contraseña única en servidor)
 * ============================================================================ */
function sha256_(texto) {
  const raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, texto, Utilities.Charset.UTF_8);
  return raw.map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

function hmac_(mensaje, secreto) {
  const sig = Utilities.computeHmacSha256Signature(mensaje, secreto, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(sig);
}

function guardarPassword_(nuevaPassword) {
  const props = PropertiesService.getScriptProperties();
  props.setProperty('EDIT_PASSWORD_HASH', sha256_(nuevaPassword));
  // Rotar TOKEN_SECRET invalida tokens anteriores automáticamente
  props.setProperty('TOKEN_SECRET', Utilities.getUuid() + '_' + Date.now());
  registrarConfigSistema_('PASSWORD_ACTUALIZADO', ahoraStr_());
}

function verificarPassword_(password) {
  asegurarEstructura_();
  const props = PropertiesService.getScriptProperties();
  const guardado = props.getProperty('EDIT_PASSWORD_HASH') || sha256_(DEFAULT_PASSWORD);
  return sha256_(String(password || '')) === guardado;
}

function generarToken_(inspector) {
  const props = PropertiesService.getScriptProperties();
  const secret = props.getProperty('TOKEN_SECRET');
  const payloadObj = {
    ins: String(inspector || 'Inspector').trim() || 'Inspector',
    exp: Date.now() + TOKEN_TTL_MS
  };
  const payloadB64 = Utilities.base64EncodeWebSafe(JSON.stringify(payloadObj));
  const firma = hmac_(payloadB64, secret);
  return payloadB64 + '.' + firma;
}

function validarToken_(token) {
  if (!token || typeof token !== 'string' || token.indexOf('.') < 0) {
    return { valid: false };
  }
  try {
    asegurarEstructura_();
    const partes = token.split('.');
    const payloadB64 = partes[0];
    const firmaRecibida = partes[1];
    const secret = PropertiesService.getScriptProperties().getProperty('TOKEN_SECRET');
    const firmaEsperada = hmac_(payloadB64, secret);
    if (firmaRecibida !== firmaEsperada) return { valid: false };

    const jsonStr = Utilities.newBlob(Utilities.base64DecodeWebSafe(payloadB64)).getDataAsString();
    const payload = JSON.parse(jsonStr);
    if (!payload.exp || Date.now() > payload.exp) return { valid: false };
    return { valid: true, inspector: payload.ins || 'Inspector' };
  } catch (e) {
    return { valid: false };
  }
}

function procesarLogin_(password, inspector) {
  if (!verificarPassword_(password)) {
    return { ok: false, error: 'Contraseña incorrecta.' };
  }
  const nombre = String(inspector || '').trim() || 'Inspector';
  const token = generarToken_(nombre);
  return { ok: true, token: token, inspector: nombre };
}

function cambiarPasswordDesdeApp_(actual, nueva, inspector) {
  if (!verificarPassword_(actual)) {
    return { ok: false, error: 'La contraseña actual no coincide.' };
  }
  const limpia = String(nueva || '').trim();
  if (limpia.length < 4) {
    return { ok: false, error: 'La nueva contraseña debe tener mínimo 4 caracteres.' };
  }
  guardarPassword_(limpia);
  const nuevoToken = generarToken_(inspector);
  return { ok: true, token: nuevoToken };
}

/* ============================================================================
 * LECTURA INTEGRAL (BOOTSTRAP)
 * ============================================================================ */
function obtenerBootstrap_() {
  asegurarEstructura_();

  const proyectosRows = leerTabla_(SHEETS.PROYECTOS);
  const unidadesRows = leerTabla_(SHEETS.UNIDADES);
  const revisionesRows = leerTabla_(SHEETS.REVISIONES);

  const proyectos = proyectosRows
    .filter(p => String(p.Activo).toUpperCase() !== 'FALSE')
    .map(p => ({
      id: p.ID_Proyecto,
      nombre: p.Nombre,
      actividades: parseJsonSeguro_(p.Actividades_JSON, []),
      asignaciones: parseJsonSeguro_(p.Asignaciones_JSON, { General: {} }),
      fechaCreacion: p.Fecha_Creacion
    }));

  const proyectosActivosSet = new Set(proyectos.map(p => p.id));

  const unidades = unidadesRows
    .filter(u => proyectosActivosSet.has(u.ID_Proyecto))
    .map(u => ({
      id: u.ID_Apto,
      proyectoId: u.ID_Proyecto,
      proyecto: u.Proyecto,
      torre: u.Torre,
      piso: String(u.Piso),
      apto: String(u.Apto),
      orden: Number(u.Orden) || 0,
      activo: String(u.Activo).toUpperCase() !== 'FALSE'
    }));

  const revisiones = revisionesRows
    .filter(r => proyectosActivosSet.has(r.ID_Proyecto))
    .map((r, idx) => ({
      id: r.ID_Registro,
      seq: idx,
      fechaHora: r.Fecha_Hora,
      proyectoId: r.ID_Proyecto,
      proyecto: r.Proyecto,
      torre: r.Torre,
      piso: String(r.Piso),
      aptoId: r.ID_Apto,
      apto: String(r.Apto),
      actividad: r.Actividad,
      estado: r.Estado,
      contratista: r.Contratista || '',
      fechaCompromiso: r.Fecha_Compromiso ? String(r.Fecha_Compromiso).substring(0, 10) : '',
      comentario: r.Comentario || '',
      fotos: parseJsonSeguro_(r.Fotos_JSON, []),
      inspector: r.Inspector || ''
    }));

  return {
    serverTime: ahoraStr_(),
    today: hoyStr_(),
    proyectos: proyectos,
    unidades: unidades,
    revisiones: revisiones
  };
}

/* ============================================================================
 * GESTIÓN DE PROYECTOS, TORRES Y APARTAMENTOS
 * ============================================================================ */
function crearProyecto_(payload) {
  if (!payload || !payload.nombre) {
    throw new Error('El nombre del proyecto es obligatorio.');
  }
  const nombre = String(payload.nombre).trim();
  const existentes = leerTabla_(SHEETS.PROYECTOS);
  if (existentes.some(p => norm_(p.Nombre) === norm_(nombre) && String(p.Activo).toUpperCase() !== 'FALSE')) {
    throw new Error('Ya existe un proyecto activo con el nombre "' + nombre + '".');
  }

  const actividades = Array.isArray(payload.actividades) && payload.actividades.length
    ? uniqLimpio_(payload.actividades)
    : ['Remates', 'Mampostería interna', 'Mampostería externa', 'Pañete', 'Cargue de piso', 'Enchape'];

  const asignaciones = payload.asignaciones && typeof payload.asignaciones === 'object'
    ? payload.asignaciones
    : { General: {} };

  const idProyecto = 'PRJ_' + Utilities.getUuid().substring(0, 8).toUpperCase();
  const ahora = ahoraStr_();

  const shProy = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.PROYECTOS);
  shProy.appendRow([
    idProyecto,
    nombre,
    JSON.stringify(actividades),
    JSON.stringify(asignaciones),
    ahora,
    true
  ]);

  // Generar torres iniciales incluidas en la creación
  const torresInput = Array.isArray(payload.torres) ? payload.torres : [];
  let nuevasUnidades = [];
  torresInput.forEach(tCfg => {
    const filas = construirFilasUnidades_(idProyecto, nombre, tCfg);
    nuevasUnidades = nuevasUnidades.concat(filas);
  });

  if (nuevasUnidades.length) {
    const shUni = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.UNIDADES);
    shUni.getRange(shUni.getLastRow() + 1, 1, nuevasUnidades.length, HEADERS.Unidades.length)
      .setValues(nuevasUnidades);
  }

  return obtenerBootstrap_();
}

function actualizarProyectoConfig_(payload) {
  const idProyecto = payload && payload.proyectoId;
  if (!idProyecto) throw new Error('Falta ID_Proyecto.');

  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.PROYECTOS);
  const data = sh.getDataRange().getValues();
  let filaIdx = -1;
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]) === idProyecto) {
      filaIdx = i + 1;
      break;
    }
  }
  if (filaIdx < 0) throw new Error('Proyecto no encontrado.');

  const nombreActual = String(data[filaIdx - 1][1]);
  const nuevoNombre = payload.nombre ? String(payload.nombre).trim() : nombreActual;
  const actividades = Array.isArray(payload.actividades) && payload.actividades.length
    ? uniqLimpio_(payload.actividades)
    : parseJsonSeguro_(data[filaIdx - 1][2], []);
  const asignaciones = payload.asignaciones && typeof payload.asignaciones === 'object'
    ? payload.asignaciones
    : parseJsonSeguro_(data[filaIdx - 1][3], { General: {} });

  sh.getRange(filaIdx, 2, 1, 3).setValues([[
    nuevoNombre,
    JSON.stringify(actividades),
    JSON.stringify(asignaciones)
  ]]);

  // Si cambió el nombre del proyecto, sincronizar columna legible en Unidades
  if (nuevoNombre !== nombreActual) {
    const shU = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.UNIDADES);
    if (shU.getLastRow() > 1) {
      const vals = shU.getRange(2, 1, shU.getLastRow() - 1, 3).getValues();
      let cambio = false;
      vals.forEach(r => {
        if (String(r[1]) === idProyecto) {
          r[2] = nuevoNombre;
          cambio = true;
        }
      });
      if (cambio) shU.getRange(2, 1, vals.length, 3).setValues(vals);
    }
  }

  return obtenerBootstrap_();
}

function agregarTorre_(payload) {
  const idProyecto = payload && payload.proyectoId;
  const torreCfg = payload && payload.torre;
  if (!idProyecto || !torreCfg || !torreCfg.nombre) {
    throw new Error('Datos de proyecto o torre incompletos.');
  }

  const proyectos = leerTabla_(SHEETS.PROYECTOS);
  const proy = proyectos.find(p => p.ID_Proyecto === idProyecto);
  if (!proy) throw new Error('Proyecto no encontrado.');

  const nombreTorre = String(torreCfg.nombre).trim();
  const unidadesActuales = leerTabla_(SHEETS.UNIDADES);
  const existeTorre = unidadesActuales.some(
    u => u.ID_Proyecto === idProyecto && norm_(u.Torre) === norm_(nombreTorre)
  );
  if (existeTorre) {
    throw new Error('La torre "' + nombreTorre + '" ya existe en este proyecto.');
  }

  const filas = construirFilasUnidades_(idProyecto, proy.Nombre, torreCfg);
  if (!filas.length) {
    throw new Error('La configuración de la torre no generó ningún apartamento.');
  }

  const shUni = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.UNIDADES);
  shUni.getRange(shUni.getLastRow() + 1, 1, filas.length, HEADERS.Unidades.length).setValues(filas);

  // Si la nueva torre trae asignaciones específicas de contratista, guardarlas
  if (torreCfg.asignacionesTorre && Object.keys(torreCfg.asignacionesTorre).length > 0) {
    const asigActual = parseJsonSeguro_(proy.Asignaciones_JSON, { General: {} });
    asigActual[nombreTorre] = torreCfg.asignacionesTorre;
    actualizarProyectoConfig_({
      proyectoId: idProyecto,
      asignaciones: asigActual
    });
  }

  return obtenerBootstrap_();
}

/**
 * Construye las filas de Unidades para una torre.
 * Soporta:
 *  - pisos: cantidad total de pisos (1..N) o pisoInicial..pisoFinal
 *  - aptosPorPiso: ej. 4 -> 101..104, 201..204, 1001..1004
 *  - inicioConsecutivo: por defecto 1 (ej. 01, 02...)
 *  - modoPiso1: 'todos' | 'excluir_todo' | 'seleccionar'
 *  - aptosPiso1Activos: array de aptos del piso 1 que SÍ aplican (cuando modoPiso1 === 'seleccionar')
 *  - unidadesPersonalizadas: si el cliente envía la previsualización exacta ya revisada
 */
function construirFilasUnidades_(idProyecto, nombreProyecto, tCfg) {
  const nombreTorre = String(tCfg.nombre || 'Torre 1').trim();
  const slugTorre = slug_(nombreTorre);

  if (Array.isArray(tCfg.unidadesPersonalizadas) && tCfg.unidadesPersonalizadas.length > 0) {
    return tCfg.unidadesPersonalizadas.map((u, idx) => {
      const pisoNum = Number(u.piso) || 1;
      const aptoStr = String(u.apto).trim();
      const idApto = idProyecto + '__' + slugTorre + '__' + slug_(aptoStr);
      const orden = (pisoNum * 1000) + (idx + 1);
      const activo = u.activo !== false;
      return [idApto, idProyecto, nombreProyecto, nombreTorre, String(pisoNum), aptoStr, orden, activo];
    });
  }

  const pisoInicial = Math.max(1, Number(tCfg.pisoInicial) || 1);
  const pisoFinal = Math.max(pisoInicial, Number(tCfg.cantidadPisos || tCfg.pisoFinal) || 1);
  const aptosPorPiso = Math.max(1, Number(tCfg.aptosPorPiso) || 1);
  const inicioConsec = Math.max(1, Number(tCfg.inicioConsecutivo) || 1);
  const modoPiso1 = tCfg.modoPiso1 || 'todos'; // 'todos' | 'excluir_todo' | 'seleccionar'
  const piso1Set = new Set((tCfg.aptosPiso1Activos || []).map(String));

  const filas = [];
  for (let piso = pisoInicial; piso <= pisoFinal; piso++) {
    if (piso === 1 && modoPiso1 === 'excluir_todo') {
      continue;
    }
    for (let c = 0; c < aptosPorPiso; c++) {
      const numConsec = inicioConsec + c;
      const sufijo = aptosPorPiso >= 100
        ? String(numConsec).padStart(3, '0')
        : String(numConsec).padStart(2, '0');
      const aptoStr = String(piso) + sufijo;
      let activo = true;
      if (piso === 1 && modoPiso1 === 'seleccionar') {
        activo = piso1Set.has(aptoStr);
      }
      const idApto = idProyecto + '__' + slugTorre + '__' + slug_(aptoStr);
      const orden = (piso * 1000) + numConsec;
      filas.push([idApto, idProyecto, nombreProyecto, nombreTorre, String(piso), aptoStr, orden, activo]);
    }
  }
  return filas;
}

function actualizarEstadoUnidades_(payload) {
  const cambios = (payload && Array.isArray(payload.cambios)) ? payload.cambios : [];
  if (!cambios.length) return obtenerBootstrap_();

  const mapa = {};
  cambios.forEach(c => { mapa[c.aptoId] = Boolean(c.activo); });

  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.UNIDADES);
  if (sh.getLastRow() <= 1) return obtenerBootstrap_();

  const rango = sh.getRange(2, 1, sh.getLastRow() - 1, HEADERS.Unidades.length);
  const vals = rango.getValues();
  vals.forEach(r => {
    const id = String(r[0]);
    if (Object.prototype.hasOwnProperty.call(mapa, id)) {
      r[7] = mapa[id];
    }
  });
  rango.setValues(vals);
  return obtenerBootstrap_();
}

/* ============================================================================
 * GUARDADO DE REVISIONES EN LOTE (Rápido y con historial cronológico)
 * ============================================================================ */
function guardarRevisionesLote_(payload, inspectorToken) {
  const items = (payload && Array.isArray(payload.items)) ? payload.items : [];
  if (!items.length) return { savedIds: [] };

  // Indexar unidades para completar datos desnormalizados de forma confiable
  const unidades = leerTabla_(SHEETS.UNIDADES);
  const uMap = {};
  unidades.forEach(u => { uMap[u.ID_Apto] = u; });

  const shRev = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.REVISIONES);
  const ahora = ahoraStr_();
  const filasNuevas = [];
  const savedRecords = [];

  items.forEach(it => {
    const estado = String(it.estado || '').trim();
    if (ESTADOS_VALIDOS.indexOf(estado) < 0) {
      throw new Error('Estado inválido: ' + estado);
    }
    const u = uMap[it.aptoId];
    if (!u) {
      throw new Error('Apartamento no encontrado: ' + it.aptoId);
    }
    const idReg = it.id || ('REV_' + Utilities.getUuid().substring(0, 12).toUpperCase());
    const fechaHora = it.fechaHoraCliente && /^\d{4}-\d{2}-\d{2}/.test(it.fechaHoraCliente)
      ? it.fechaHoraCliente
      : ahora;
    const inspector = String(it.inspector || inspectorToken || 'Inspector').trim();
    const contratista = String(it.contratista || '').trim();
    const fechaComp = estado === 'Pendiente' && it.fechaCompromiso
      ? String(it.fechaCompromiso).substring(0, 10)
      : '';
    const comentario = String(it.comentario || '').trim();
    const fotos = Array.isArray(it.fotos) ? it.fotos : [];

    filasNuevas.push([
      idReg,
      fechaHora,
      u.ID_Proyecto,
      u.Proyecto,
      u.Torre,
      String(u.Piso),
      u.ID_Apto,
      String(u.Apto),
      String(it.actividad || '').trim(),
      estado,
      contratista,
      fechaComp,
      comentario,
      JSON.stringify(fotos),
      inspector
    ]);

    savedRecords.push({
      id: idReg,
      fechaHora: fechaHora,
      proyectoId: u.ID_Proyecto,
      proyecto: u.Proyecto,
      torre: u.Torre,
      piso: String(u.Piso),
      aptoId: u.ID_Apto,
      apto: String(u.Apto),
      actividad: String(it.actividad || '').trim(),
      estado: estado,
      contratista: contratista,
      fechaCompromiso: fechaComp,
      comentario: comentario,
      fotos: fotos,
      inspector: inspector
    });
  });

  shRev.getRange(shRev.getLastRow() + 1, 1, filasNuevas.length, HEADERS.Revisiones_Log.length)
    .setValues(filasNuevas);

  return {
    savedCount: filasNuevas.length,
    records: savedRecords
  };
}

/* ============================================================================
 * SUBIDA DE FOTOS A GOOGLE DRIVE (Organizadas por Proyecto / Torre / Apto)
 * ============================================================================ */
function subirFotoDrive_(body) {
  const base64 = body.base64Data;
  if (!base64) throw new Error('No se recibió contenido de imagen.');

  const mimeType = body.mimeType || 'image/jpeg';
  const proyecto = limpiarNombreCarpeta_(body.proyecto || 'General');
  const torre = limpiarNombreCarpeta_(body.torre || 'Torre');
  const apto = limpiarNombreCarpeta_(body.apto || 'Apto');
  const actividad = limpiarNombreCarpeta_(body.actividad || 'Actividad');

  // Carpeta raíz junto al archivo de Google Sheets
  const ssFile = DriveApp.getFileById(SpreadsheetApp.getActiveSpreadsheet().getId());
  const parentIter = ssFile.getParents();
  const baseParent = parentIter.hasNext() ? parentIter.next() : DriveApp.getRootFolder();

  const fRoot = obtenerOCrearSubcarpeta_(baseParent, FOTOS_ROOT_FOLDER);
  const fProy = obtenerOCrearSubcarpeta_(fRoot, proyecto);
  const fTorre = obtenerOCrearSubcarpeta_(fProy, torre);
  const fApto = obtenerOCrearSubcarpeta_(fTorre, 'Apto_' + apto);

  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd_HHmmss');
  const fileName = actividad + '_' + stamp + '.jpg';

  const bytes = Utilities.base64Decode(base64);
  const blob = Utilities.newBlob(bytes, mimeType, fileName);
  const file = fApto.createFile(blob);

  // Permitir visualización mediante enlace para quienes consultan la app en modo lectura
  try {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (e) {
    // En cuentas Google Workspace con políticas estrictas de dominio puede limitarse al dominio
  }

  const fileId = file.getId();
  return {
    id: fileId,
    nombre: fileName,
    url: 'https://drive.google.com/file/d/' + fileId + '/view',
    thumbUrl: 'https://drive.google.com/thumbnail?id=' + fileId + '&sz=w800'
  };
}

function obtenerOCrearSubcarpeta_(padre, nombre) {
  const it = padre.getFoldersByName(nombre);
  return it.hasNext() ? it.next() : padre.createFolder(nombre);
}

/* ============================================================================
 * UTILIDADES INTERNAS
 * ============================================================================ */
function leerTabla_(nombreHoja) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(nombreHoja);
  if (!sh || sh.getLastRow() <= 1) return [];
  const vals = sh.getDataRange().getValues();
  const headers = vals.shift();
  const tz = Session.getScriptTimeZone();

  return vals
    .filter(r => r.some(c => c !== '' && c !== null))
    .map(r => {
      const obj = {};
      headers.forEach((h, i) => {
        const v = r[i];
        if (v instanceof Date) {
          obj[h] = h === 'Fecha_Compromiso'
            ? Utilities.formatDate(v, tz, 'yyyy-MM-dd')
            : Utilities.formatDate(v, tz, 'yyyy-MM-dd HH:mm:ss');
        } else {
          obj[h] = v;
        }
      });
      return obj;
    });
}

function registrarConfigSistema_(clave, valor) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.SISTEMA);
  if (!sh) return;
  sh.appendRow([clave, valor, ahoraStr_()]);
}

function parseJsonSeguro_(str, fallback) {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch (e) {
    return fallback;
  }
}

function ahoraStr_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
}

function hoyStr_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

function norm_(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function slug_(s) {
  return norm_(s).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'x';
}

function limpiarNombreCarpeta_(s) {
  return String(s || '').replace(/[\/\\:*?"<>|]+/g, '-').trim() || 'Item';
}

function uniqLimpio_(arr) {
  const vistos = new Set();
  const out = [];
  arr.forEach(x => {
    const limpio = String(x || '').trim();
    const clave = norm_(limpio);
    if (limpio && !vistos.has(clave)) {
      vistos.add(clave);
      out.push(limpio);
    }
  });
  return out;
}
