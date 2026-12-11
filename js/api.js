/**
 * Capa de comunicación con Google Apps Script + Modo Local de prueba instantánea
 * y utilidades de compresión de fotografías en el navegador.
 */
(function () {
  const LS_KEYS = {
    AUTH_TOKEN: 'ro_auth_token',
    INSPECTOR: 'ro_inspector_name',
    DEMO_DB: 'ro_demo_db_v1',
    DEMO_PWD: 'ro_demo_pwd_v1',
    DEMO_MASTER_PWD: 'ro_demo_master_pwd_v1'
  };

  // La URL de Apps Script proviene exclusivamente del código (js/config.js)
  function getApiUrl() {
    return (window.APP_CONFIG && window.APP_CONFIG.API_URL || '').trim();
  }

  function isLocalMode() {
    return !getApiUrl();
  }

  function getStoredAuth() {
    return {
      token: localStorage.getItem(LS_KEYS.AUTH_TOKEN) || '',
      inspector: localStorage.getItem(LS_KEYS.INSPECTOR) || ''
    };
  }

  function saveAuth(token, inspector) {
    if (token) localStorage.setItem(LS_KEYS.AUTH_TOKEN, token);
    else localStorage.removeItem(LS_KEYS.AUTH_TOKEN);
    if (inspector) localStorage.setItem(LS_KEYS.INSPECTOR, inspector);
  }

  function clearAuth() {
    localStorage.removeItem(LS_KEYS.AUTH_TOKEN);
  }

  /**
   * Petición POST estándar hacia Google Apps Script usando text/plain
   * para evitar bloqueos preflight CORS desde GitHub Pages.
   */
  async function requestGas(action, extraBody = {}) {
    const auth = getStoredAuth();
    const payload = Object.assign({ action, token: auth.token }, extraBody);
    const url = getApiUrl();

    let json;
    if (!url) {
      json = await localBackend(action, payload);
    } else {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8'
        },
        body: JSON.stringify(payload),
        redirect: 'follow'
      });

      if (!response.ok) {
        throw new Error('Error HTTP ' + response.status + ' al conectar con Apps Script.');
      }

      json = await response.json();
    }

    if (!json.ok) {
      const err = new Error(json.error || 'Error desconocido en el servidor.');
      err.code = json.code || 'ERROR';
      throw err;
    }
    return json;
  }

  /**
   * Comprime una imagen capturada desde el celular usando <canvas>
   * Devuelve { base64Data, dataUrl, mimeType, width, height }
   */
  function compressImageFile(file) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type.startsWith('image/')) {
        reject(new Error('El archivo seleccionado no es una imagen válida.'));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
      reader.onload = ev => {
        const img = new Image();
        img.onerror = () => reject(new Error('Formato de imagen no soportado.'));
        img.onload = () => {
          const maxDim = (window.APP_CONFIG && window.APP_CONFIG.MAX_PHOTO_DIMENSION) || 1280;
          const quality = (window.APP_CONFIG && window.APP_CONFIG.PHOTO_JPEG_QUALITY) || 0.78;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width >= height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          const base64Data = dataUrl.split(',')[1];
          resolve({
            base64Data,
            dataUrl,
            mimeType: 'image/jpeg',
            width,
            height
          });
        };
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    });
  }

  /* ==========================================================================
   * ALMACÉN INDEXEDDB PARA FOTOS 100% OFFLINE EN OBRA
   * ========================================================================== */
  const IDB_NAME = 'ro_offline_photos_db';
  const IDB_STORE = 'photos';

  function openPhotoIdb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('IndexedDB no disponible'));
        return;
      }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = e => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = e => resolve(e.target.result);
      req.onerror = () => reject(req.error || new Error('No se pudo abrir IndexedDB'));
    });
  }

  async function saveOfflinePhoto(photoPayload) {
    const id = 'OFFLINE_IMG_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7).toUpperCase();
    const dataUrl = 'data:' + (photoPayload.mimeType || 'image/jpeg') + ';base64,' + photoPayload.base64Data;
    const ruta = [
      'Recorrido_Obra_Fotos',
      photoPayload.actividad || 'Actividad',
      photoPayload.proyecto || 'Proyecto',
      photoPayload.torre || 'Torre',
      'Piso_' + (photoPayload.piso || '1'),
      'Apto_' + (photoPayload.apto || 'Apto')
    ].join('/');
    const nombre = 'Apto' + (photoPayload.apto || '') + '_' + (photoPayload.actividad || 'foto') + '.jpg';

    const db = await openPhotoIdb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put({
        id,
        payload: photoPayload,
        dataUrl,
        nombre,
        ruta,
        createdAt: Date.now()
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();

    return {
      id,
      nombre,
      ruta,
      offline: true,
      url: dataUrl,
      thumbUrl: dataUrl,
      fullUrl: dataUrl
    };
  }

  async function getOfflinePhotoRecord(id) {
    try {
      const db = await openPhotoIdb();
      const rec = await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return rec;
    } catch (e) {
      return null;
    }
  }

  async function deleteOfflinePhotoRecord(id) {
    try {
      const db = await openPhotoIdb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch (e) {}
  }

  // Caché en memoria de vistas previas locales para evitar re-descargar fotos recién tomadas
  window.__RO_LOCAL_PHOTO_CACHE__ = window.__RO_LOCAL_PHOTO_CACHE__ || {};
  const bgPhotoUploads = {};

  /**
   * Guarda la foto al instante (~15 ms) en IndexedDB para no bloquear el botón Guardar,
   * e inicia en paralelo la pre-subida silenciosa a Google Drive en segundo plano.
   */
  async function stagePhotoFast(photoPayload) {
    if (isLocalMode()) {
      return localBackend('uploadPhoto', photoPayload);
    }
    const stagedPhoto = await saveOfflinePhoto(photoPayload);
    window.__RO_LOCAL_PHOTO_CACHE__[stagedPhoto.id] = stagedPhoto.url;

    // Iniciar subida anticipada en segundo plano sin bloquear al usuario
    if (navigator.onLine !== false) {
      startBackgroundUpload(stagedPhoto.id, photoPayload, stagedPhoto.url);
    }
    return { ok: true, staged: true, queuedOffline: navigator.onLine === false, photo: stagedPhoto };
  }

  function startBackgroundUpload(tempId, photoPayload, previewDataUrl) {
    if (bgPhotoUploads[tempId]) return bgPhotoUploads[tempId];
    const p = requestGas('uploadPhoto', photoPayload)
      .then(async res => {
        if (res && res.photo && res.photo.id) {
          if (previewDataUrl) {
            window.__RO_LOCAL_PHOTO_CACHE__[res.photo.id] = previewDataUrl;
          }
          await deleteOfflinePhotoRecord(tempId);
          return res.photo;
        }
        throw new Error('Respuesta de foto incompleta');
      })
      .catch(err => {
        delete bgPhotoUploads[tempId];
        throw err;
      });
    // Evitar UnhandledPromiseRejection si aún no se consume desde flushQueue
    p.catch(() => {});
    bgPhotoUploads[tempId] = p;
    return p;
  }

  /**
   * Resuelve una foto temporal OFFLINE_IMG_... hacia su objeto definitivo de Google Drive,
   * reutilizando la pre-subida en curso si ya había comenzado mientras el usuario escribía.
   */
  async function resolveStagedPhotoToDrive(tempId) {
    if (bgPhotoUploads[tempId]) {
      const donePhoto = await bgPhotoUploads[tempId];
      delete bgPhotoUploads[tempId];
      return donePhoto;
    }
    const rec = await getOfflinePhotoRecord(tempId);
    if (!rec || !rec.payload) return null;
    const donePhoto = await startBackgroundUpload(tempId, rec.payload, rec.dataUrl);
    delete bgPhotoUploads[tempId];
    return donePhoto;
  }

  /**
   * Intenta subir la foto a Drive; si no hay señal o falla la red,
   * la guarda en IndexedDB para subirla automáticamente cuando regrese la conexión.
   */
  async function uploadOrQueuePhoto(photoPayload) {
    return stagePhotoFast(photoPayload);
  }

  /* ==========================================================================
   * SIMULADOR LOCAL (Permite usar y probar toda la lógica sin desplegar aún)
   * ========================================================================== */
  function nowStr() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return (
      d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
    );
  }

  function todayStr() {
    return nowStr().substring(0, 10);
  }

  function slug(s) {
    return String(s || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'x';
  }

  function getDemoDb() {
    const raw = localStorage.getItem(LS_KEYS.DEMO_DB);
    if (raw) {
      try { return JSON.parse(raw); } catch (e) {}
    }
    const empty = { proyectos: [], unidades: [], revisiones: [] };
    localStorage.setItem(LS_KEYS.DEMO_DB, JSON.stringify(empty));
    return empty;
  }

  function saveDemoDb(db) {
    localStorage.setItem(LS_KEYS.DEMO_DB, JSON.stringify(db));
  }

  function getDemoPwd() {
    return localStorage.getItem(LS_KEYS.DEMO_PWD) || 'admin123';
  }

  function buildUnitsLocal(proyectoId, nombreProyecto, tCfg) {
    const nombreTorre = String(tCfg.nombre || 'Torre 1').trim();
    const slugTorre = slug(nombreTorre);
    const pisoInicial = Math.max(1, Number(tCfg.pisoInicial) || 1);
    const pisoFinal = Math.max(pisoInicial, Number(tCfg.cantidadPisos || tCfg.pisoFinal) || 1);
    const aptosPorPiso = Math.max(1, Number(tCfg.aptosPorPiso) || 1);
    const inicioConsec = Math.max(1, Number(tCfg.inicioConsecutivo) || 1);
    const modoPiso1 = tCfg.modoPiso1 || 'todos';
    const piso1Set = new Set((tCfg.aptosPiso1Activos || []).map(String));

    const out = [];
    for (let piso = pisoInicial; piso <= pisoFinal; piso++) {
      if (piso === 1 && modoPiso1 === 'excluir_todo') continue;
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
        out.push({
          id: proyectoId + '__' + slugTorre + '__' + slug(aptoStr),
          proyectoId,
          proyecto: nombreProyecto,
          torre: nombreTorre,
          piso: String(piso),
          apto: aptoStr,
          orden: piso * 1000 + numConsec,
          activo
        });
      }
    }
    return out;
  }

  async function localBackend(action, body) {
    const db = getDemoDb();
    const checkToken = () => {
      if (!body.token || !String(body.token).startsWith('LOCAL_TOKEN|')) {
        const err = new Error('Sesión de edición no válida. Ingresa la contraseña.');
        err.code = 'UNAUTHORIZED';
        throw err;
      }
      return String(body.token).split('|')[1] || 'Inspector';
    };

    if (action === 'bootstrap') {
      return {
        ok: true,
        data: {
          serverTime: nowStr(),
          today: todayStr(),
          proyectos: db.proyectos,
          unidades: db.unidades,
          revisiones: db.revisiones.map((r, i) => Object.assign({}, r, { seq: i }))
        }
      };
    }

    if (action === 'login') {
      if (String(body.password || '') !== getDemoPwd()) {
        return { ok: false, error: 'Contraseña incorrecta. (En modo local inicial es: admin123)' };
      }
      const insp = String(body.inspector || '').trim() || 'Inspector';
      return { ok: true, token: 'LOCAL_TOKEN|' + insp, inspector: insp };
    }

    if (action === 'verifyToken') {
      const ok = Boolean(body.token && String(body.token).startsWith('LOCAL_TOKEN|'));
      const insp = ok ? String(body.token).split('|')[1] : '';
      return { ok: true, valid: ok, inspector: insp };
    }

    if (action === 'getPhoto') {
      return { ok: true, dataUrl: '' };
    }

    const inspector = checkToken();

    if (action === 'uploadPhoto') {
      const dataUrl = 'data:' + (body.mimeType || 'image/jpeg') + ';base64,' + body.base64Data;
      const ruta = [
        'Recorrido_Obra_Fotos',
        body.actividad || 'Actividad',
        body.proyecto || 'Proyecto',
        body.torre || 'Torre',
        'Piso_' + (body.piso || '1'),
        'Apto_' + (body.apto || 'Apto')
      ].join('/');
      return {
        ok: true,
        photo: {
          id: 'LOC_IMG_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
          nombre: 'Apto' + (body.apto || '') + '_' + (body.actividad || 'foto') + '.jpg',
          ruta,
          url: dataUrl,
          thumbUrl: dataUrl,
          fullUrl: dataUrl
        }
      };
    }

    if (action === 'createProject') {
      const p = body.payload;
      const id = 'PRJ_' + Math.random().toString(36).substring(2, 9).toUpperCase();
      const nombre = String(p.nombre || '').trim();
      if (!nombre) throw new Error('El nombre del proyecto es obligatorio.');
      if (db.proyectos.some(x => x.nombre.toLowerCase() === nombre.toLowerCase())) {
        throw new Error('Ya existe un proyecto con ese nombre.');
      }
      db.proyectos.push({
        id,
        nombre,
        actividades: p.actividades || window.APP_CONFIG.DEFAULT_ACTIVIDADES.slice(),
        asignaciones: p.asignaciones || { General: {} },
        fechaCreacion: nowStr()
      });
      (p.torres || []).forEach(tCfg => {
        db.unidades.push(...buildUnitsLocal(id, nombre, tCfg));
      });
      saveDemoDb(db);
      return localBackend('bootstrap', {});
    }

    if (action === 'updateProjectConfig') {
      const p = body.payload;
      const idx = db.proyectos.findIndex(x => x.id === p.proyectoId);
      if (idx < 0) throw new Error('Proyecto no encontrado.');
      if (p.nombre) {
        db.proyectos[idx].nombre = p.nombre.trim();
        db.unidades.forEach(u => {
          if (u.proyectoId === p.proyectoId) u.proyecto = db.proyectos[idx].nombre;
        });
      }
      if (Array.isArray(p.actividades) && p.actividades.length) {
        db.proyectos[idx].actividades = p.actividades;
      }
      if (p.asignaciones) {
        db.proyectos[idx].asignaciones = p.asignaciones;
      }
      saveDemoDb(db);
      return localBackend('bootstrap', {});
    }

    if (action === 'addTower') {
      const { proyectoId, torre } = body.payload;
      const proy = db.proyectos.find(x => x.id === proyectoId);
      if (!proy) throw new Error('Proyecto no encontrado.');
      const nombreTorre = String(torre.nombre || '').trim();
      if (db.unidades.some(u => u.proyectoId === proyectoId && u.torre.toLowerCase() === nombreTorre.toLowerCase())) {
        throw new Error('Esa torre ya existe en el proyecto.');
      }
      db.unidades.push(...buildUnitsLocal(proyectoId, proy.nombre, torre));
      if (torre.asignacionesTorre && Object.keys(torre.asignacionesTorre).length) {
        proy.asignaciones = proy.asignaciones || { General: {} };
        proy.asignaciones[nombreTorre] = torre.asignacionesTorre;
      }
      saveDemoDb(db);
      return localBackend('bootstrap', {});
    }

    if (action === 'toggleUnits') {
      const map = {};
      (body.payload.cambios || []).forEach(c => { map[c.aptoId] = Boolean(c.activo); });
      db.unidades.forEach(u => {
        if (Object.prototype.hasOwnProperty.call(map, u.id)) u.activo = map[u.id];
      });
      saveDemoDb(db);
      return localBackend('bootstrap', {});
    }

    if (action === 'saveReviews') {
      const items = body.payload.items || [];
      const uMap = {};
      db.unidades.forEach(u => { uMap[u.id] = u; });
      const saved = [];
      items.forEach(it => {
        const u = uMap[it.aptoId];
        if (!u) return;
        const rec = {
          id: it.id || ('REV_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
          fechaHora: it.fechaHoraCliente || nowStr(),
          proyectoId: u.proyectoId,
          proyecto: u.proyecto,
          torre: u.torre,
          piso: u.piso,
          aptoId: u.id,
          apto: u.apto,
          actividad: it.actividad,
          estado: it.estado,
          contratista: it.contratista || '',
          fechaCompromiso: it.estado === 'Pendiente' ? (it.fechaCompromiso || '') : '',
          comentario: it.comentario || '',
          fotos: it.fotos || [],
          inspector: it.inspector || inspector
        };
        const existingIdx = db.revisiones.findIndex(x => x.id === rec.id);
        if (existingIdx >= 0) {
          db.revisiones[existingIdx] = rec;
        } else {
          db.revisiones.push(rec);
        }
        saved.push(rec);
      });
      saveDemoDb(db);
      return { ok: true, data: { savedCount: saved.length, records: saved } };
    }

    if (action === 'changePassword') {
      const masterSaved = localStorage.getItem(LS_KEYS.DEMO_MASTER_PWD) || 'master123';
      if (String(body.masterPassword || '') !== masterSaved) {
        return { ok: false, error: 'La contraseña maestra de administrador no es válida.' };
      }
      const nueva = String(body.newPassword || '').trim();
      if (nueva.length < 4) return { ok: false, error: 'Mínimo 4 caracteres.' };
      if (nueva === masterSaved) {
        return { ok: false, error: 'La contraseña de edición debe ser distinta a la contraseña maestra.' };
      }
      localStorage.setItem(LS_KEYS.DEMO_PWD, nueva);
      return { ok: true, token: 'LOCAL_TOKEN|' + inspector };
    }

    if (action === 'generatePdfReport') {
      throw new Error('La generación de PDF requiere conexión con Google Apps Script (Modo Online).');
    }

    throw new Error('Acción local no reconocida: ' + action);
  }

  window.ApiClient = {
    getApiUrl,
    isLocalMode,
    getStoredAuth,
    saveAuth,
    clearAuth,
    compressImageFile,
    bootstrap: () => requestGas('bootstrap'),
    login: async (password, inspector) => {
      const res = await requestGas('login', { password, inspector });
      if (res.token) saveAuth(res.token, res.inspector);
      return res;
    },
    verifyToken: token => requestGas('verifyToken', { token }),
    createProject: payload => requestGas('createProject', { payload }),
    updateProjectConfig: payload => requestGas('updateProjectConfig', { payload }),
    addTower: payload => requestGas('addTower', { payload }),
    toggleUnits: payload => requestGas('toggleUnits', { payload }),
    saveReviews: items => requestGas('saveReviews', { payload: { items } }),
    uploadPhoto: photoPayload => requestGas('uploadPhoto', photoPayload),
    uploadOrQueuePhoto,
    stagePhotoFast,
    resolveStagedPhotoToDrive,
    getOfflinePhotoRecord,
    deleteOfflinePhotoRecord,
    getPhoto: fileId => requestGas('getPhoto', { fileId }),
    generatePdfReport: payload =>
      requestGas('generatePdfReport', { payload: Object.assign({ includeBase64: true }, payload) }),
    changePassword: (masterPassword, newPassword, inspector) =>
      requestGas('changePassword', { masterPassword, newPassword, inspector })
  };
})();
