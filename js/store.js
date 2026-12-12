/**
 * Motor central de estado, cola de sincronización optimista (offline-friendly)
 * y cálculos de avance / pendientes / estadísticas.
 */
(function () {
  const QUEUE_KEY = 'ro_pending_reviews_queue_v1';
  const PREFS_KEY = 'ro_nav_prefs_v1';

  const listeners = new Set();
  let syncTimer = null;
  let isSyncing = false;
  let inFlightQueueSeqs = new Set();
  let queueEntrySeq = Date.now();

  const state = {
    loading: true,
    error: '',
    today: new Date().toISOString().substring(0, 10),
    editMode: false,
    inspector: '',

    // Datos maestros cargados del servidor
    proyectos: [],
    unidades: [],
    revisiones: [],

    // Cola optimista de revisiones aún no confirmadas por el servidor
    pendingQueue: loadQueue(),
    syncStatus: 'idle', // 'idle' | 'syncing' | 'error'
    syncError: '',

    // Filtros activos de navegación
    selectedProyectoId: '',
    selectedTorre: '',
    selectedPiso: '',
    selectedAptoId: '',

    // Pestaña principal activa: 'recorrido' | 'estadisticas' | 'pendientes' | 'config'
    activeTab: 'recorrido'
  };

  function loadQueue() {
    try {
      const raw = localStorage.getItem(QUEUE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (e) {
      return [];
    }
  }

  function persistQueue() {
    try {
      // No guardar cadenas base64 pesadas en localStorage cuando la foto está en IndexedDB
      const slim = state.pendingQueue.map(item => {
        if (!item.fotos || !item.fotos.length) return item;
        const slimFotos = item.fotos.map(f => {
          if (f && String(f.id || '').startsWith('OFFLINE_IMG_')) {
            return { id: f.id, nombre: f.nombre, ruta: f.ruta, offline: true };
          }
          return f;
        });
        return Object.assign({}, item, { fotos: slimFotos });
      });
      localStorage.setItem(QUEUE_KEY, JSON.stringify(slim));
    } catch (e) {}
  }

  async function rehydrateOfflinePhotosInQueue() {
    if (!state.pendingQueue.length || !window.ApiClient.getOfflinePhotoRecord) return;
    let changed = false;
    for (const item of state.pendingQueue) {
      if (!Array.isArray(item.fotos)) continue;
      for (const f of item.fotos) {
        if (f && String(f.id || '').startsWith('OFFLINE_IMG_') && !f.thumbUrl) {
          const rec = await window.ApiClient.getOfflinePhotoRecord(f.id);
          if (rec && rec.dataUrl) {
            f.url = rec.dataUrl;
            f.thumbUrl = rec.dataUrl;
            f.fullUrl = rec.dataUrl;
            changed = true;
          }
        }
      }
    }
    if (changed) notify();
  }

  function loadNavPrefs() {
    try {
      return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    } catch (e) {
      return {};
    }
  }

  function saveNavPrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({
        proyectoId: state.selectedProyectoId,
        torre: state.selectedTorre,
        piso: state.selectedPiso,
        aptoId: state.selectedAptoId
      }));
    } catch (e) {}
  }

  function notify(meta) {
    const info = meta || {};
    listeners.forEach(fn => fn(state, info));
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function cmpNatural(a, b) {
    return String(a || '').localeCompare(String(b || ''), 'es', { numeric: true });
  }

  function formatLocalDateTime() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return (
      d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
    );
  }

  /* ==========================================================================
   * INICIALIZACIÓN Y CARGA DE DATOS
   * ========================================================================== */
  async function init() {
    state.loading = true;
    state.error = '';
    notify();

    // Restaurar sesión de edición si el token sigue siendo válido
    const stored = window.ApiClient.getStoredAuth();
    state.inspector = stored.inspector || '';
    if (stored.token) {
      try {
        const v = await window.ApiClient.verifyToken(stored.token);
        if (v && v.valid) {
          state.editMode = true;
          state.inspector = v.inspector || stored.inspector || 'Inspector';
        } else {
          window.ApiClient.clearAuth();
          state.editMode = false;
        }
      } catch (e) {
        // Si no hay red al abrir, mantener modo edición provisionalmente si había token
        state.editMode = Boolean(stored.token);
      }
    }

    await rehydrateOfflinePhotosInQueue();
    await refreshBootstrap();

    // Si quedaron elementos pendientes en cola de una sesión previa y hay modo edición, sincronizar
    if (state.pendingQueue.length > 0 && state.editMode) {
      scheduleSync(200);
    }

    window.addEventListener('online', () => {
      if (state.pendingQueue.length > 0 && state.editMode) {
        flushQueue();
      }
    });
  }

  async function refreshBootstrap() {
    try {
      state.loading = true;
      notify();
      const res = await window.ApiClient.bootstrap();
      applyBootstrapData(res.data);
      state.loading = false;
      state.error = '';
      notify();
    } catch (err) {
      state.loading = false;
      state.error = err.message || 'No fue posible cargar la información.';
      notify();
    }
  }

  function applyBootstrapData(data) {
    if (!data) return;
    state.today = data.today || state.today;
    state.proyectos = (data.proyectos || []).slice().sort((a, b) => cmpNatural(a.nombre, b.nombre));
    state.unidades = (data.unidades || []).slice().sort((a, b) => {
      return (a.orden - b.orden) || cmpNatural(a.piso, b.piso) || cmpNatural(a.apto, b.apto);
    });
    state.revisiones = (data.revisiones || []).slice();

    const prefs = loadNavPrefs();
    if (!state.selectedProyectoId && prefs.proyectoId) {
      state.selectedProyectoId = prefs.proyectoId;
      state.selectedTorre = prefs.torre || '';
      state.selectedPiso = prefs.piso || '';
      state.selectedAptoId = prefs.aptoId || '';
    }

    ensureValidSelection();
  }

  function ensureValidSelection() {
    if (!state.proyectos.length) {
      state.selectedProyectoId = '';
      state.selectedTorre = '';
      state.selectedPiso = '';
      state.selectedAptoId = '';
      return;
    }

    if (!state.proyectos.some(p => p.id === state.selectedProyectoId)) {
      state.selectedProyectoId = state.proyectos[0].id;
    }

    const torres = getTorres(state.selectedProyectoId);
    if (!torres.includes(state.selectedTorre)) {
      state.selectedTorre = torres[0] || '';
    }

    const pisos = getPisos(state.selectedProyectoId, state.selectedTorre, true);
    if (!pisos.includes(state.selectedPiso)) {
      state.selectedPiso = pisos[0] || '';
    }

    const aptos = getAptos(state.selectedProyectoId, state.selectedTorre, state.selectedPiso, true);
    if (!aptos.some(a => a.id === state.selectedAptoId)) {
      state.selectedAptoId = aptos[0] ? aptos[0].id : '';
    }

    saveNavPrefs();
  }

  /* ==========================================================================
   * NAVEGACIÓN Y MODO EDICIÓN
   * ========================================================================== */
  function setSelection({ proyectoId, torre, piso, aptoId, activeTab }) {
    if (activeTab !== undefined) state.activeTab = activeTab;
    if (proyectoId !== undefined && proyectoId !== state.selectedProyectoId) {
      state.selectedProyectoId = proyectoId;
      state.selectedTorre = '';
      state.selectedPiso = '';
      state.selectedAptoId = '';
    }
    if (torre !== undefined && torre !== state.selectedTorre) {
      state.selectedTorre = torre;
      state.selectedPiso = '';
      state.selectedAptoId = '';
    }
    if (piso !== undefined && piso !== state.selectedPiso) {
      state.selectedPiso = piso;
      state.selectedAptoId = '';
    }
    if (aptoId !== undefined) {
      state.selectedAptoId = aptoId;
    }
    ensureValidSelection();
    notify();
  }

  async function loginEditMode(password, inspectorName) {
    const res = await window.ApiClient.login(password, inspectorName);
    if (!res.ok) {
      throw new Error(res.error || 'Contraseña inválida.');
    }
    state.editMode = true;
    state.inspector = res.inspector;
    notify();
    if (state.pendingQueue.length > 0) {
      flushQueue();
    }
    return res;
  }

  function logoutEditMode() {
    window.ApiClient.clearAuth();
    state.editMode = false;
    notify();
  }

  /* ==========================================================================
   * COLA DE SINCRONIZACIÓN OPTIMISTA (Calificar en 0 ms y guardar en lote)
   * ========================================================================== */
  function enqueueReviews(rawItems) {
    if (!state.editMode) {
      throw new Error('Debes activar el Modo Edición con contraseña para calificar.');
    }
    const uMap = {};
    state.unidades.forEach(u => { uMap[u.id] = u; });

    const now = formatLocalDateTime();
    const usedIds = [];
    rawItems.forEach((it, idx) => {
      const u = uMap[it.aptoId];
      if (!u) return;

      // Reemplazar en la cola local cualquier calificación previa AÚN NO ENVIADA de este mismo apto+actividad
      state.pendingQueue = state.pendingQueue.filter(
        q => !(q.aptoId === u.id && q.actividad === it.actividad && !inFlightQueueSeqs.has(q._queueSeq))
      );

      const id = it.id || ('REV_' + Date.now() + '_' + idx + '_' + Math.random().toString(36).substring(2, 6).toUpperCase());
      usedIds.push(id);
      const qSeq = ++queueEntrySeq;
      state.pendingQueue.push({
        id,
        _queueSeq: qSeq,
        seq: 1000000 + qSeq,
        fechaHora: now,
        fechaHoraCliente: now,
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
        inspector: state.inspector || 'Inspector',
        _optimistic: true
      });
    });

    persistQueue();
    notify();
    scheduleSync((window.APP_CONFIG && window.APP_CONFIG.SYNC_DEBOUNCE_MS) || 900);
    return usedIds;
  }

  /**
   * Desmarca / deselecciona una o varias actividades volviéndolas a "Sin revisar".
   * Si el clic accidental aún estaba en la cola local sin enviar y no había registro previo,
   * simplemente lo retira de la cola sin ensuciar el historial.
   */
  function clearActivityReviews(aptoId, actividadesList) {
    if (!state.editMode) {
      throw new Error('Debes activar el Modo Edición con contraseña para modificar estados.');
    }
    const acts = Array.isArray(actividadesList) ? actividadesList : [actividadesList];
    const toEnqueueReset = [];

    acts.forEach(act => {
      // 1. Retirar cualquier calificación pendiente en la cola local para este apto+actividad
      state.pendingQueue = state.pendingQueue.filter(
        q => !(q.aptoId === aptoId && q.actividad === act)
      );

      // 2. Verificar si en las revisiones ya sincronizadas con el Sheet tenía un estado activo
      const prevConfirmadas = state.revisiones.filter(
        r => r.aptoId === aptoId && r.actividad === act && r.estado
      );
      const ultimaConfirmada = prevConfirmadas.length ? prevConfirmadas[prevConfirmadas.length - 1] : null;
      if (ultimaConfirmada && ultimaConfirmada.estado !== 'Sin revisar') {
        toEnqueueReset.push({
          aptoId,
          actividad: act,
          estado: 'Sin revisar',
          contratista: '',
          comentario: '',
          fechaCompromiso: '',
          fotos: []
        });
      }
    });

    persistQueue();
    if (toEnqueueReset.length > 0) {
      enqueueReviews(toEnqueueReset);
    } else {
      notify();
    }
  }

  function scheduleSync(delayMs) {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      flushQueue();
    }, delayMs);
  }

  async function flushQueue() {
    if (isSyncing || !state.pendingQueue.length) return;
    if (!state.editMode) return;

    isSyncing = true;
    state.syncStatus = 'syncing';
    state.syncError = '';
    notify({ syncOnly: true });

    // Tomar instantánea del lote actual
    const batch = state.pendingQueue.slice(0, 40);
    batch.forEach(x => { if (!x._queueSeq) x._queueSeq = ++queueEntrySeq; });
    inFlightQueueSeqs = new Set(batch.map(x => x._queueSeq));
    try {
      // 1. Subir en paralelo cualquier foto en espera (reutilizando pre-subidas ya iniciadas)
      const uploadTasks = [];
      for (const item of batch) {
        if (!Array.isArray(item.fotos) || !item.fotos.length) continue;
        for (let i = 0; i < item.fotos.length; i++) {
          const f = item.fotos[i];
          if (f && String(f.id || '').startsWith('OFFLINE_IMG_')) {
            uploadTasks.push(
              (async () => {
                const uploaded = window.ApiClient.resolveStagedPhotoToDrive
                  ? await window.ApiClient.resolveStagedPhotoToDrive(f.id)
                  : null;
                if (uploaded) {
                  item.fotos[i] = uploaded;
                }
              })()
            );
          }
        }
      }
      if (uploadTasks.length > 0) {
        await Promise.all(uploadTasks);
        persistQueue();
      }

      // 2. Enviar lote de revisiones con los IDs/URLs definitivos de Drive
      const res = await window.ApiClient.saveReviews(batch);
      const sentSeqs = new Set(batch.map(x => x._queueSeq));

      // Pasar los registros confirmados al historial local (actualizando en sitio si el ID ya existía)
      const savedRecords = (res.data && res.data.records) ? res.data.records : batch;
      savedRecords.forEach(r => {
        const existingIdx = state.revisiones.findIndex(x => x.id && x.id === r.id);
        if (existingIdx >= 0) {
          const prevSeq = state.revisiones[existingIdx].seq;
          state.revisiones[existingIdx] = Object.assign({}, state.revisiones[existingIdx], r, {
            seq: prevSeq,
            _optimistic: false
          });
        } else {
          state.revisiones.push(Object.assign({}, r, { seq: state.revisiones.length, _optimistic: false }));
        }
      });

      state.pendingQueue = state.pendingQueue.filter(x => !sentSeqs.has(x._queueSeq));
      persistQueue();

      state.syncStatus = 'idle';
      state.syncError = '';
      inFlightQueueSeqs.clear();
      isSyncing = false;
      notify({ syncOnly: true });

      if (state.pendingQueue.length > 0) {
        scheduleSync(250);
      }
    } catch (err) {
      inFlightQueueSeqs.clear();
      isSyncing = false;
      state.syncStatus = 'error';
      state.syncError = err.message || 'Error de red al sincronizar. Quedó guardado en este dispositivo.';
      if (err.code === 'UNAUTHORIZED') {
        state.editMode = false;
        window.ApiClient.clearAuth();
        notify();
      } else {
        notify({ syncOnly: true });
      }
    }
  }

  /* ==========================================================================
   * CONSULTAS Y LÓGICA DE NEGOCIO (Vigentes, Historial, Contratistas, Avance)
   * ========================================================================== */
  function getProyecto(proyectoId) {
    return state.proyectos.find(p => p.id === (proyectoId || state.selectedProyectoId)) || null;
  }

  function getTorres(proyectoId) {
    const set = new Set();
    state.unidades.forEach(u => {
      if (u.proyectoId === proyectoId) set.add(u.torre);
    });
    return [...set].sort(cmpNatural);
  }

  function getPisos(proyectoId, torre, onlyActive = true) {
    const set = new Set();
    state.unidades.forEach(u => {
      if (u.proyectoId === proyectoId && (!torre || u.torre === torre) && (!onlyActive || u.activo)) {
        set.add(u.piso);
      }
    });
    return [...set].sort(cmpNatural);
  }

  function getAptos(proyectoId, torre, piso, onlyActive = true) {
    return state.unidades
      .filter(u =>
        u.proyectoId === proyectoId &&
        (!torre || u.torre === torre) &&
        (!piso || u.piso === piso) &&
        (!onlyActive || u.activo)
      )
      .sort((a, b) => (a.orden - b.orden) || cmpNatural(a.piso, b.piso) || cmpNatural(a.apto, b.apto));
  }

  /**
   * Devuelve la lista de contratistas asignados a una actividad en un proyecto/torre
   */
  function getContratistasActividad(proyecto, torre, actividad) {
    if (!proyecto || !proyecto.asignaciones) return [];
    const asigTorre = (torre && proyecto.asignaciones[torre] && proyecto.asignaciones[torre][actividad]) || [];
    const asigGen = (proyecto.asignaciones.General && proyecto.asignaciones.General[actividad]) || [];
    const combinados = [...(Array.isArray(asigTorre) ? asigTorre : [asigTorre]), ...(Array.isArray(asigGen) ? asigGen : [asigGen])]
      .map(s => String(s || '').trim())
      .filter(Boolean);
    return [...new Set(combinados)];
  }

  /**
   * Unifica revisiones confirmadas + cola optimista ordenadas cronológicamente
   */
  function getAllRevisionesProyecto(proyectoId) {
    const enCola = state.pendingQueue.filter(r => r.proyectoId === proyectoId);
    // Si un registro en cola está actualizando un ID ya existente, priorizar la versión más reciente en cola
    const latestQueuedById = {};
    enCola.forEach(r => { if (r.id) latestQueuedById[r.id] = r; });
    const dedupCola = enCola.filter(r => !r.id || latestQueuedById[r.id] === r);
    const queuedIds = new Set(Object.keys(latestQueuedById));
    const confirmadas = state.revisiones.filter(r => r.proyectoId === proyectoId && (!r.id || !queuedIds.has(r.id)));
    const todas = confirmadas.concat(dedupCola);
    return todas.sort((a, b) => {
      const fa = String(a.fechaHora || '');
      const fb = String(b.fechaHora || '');
      if (fa !== fb) return fa < fb ? -1 : 1;
      return (a.seq || 0) - (b.seq || 0);
    });
  }

  function isVencido(rev) {
    if (!rev || rev.estado !== 'Pendiente') return false;
    const fc = String(rev.fechaCompromiso || '').substring(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(fc) && fc < state.today;
  }

  function diasEntre(fechaInicioStr, fechaFinStr) {
    const t1 = Date.parse(String(fechaInicioStr || '').substring(0, 10) + 'T00:00:00');
    const t2 = Date.parse(String(fechaFinStr || '').substring(0, 10) + 'T00:00:00');
    if (isNaN(t1) || isNaN(t2)) return 0;
    return Math.max(0, Math.round((t2 - t1) / 86400000));
  }

  function diasAtraso(rev) {
    if (!isVencido(rev)) return 0;
    return diasEntre(rev.fechaCompromiso, state.today);
  }

  /**
   * Construye el índice de estados vigentes e historiales para un proyecto
   */
  function buildProjectIndex(proyectoId) {
    const proy = getProyecto(proyectoId);
    if (!proy) return { vigentes: {}, porClave: {} };

    const revs = getAllRevisionesProyecto(proyectoId);
    const vigentes = {};
    const porClave = {};

    revs.forEach(r => {
      if (!r.estado) return;
      const key = r.aptoId + '|' + r.actividad;
      if (r.estado === 'Sin revisar') {
        delete vigentes[key];
      } else {
        vigentes[key] = r;
      }
      if (!porClave[key]) porClave[key] = [];
      porClave[key].push(r);
    });

    return { vigentes, porClave };
  }

  /**
   * Calcula métricas de avance para un subconjunto de apartamentos y actividades
   * Fórmula: Avance = Realizado / (Total - N/A)
   */
  function calcularConteo(aptos, actividades, vigentes) {
    const c = {
      realizado: 0,
      pendiente: 0,
      vencido: 0,
      na: 0,
      sinRevisar: 0,
      total: aptos.length * actividades.length,
      aptosCompletos: 0,
      totalAptos: aptos.length,
      pct: 0
    };

    aptos.forEach(a => {
      let aptoAplicables = 0;
      let aptoRealizados = 0;
      actividades.forEach(act => {
        const rev = vigentes[a.id + '|' + act];
        if (!rev) {
          c.sinRevisar++;
          aptoAplicables++;
        } else if (rev.estado === 'Realizado') {
          c.realizado++;
          aptoAplicables++;
          aptoRealizados++;
        } else if (rev.estado === 'N/A') {
          c.na++;
        } else if (rev.estado === 'Pendiente') {
          c.pendiente++;
          aptoAplicables++;
          if (isVencido(rev)) c.vencido++;
        }
      });
      if (actividades.length > 0 && aptoAplicables > 0 && aptoRealizados === aptoAplicables) {
        c.aptosCompletos++;
      }
    });

    const baseAplicable = c.total - c.na;
    c.pct = baseAplicable > 0 ? Math.round((c.realizado / baseAplicable) * 100) : 0;
    return c;
  }

  /**
   * Analiza el ciclo de vida de una actividad (cuándo entró en Pendiente, días abierta y cierre)
   */
  function analizarHistorialClave(registros) {
    if (!registros || !registros.length) return null;
    let fechaAbierto = null;
    const enriquecidos = registros.map(r => {
      let notaCiclo = '';
      if (r.estado === 'Pendiente') {
        if (!fechaAbierto) fechaAbierto = r.fechaHora;
      } else if (r.estado === 'Sin revisar') {
        fechaAbierto = null;
      } else {
        if (fechaAbierto) {
          const d = diasEntre(fechaAbierto, r.fechaHora);
          notaCiclo = 'Cerrado en ' + d + ' día(s)';
          fechaAbierto = null;
        }
      }
      return Object.assign({}, r, { notaCiclo });
    });

    const actual = enriquecidos[enriquecidos.length - 1];
    const diasAbierto = (actual.estado === 'Pendiente' && fechaAbierto)
      ? diasEntre(fechaAbierto, state.today)
      : 0;

    return {
      registros: enriquecidos,
      actual,
      fechaAbierto,
      diasAbierto
    };
  }

  /**
   * Obtiene todos los pendientes abiertos y estadísticas para proyecto, torre y actividad opcional
   */
  function obtenerAnaliticaProyecto(proyectoId, filtroTorre = '', filtroActividad = '') {
    const proy = getProyecto(proyectoId);
    if (!proy) return null;

    const todasActividades = proy.actividades || [];
    const actividades = (filtroActividad && todasActividades.includes(filtroActividad))
      ? [filtroActividad]
      : todasActividades;
    const aptosProyecto = getAptos(proyectoId, filtroTorre, '', true);
    const { vigentes, porClave } = buildProjectIndex(proyectoId);

    const resumenGlobal = calcularConteo(aptosProyecto, actividades, vigentes);

    // Avance por Torre
    const torres = filtroTorre ? [filtroTorre] : getTorres(proyectoId);
    const porTorre = torres.map(t => {
      const aptosT = getAptos(proyectoId, t, '', true);
      return Object.assign({ torre: t }, calcularConteo(aptosT, actividades, vigentes));
    });

    // Avance por Piso
    const pisos = getPisos(proyectoId, filtroTorre, true);
    const porPiso = pisos.map(p => {
      const aptosP = aptosProyecto.filter(a => a.piso === p);
      return Object.assign({ piso: p }, calcularConteo(aptosP, actividades, vigentes));
    });

    // Avance por Actividad (muestra todas o solo la filtrada)
    const porActividad = actividades.map(act => {
      return Object.assign({ actividad: act }, calcularConteo(aptosProyecto, [act], vigentes));
    });

    // Pendientes vigentes y analítica por contratista
    const pendientesAbiertos = [];
    const contratistasStats = {};
    const ensureContr = nombre => {
      const k = nombre || 'Sin asignar';
      if (!contratistasStats[k]) {
        contratistasStats[k] = {
          contratista: k,
          pendientes: 0,
          vencidos: 0,
          realizados: 0,
          cerradosCount: 0,
          sumaDiasCierre: 0
        };
      }
      return contratistasStats[k];
    };

    aptosProyecto.forEach(a => {
      actividades.forEach(act => {
        const key = a.id + '|' + act;
        const regs = porClave[key];
        const vig = vigentes[key];
        const asignados = getContratistasActividad(proy, a.torre, act);
        const contrEfectivo = (vig && vig.contratista) || asignados[0] || 'Sin asignar';

        if (vig && vig.estado === 'Realizado') {
          ensureContr(contrEfectivo).realizados++;
        }

        if (regs && regs.length) {
          const hist = analizarHistorialClave(regs);
          // Contabilizar cierres históricos de pendientes para medir tiempos de respuesta
          hist.registros.forEach(r => {
            if (r.notaCiclo) {
              const cObj = ensureContr(r.contratista || asignados[0] || 'Sin asignar');
              cObj.cerradosCount++;
              const match = r.notaCiclo.match(/(\d+)/);
              if (match) cObj.sumaDiasCierre += Number(match[1]);
            }
          });

          if (hist.actual.estado === 'Pendiente') {
            const venc = isVencido(hist.actual);
            const atraso = diasAtraso(hist.actual);
            const cActual = hist.actual.contratista || asignados[0] || 'Sin asignar';
            const cObj = ensureContr(cActual);
            cObj.pendientes++;
            if (venc) cObj.vencidos++;

            pendientesAbiertos.push({
              aptoObj: a,
              proyectoId,
              torre: a.torre,
              piso: a.piso,
              aptoId: a.id,
              apto: a.apto,
              actividad: act,
              contratista: cActual,
              comentario: hist.actual.comentario || '',
              fechaCompromiso: hist.actual.fechaCompromiso || '',
              fechaHora: hist.actual.fechaHora,
              inspector: hist.actual.inspector || '',
              fotos: hist.actual.fotos || [],
              vencido: venc,
              diasAtraso: atraso,
              diasAbierto: hist.diasAbierto,
              historialCount: regs.length
            });
          }
        }
      });
    });

    // Ordenar pendientes: primero vencidos con mayor atraso, luego por fecha compromiso más próxima
    pendientesAbiertos.sort((a, b) => {
      if (a.vencido !== b.vencido) return a.vencido ? -1 : 1;
      if (a.diasAtraso !== b.diasAtraso) return b.diasAtraso - a.diasAtraso;
      const fa = a.fechaCompromiso || '9999-99-99';
      const fb = b.fechaCompromiso || '9999-99-99';
      if (fa !== fb) return fa.localeCompare(fb);
      return cmpNatural(a.torre, b.torre) || cmpNatural(a.piso, b.piso) || cmpNatural(a.apto, b.apto);
    });

    const porContratista = Object.values(contratistasStats)
      .map(c => Object.assign({}, c, {
        promedioDiasCierre: c.cerradosCount > 0 ? Math.round((c.sumaDiasCierre / c.cerradosCount) * 10) / 10 : null
      }))
      .sort((a, b) => (b.vencidos - a.vencidos) || (b.pendientes - a.pendientes) || cmpNatural(a.contratista, b.contratista));

    // Ritmo de avance semana tras semana (Lunes a Domingo)
    const ritmoSemanal = calcularRitmoSemanal(proyectoId, aptosProyecto, actividades);

    return {
      resumenGlobal,
      porTorre,
      porPiso,
      porActividad,
      porContratista,
      ritmoSemanal,
      pendientesAbiertos,
      vigentes,
      porClave,
      aptosProyecto,
      actividades
    };
  }

  /**
   * Calcula la producción y avance acumulado semana tras semana (Lunes - Domingo)
   */
  function calcularRitmoSemanal(proyectoId, aptosScope, actividades) {
    const aptoIdsSet = new Set(aptosScope.map(a => a.id));
    const actSet = new Set(actividades);
    const revs = getAllRevisionesProyecto(proyectoId).filter(
      r => r.estado && aptoIdsSet.has(r.aptoId) && actSet.has(r.actividad) && /^\d{4}-\d{2}-\d{2}/.test(r.fechaHora || '')
    );

    const weekStartMonday = dateStr => {
      const parts = dateStr.substring(0, 10).split('-').map(Number);
      const d = new Date(parts[0], parts[1] - 1, parts[2]);
      const day = d.getDay(); // 0 Dom, 1 Lun ... 6 Sab
      const diff = day === 0 ? -6 : 1 - day;
      d.setDate(d.getDate() + diff);
      const pad = n => String(n).padStart(2, '0');
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    };

    const shortLabel = mondayStr => {
      const parts = mondayStr.split('-').map(Number);
      const d1 = new Date(parts[0], parts[1] - 1, parts[2]);
      const d2 = new Date(parts[0], parts[1] - 1, parts[2] + 6);
      const pad = n => String(n).padStart(2, '0');
      return pad(d1.getDate()) + '/' + pad(d1.getMonth() + 1) + '–' + pad(d2.getDate()) + '/' + pad(d2.getMonth() + 1);
    };

    const currentMonday = weekStartMonday(state.today);
    const prevDateObj = (() => {
      const p = currentMonday.split('-').map(Number);
      const d = new Date(p[0], p[1] - 1, p[2] - 7);
      const pad = n => String(n).padStart(2, '0');
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    })();

    if (!revs.length) {
      return {
        semanas: [],
        estaSemanaRealizados: 0,
        semanaAnteriorRealizados: 0,
        diferenciaSemanal: 0,
        promedioSemanal: 0
      };
    }

    const weeksMap = {};
    revs.forEach(r => {
      const wk = weekStartMonday(r.fechaHora);
      if (!weeksMap[wk]) {
        weeksMap[wk] = {
          weekKey: wk,
          label: shortLabel(wk),
          realizadosSet: new Set(),
          pendientesSet: new Set(),
          eventos: []
        };
      }
      const key = r.aptoId + '|' + r.actividad;
      if (r.estado === 'Realizado') weeksMap[wk].realizadosSet.add(key);
      else if (r.estado === 'Pendiente') weeksMap[wk].pendientesSet.add(key);
      else if (r.estado === 'Sin revisar') {
        weeksMap[wk].realizadosSet.delete(key);
        weeksMap[wk].pendientesSet.delete(key);
      }
      weeksMap[wk].eventos.push(r);
    });

    // Asegurar que la semana actual aparezca para comparar ritmo presente
    if (!weeksMap[currentMonday]) {
      weeksMap[currentMonday] = {
        weekKey: currentMonday,
        label: shortLabel(currentMonday),
        realizadosSet: new Set(),
        pendientesSet: new Set(),
        eventos: []
      };
    }

    const sortedKeys = Object.keys(weeksMap).sort();
    const estadoAcumulado = {};
    const totalCeldas = aptosScope.length * actividades.length;

    const todasSemanas = sortedKeys.map(wk => {
      const w = weeksMap[wk];
      w.eventos.forEach(r => {
        if (r.estado === 'Sin revisar') {
          delete estadoAcumulado[r.aptoId + '|' + r.actividad];
        } else {
          estadoAcumulado[r.aptoId + '|' + r.actividad] = r.estado;
        }
      });
      let cumRealizado = 0;
      let cumNa = 0;
      Object.values(estadoAcumulado).forEach(st => {
        if (st === 'Realizado') cumRealizado++;
        else if (st === 'N/A') cumNa++;
      });
      const base = totalCeldas - cumNa;
      const pctAcumulado = base > 0 ? Math.round((cumRealizado / base) * 100) : 0;

      return {
        weekKey: wk,
        label: w.label,
        esActual: wk === currentMonday,
        realizados: w.realizadosSet.size,
        pendientes: w.pendientesSet.size,
        totalRevisiones: w.eventos.length,
        pctAcumulado
      };
    });

    const estaSemanaObj = todasSemanas.find(x => x.weekKey === currentMonday);
    const semAntObj = todasSemanas.find(x => x.weekKey === prevDateObj);
    const estaSemanaRealizados = estaSemanaObj ? estaSemanaObj.realizados : 0;
    const semanaAnteriorRealizados = semAntObj ? semAntObj.realizados : 0;
    const activas = todasSemanas.filter(x => x.totalRevisiones > 0);
    const sumaRealizados = activas.reduce((acc, x) => acc + x.realizados, 0);
    const promedioSemanal = activas.length > 0 ? Math.round((sumaRealizados / activas.length) * 10) / 10 : 0;

    return {
      semanas: todasSemanas.slice(-8), // Últimas 8 semanas para visualización limpia
      estaSemanaRealizados,
      semanaAnteriorRealizados,
      diferenciaSemanal: estaSemanaRealizados - semanaAnteriorRealizados,
      promedioSemanal
    };
  }

  window.AppStore = {
    state,
    subscribe,
    init,
    refreshBootstrap,
    applyBootstrapData,
    setSelection,
    loginEditMode,
    logoutEditMode,
    enqueueReviews,
    clearActivityReviews,
    flushQueue,
    getProyecto,
    getTorres,
    getPisos,
    getAptos,
    getContratistasActividad,
    buildProjectIndex,
    calcularConteo,
    analizarHistorialClave,
    obtenerAnaliticaProyecto,
    isVencido,
    diasAtraso,
    cmpNatural
  };
})();
