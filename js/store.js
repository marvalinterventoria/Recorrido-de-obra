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
      localStorage.setItem(QUEUE_KEY, JSON.stringify(state.pendingQueue));
    } catch (e) {}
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

  function notify() {
    listeners.forEach(fn => fn(state));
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
    rawItems.forEach((it, idx) => {
      const u = uMap[it.aptoId];
      if (!u) return;
      const id = 'REV_' + Date.now() + '_' + idx + '_' + Math.random().toString(36).substring(2, 6).toUpperCase();
      state.pendingQueue.push({
        id,
        seq: 1000000 + state.pendingQueue.length,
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
    notify();

    // Tomar instantánea del lote actual
    const batch = state.pendingQueue.slice(0, 40);
    try {
      const res = await window.ApiClient.saveReviews(batch);
      const sentIds = new Set(batch.map(x => x.id));

      // Pasar los registros confirmados al historial local sin tener que recargar toda la hoja
      const savedRecords = (res.data && res.data.records) ? res.data.records : batch;
      const baseSeq = state.revisiones.length;
      savedRecords.forEach((r, i) => {
        state.revisiones.push(Object.assign({}, r, { seq: baseSeq + i, _optimistic: false }));
      });

      state.pendingQueue = state.pendingQueue.filter(x => !sentIds.has(x.id));
      persistQueue();

      state.syncStatus = 'idle';
      state.syncError = '';
      isSyncing = false;
      notify();

      if (state.pendingQueue.length > 0) {
        scheduleSync(250);
      }
    } catch (err) {
      isSyncing = false;
      state.syncStatus = 'error';
      state.syncError = err.message || 'Error de red al sincronizar. Quedó guardado en este dispositivo.';
      if (err.code === 'UNAUTHORIZED') {
        state.editMode = false;
        window.ApiClient.clearAuth();
      }
      notify();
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
    const confirmadas = state.revisiones.filter(r => r.proyectoId === proyectoId);
    const enCola = state.pendingQueue.filter(r => r.proyectoId === proyectoId);
    const todas = confirmadas.concat(enCola);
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
      vigentes[key] = r;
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
   * Obtiene todos los pendientes abiertos (y estadísticas por contratista) para filtros dados
   */
  function obtenerAnaliticaProyecto(proyectoId, filtroTorre = '') {
    const proy = getProyecto(proyectoId);
    if (!proy) return null;

    const actividades = proy.actividades || [];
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

    // Avance por Actividad (Cuellos de botella)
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

    return {
      resumenGlobal,
      porTorre,
      porPiso,
      porActividad,
      porContratista,
      pendientesAbiertos,
      vigentes,
      porClave,
      aptosProyecto,
      actividades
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
