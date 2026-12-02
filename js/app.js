/**
 * Interfaz funcional completa - Control de Recorridos de Obra
 * Vistas: Recorrido (1 toque + lote), Pendientes, Estadísticas (KPIs + Matriz) y Configuración.
 */
(function () {
  const Store = window.AppStore;
  const Api = window.ApiClient;

  // Estado efímero de la interfaz (no requiere ir al servidor)
  const ui = {
    // Recorrido: selección múltiple y cajón abierto
    multiSelectMode: false,
    selectedActs: new Set(),
    openDrawerAct: '',     // nombre de la actividad con formulario desplegado
    drawerTargetState: 'Pendiente', // 'Pendiente' | 'Realizado' | 'N/A'
    drawerDraft: {
      comentario: '',
      contratista: '',
      contratistaCustom: '',
      fechaCompromiso: '',
      fotos: [],
      uploadingPhoto: false
    },
    // Recordatorio rápido de contratista elegido por actividad cuando hay múltiples
    contractorChoiceByAct: {},

    // Filtros en pestaña Estadísticas
    statsTorre: '__ALL__',

    // Filtros en pestaña Pendientes
    pendTorre: '__ALL__',
    pendPiso: '__ALL__',
    pendActividad: '__ALL__',
    pendContratista: '__ALL__',
    pendSoloVencidos: false,
    pendSearch: '',

    // Sub-sección en Configuración: 'nuevo' | 'torres' | 'asignaciones' | 'unidades' | 'seguridad'
    configSubTab: 'nuevo',

    // Borrador para Crear Nuevo Proyecto
    newProj: createDefaultNewProjDraft(),

    // Borrador para Agregar Torre a proyecto existente
    addTowerDraft: {
      nombre: '',
      pisoInicial: 1,
      cantidadPisos: 10,
      aptosPorPiso: 4,
      inicioConsecutivo: 1,
      modoPiso1: 'todos',
      aptosPiso1Activos: ['101', '102', '103', '104']
    },

    // Alcance de edición de contratistas ('General' o nombre de torre)
    asigScope: 'General'
  };

  function createTowerSpecDraft(index1Based) {
    return {
      nombre: 'Torre ' + index1Based,
      pisoInicial: 1,
      cantidadPisos: 12,
      aptosPorPiso: 4,
      inicioConsecutivo: 1,
      modoPiso1: 'todos',
      aptosPiso1Activos: ['101', '102', '103', '104']
    };
  }

  function createDefaultNewProjDraft() {
    const acts = (window.APP_CONFIG && window.APP_CONFIG.DEFAULT_ACTIVIDADES || []).slice();
    const asig = {};
    acts.forEach(a => { asig[a] = []; });
    return {
      nombre: '',
      actividades: acts,
      asignacionesGeneral: asig,
      incluirTorreInicial: true,
      torreNombre: 'Torre 1',
      cantidadTorresIniciales: 1,
      modoTorres: 'iguales', // 'iguales' | 'diferentes'
      pisoInicial: 1,
      cantidadPisos: 12,
      aptosPorPiso: 4,
      inicioConsecutivo: 1,
      modoPiso1: 'todos', // 'todos' | 'excluir_todo' | 'seleccionar'
      aptosPiso1Activos: ['101', '102', '103', '104'],
      torresIndividuales: [createTowerSpecDraft(1), createTowerSpecDraft(2)]
    };
  }

  function ensureIndividualTowersCount(d) {
    const n = Math.max(1, Math.min(20, Number(d.cantidadTorresIniciales) || 1));
    d.cantidadTorresIniciales = n;
    if (!Array.isArray(d.torresIndividuales)) d.torresIndividuales = [];
    while (d.torresIndividuales.length < n) {
      const nextIdx = d.torresIndividuales.length + 1;
      const base = d.torresIndividuales[d.torresIndividuales.length - 1];
      if (base) {
        d.torresIndividuales.push({
          nombre: 'Torre ' + nextIdx,
          pisoInicial: base.pisoInicial,
          cantidadPisos: base.cantidadPisos,
          aptosPorPiso: base.aptosPorPiso,
          inicioConsecutivo: base.inicioConsecutivo,
          modoPiso1: base.modoPiso1,
          aptosPiso1Activos: (base.aptosPiso1Activos || []).slice()
        });
      } else {
        d.torresIndividuales.push(createTowerSpecDraft(nextIdx));
      }
    }
    if (d.torresIndividuales.length > n) {
      d.torresIndividuales.length = n;
    }
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function defaultCommitmentDate(daysAhead = 7) {
    const d = new Date();
    d.setDate(d.getDate() + daysAhead);
    return d.toISOString().substring(0, 10);
  }

  function formatDisplayDate(s, withTime = false) {
    const str = String(s || '');
    if (!/^\d{4}-\d{2}-\d{2}/.test(str)) return str || '—';
    const base = str.substring(8, 10) + '/' + str.substring(5, 7) + '/' + str.substring(0, 4);
    if (withTime && str.length >= 16) return base + ' ' + str.substring(11, 16);
    return base;
  }

  function showToast(msg) {
    const root = document.getElementById('toast-root');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    root.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 2800);
  }

  /* ==========================================================================
   * RENDER PRINCIPAL REACTIVO
   * ========================================================================== */
  function render() {
    renderTopbar();
    renderNavTabs();
    renderMain();
  }

  function renderTopbar() {
    const st = Store.state;
    const el = document.getElementById('topbar');
    const local = Api.isLocalMode();
    const qLen = st.pendingQueue.length;

    let syncHtml = '';
    if (st.syncStatus === 'syncing') {
      syncHtml = `<span class="badge badge-sync-work">Guardando (${qLen})...</span>`;
    } else if (st.syncStatus === 'error') {
      syncHtml = `<span class="badge badge-sync-err" data-action="retry-sync" title="${esc(st.syncError)}">Error al sincronizar (${qLen}) · Reintentar</span>`;
    } else if (qLen > 0) {
      syncHtml = `<span class="badge badge-sync-work" data-action="retry-sync">En cola (${qLen})</span>`;
    } else {
      syncHtml = `<span class="badge badge-sync-ok">Sincronizado</span>`;
    }

    const modeBadge = st.editMode
      ? `<span class="badge badge-edit">Edición · ${esc(st.inspector)}</span>`
      : `<span class="badge badge-read">Solo lectura</span>`;

    const connBadge = local
      ? `<span class="badge badge-local" data-action="open-conn-modal" title="Haz clic para conectar con Google Sheets">Modo Local (Sin Sheet conectado)</span>`
      : `<button class="btn btn-ghost-light" data-action="open-conn-modal">Conexión</button>`;

    const authBtn = st.editMode
      ? `<button class="btn btn-ghost-light" data-action="logout-edit">Bloquear edición</button>`
      : `<button class="btn btn-primary btn-sm" data-action="open-login-modal">Habilitar edición</button>`;

    el.innerHTML = `
      <div class="brand">
        <span class="brand-title">Recorrido de Obra</span>
        ${modeBadge}
      </div>
      <div class="topbar-actions">
        ${connBadge}
        ${syncHtml}
        <button class="btn btn-ghost-light" data-action="refresh-data" title="Recargar datos">Actualizar</button>
        ${authBtn}
      </div>
    `;
  }

  function renderNavTabs() {
    const st = Store.state;
    const el = document.getElementById('nav-tabs');
    let pendCount = 0;
    let vencCount = 0;

    if (st.selectedProyectoId) {
      const an = Store.obtenerAnaliticaProyecto(st.selectedProyectoId, '');
      if (an) {
        pendCount = an.resumenGlobal.pendiente;
        vencCount = an.resumenGlobal.vencido;
      }
    }

    const tabs = [
      {
        id: 'recorrido',
        label: '1. Recorrido',
        shortLabel: 'Recorrido',
        icon: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>'
      },
      {
        id: 'pendientes',
        label: '2. Pendientes',
        shortLabel: 'Pendientes',
        badge: pendCount > 0 ? String(pendCount) : '',
        badgeTitle: vencCount > 0 ? `${pendCount} pendientes (${vencCount} vencidos)` : `${pendCount} pendientes`,
        icon: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>'
      },
      {
        id: 'estadisticas',
        label: '3. Estadísticas y Matriz',
        shortLabel: 'Avance',
        icon: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>'
      },
      {
        id: 'config',
        label: '4. Configuración',
        shortLabel: 'Config',
        icon: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>'
      }
    ];

    el.innerHTML = tabs.map(t => `
      <button class="tab-btn ${st.activeTab === t.id ? 'active' : ''}" data-action="switch-tab" data-tab="${t.id}" ${t.badgeTitle ? `title="${esc(t.badgeTitle)}"` : ''}>
        <span class="tab-icon">${t.icon}</span>
        <span class="tab-label-desktop">${esc(t.label)}</span>
        <span class="tab-label-mobile">${esc(t.shortLabel)}</span>
        ${t.badge ? `<span class="tab-counter">${esc(t.badge)}</span>` : ''}
      </button>
    `).join('');
  }

  function renderMain() {
    const st = Store.state;
    const main = document.getElementById('app-main');

    if (st.loading) {
      main.innerHTML = `<div class="card empty-state">Cargando datos del proyecto...</div>`;
      return;
    }

    if (st.error) {
      main.innerHTML = `
        <div class="card empty-state">
          <p style="color:var(--venc-text);font-weight:700">${esc(st.error)}</p>
          <div style="display:flex;gap:8px;justify-content:center;margin-top:10px">
            <button class="btn btn-primary" data-action="refresh-data">Reintentar</button>
            <button class="btn" data-action="open-conn-modal">Revisar URL de Google Apps Script</button>
          </div>
        </div>
      `;
      return;
    }

    // Si aún no hay proyectos y no está en Configuración, mostrar bienvenida clara
    if (!st.proyectos.length && st.activeTab !== 'config') {
      main.innerHTML = renderEmptyProjectsWelcome();
      return;
    }

    if (st.activeTab === 'recorrido') {
      main.innerHTML = renderRecorridoView();
    } else if (st.activeTab === 'pendientes') {
      main.innerHTML = renderPendientesView();
    } else if (st.activeTab === 'estadisticas') {
      main.innerHTML = renderEstadisticasView();
    } else if (st.activeTab === 'config') {
      main.innerHTML = renderConfigView();
    }
  }

  function renderEmptyProjectsWelcome() {
    const st = Store.state;
    const local = Api.isLocalMode();
    return `
      <div class="card empty-state">
        <h2 style="margin-top:0;color:var(--primary-dark)">Aún no hay proyectos registrados</h2>
        <p style="max-width:520px;margin:8px auto 18px">
          ${st.editMode
            ? 'Ve a la pestaña de Configuración para crear tu primer proyecto con sus torres, pisos, apartamentos y contratistas.'
            : 'Habilita el Modo Edición con la contraseña única para crear el primer proyecto desde la aplicación.'}
        </p>
        <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center">
          ${st.editMode
            ? `<button class="btn btn-primary" data-action="switch-tab" data-tab="config">Crear primer proyecto</button>`
            : `<button class="btn btn-primary" data-action="open-login-modal">Habilitar edición para crear proyecto</button>`}
          ${local ? `<button class="btn" data-action="seed-demo-project">Cargar proyecto de ejemplo (Prueba rápida)</button>` : ''}
        </div>
      </div>
    `;
  }

  /* ==========================================================================
   * VISTA 1: RECORRIDO (Proyecto -> Torre -> Piso -> Apto -> Actividades)
   * ========================================================================== */
  function renderRecorridoView() {
    const st = Store.state;
    const proy = Store.getProyecto(st.selectedProyectoId);
    if (!proy) return '';

    const torres = Store.getTorres(proy.id);
    const pisos = Store.getPisos(proy.id, st.selectedTorre, true);
    const aptosPiso = Store.getAptos(proy.id, st.selectedTorre, st.selectedPiso, true);
    const todosAptosTorre = Store.getAptos(proy.id, st.selectedTorre, '', true);
    const { vigentes, porClave } = Store.buildProjectIndex(proy.id);
    const actividades = proy.actividades || [];

    // Barra superior de Proyecto y Torre
    const filterHtml = `
      <div class="filter-bar">
        <div class="field-group">
          <label>Proyecto</label>
          <select id="sel-proyecto">
            ${st.proyectos.map(p => `<option value="${esc(p.id)}" ${p.id === proy.id ? 'selected' : ''}>${esc(p.nombre)}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label>Torre</label>
          <select id="sel-torre" ${!torres.length ? 'disabled' : ''}>
            ${torres.length
              ? torres.map(t => `<option value="${esc(t)}" ${t === st.selectedTorre ? 'selected' : ''}>${esc(t)}</option>`).join('')
              : `<option value="">Sin torres creadas</option>`}
          </select>
        </div>
      </div>
    `;

    if (!torres.length) {
      return filterHtml + `
        <div class="card empty-state">
          <p>Este proyecto aún no tiene torres registradas.</p>
          ${st.editMode ? `<button class="btn btn-primary" data-action="go-add-tower">Agregar torre</button>` : ''}
        </div>
      `;
    }

    // Tira de pisos ordenados ascendentemente
    const pisosChips = pisos.map(p => {
      const aptosDeP = Store.getAptos(proy.id, st.selectedTorre, p, true);
      const cnt = Store.calcularConteo(aptosDeP, actividades, vigentes);
      const cls = [
        'nav-chip',
        p === st.selectedPiso ? 'active' : '',
        cnt.vencido > 0 ? 'has-venc' : '',
        cnt.pct === 100 && cnt.total > cnt.na ? 'is-done' : ''
      ].filter(Boolean).join(' ');
      return `
        <button class="${cls}" data-action="select-piso" data-piso="${esc(p)}">
          <strong>Piso ${esc(p)}</strong>
          <small>${cnt.pct}% · ${aptosDeP.length} aptos</small>
        </button>
      `;
    }).join('');

    // Tira de apartamentos del piso ordenados ascendentemente
    const aptosChips = aptosPiso.map(a => {
      const cnt = Store.calcularConteo([a], actividades, vigentes);
      const cls = [
        'nav-chip',
        a.id === st.selectedAptoId ? 'active' : '',
        cnt.vencido > 0 ? 'has-venc' : '',
        cnt.pct === 100 && cnt.total > cnt.na ? 'is-done' : ''
      ].filter(Boolean).join(' ');
      const sub = cnt.pendiente > 0
        ? `${cnt.realizado}/${actividades.length - cnt.na} · ${cnt.pendiente} pend`
        : `${cnt.realizado}/${actividades.length - cnt.na} listas`;
      return `
        <button class="${cls}" data-action="select-apto" data-apto="${esc(a.id)}">
          <strong>Apto ${esc(a.apto)}</strong>
          <small>${esc(sub)}</small>
        </button>
      `;
    }).join('');

    const aptoActual = aptosPiso.find(a => a.id === st.selectedAptoId) || aptosPiso[0];
    if (!aptoActual) {
      return filterHtml + `<div class="card empty-state">No hay apartamentos activos en este piso.</div>`;
    }

    const idxEnTorre = todosAptosTorre.findIndex(a => a.id === aptoActual.id);
    const prevApto = idxEnTorre > 0 ? todosAptosTorre[idxEnTorre - 1] : null;
    const nextApto = idxEnTorre >= 0 && idxEnTorre < todosAptosTorre.length - 1 ? todosAptosTorre[idxEnTorre + 1] : null;
    const cntApto = Store.calcularConteo([aptoActual], actividades, vigentes);

    // Barra de calificación múltiple (en modo edición)
    let batchHtml = '';
    if (st.editMode) {
      const selCount = ui.selectedActs.size;
      batchHtml = `
        <div class="batch-bar">
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px">
            <button class="btn btn-sm ${ui.multiSelectMode ? 'btn-primary' : ''}" data-action="toggle-multiselect">
              ${ui.multiSelectMode ? 'Salir de selección múltiple' : 'Calificar varias al tiempo'}
            </button>
            ${ui.multiSelectMode ? `
              <button class="btn btn-sm" data-action="select-unreviewed-acts">Marcar sin revisar</button>
              <button class="btn btn-sm" data-action="select-all-acts">Todas</button>
              <button class="btn btn-sm" data-action="clear-selected-acts">Ninguna</button>
              <span style="font-size:12px;font-weight:700;color:var(--primary-dark)">${selCount} seleccionada(s)</span>
            ` : `<span style="font-size:12px;color:var(--muted)">Toca un estado para guardar al instante, o usa selección múltiple.</span>`}
          </div>
          ${ui.multiSelectMode && selCount > 0 ? `
            <div style="display:flex;flex-wrap:wrap;gap:6px">
              <button class="btn btn-sm" style="background:var(--ok-bg);color:var(--ok-text);border-color:var(--ok-border)" data-action="batch-apply" data-estado="Realizado">✓ Marcar Realizado (${selCount})</button>
              <button class="btn btn-sm" style="background:var(--pend-bg);color:var(--pend-text);border-color:var(--pend-border)" data-action="open-batch-pendiente">! Marcar Pendiente (${selCount})</button>
              <button class="btn btn-sm" style="background:var(--na-bg);color:var(--na-text);border-color:var(--na-border)" data-action="batch-apply" data-estado="N/A">— Marcar N/A (${selCount})</button>
            </div>
          ` : ''}
        </div>
      `;
    }

    // Tarjetas de actividades del apartamento activo
    const actCardsHtml = actividades.map(act => {
      const key = aptoActual.id + '|' + act;
      const vig = vigentes[key] || null;
      const regs = porClave[key] || [];
      const venc = vig ? Store.isVencido(vig) : false;
      const atraso = vig ? Store.diasAtraso(vig) : 0;

      const contratistasAsignados = Store.getContratistasActividad(proy, aptoActual.torre, act);
      const savedChoice = ui.contractorChoiceByAct[aptoActual.torre + '|' + act];
      const contratistaActivo = (vig && vig.contratista) || savedChoice || contratistasAsignados[0] || '';

      let estadoVisual = 'Sin';
      let pillLabel = 'Sin revisar';
      if (vig) {
        if (venc) {
          estadoVisual = 'Vencido';
          pillLabel = `Vencido (${atraso} d)`;
        } else if (vig.estado === 'N/A') {
          estadoVisual = 'NA';
          pillLabel = 'N/A';
        } else {
          estadoVisual = vig.estado;
          pillLabel = vig.estado;
        }
      }

      const isDrawerOpen = st.editMode && ui.openDrawerAct === act;
      const checked = ui.selectedActs.has(act);

      // Selector rápido de contratista cuando hay > 1 asignados a esta actividad
      let contratistaMetaHtml = '';
      if (st.editMode && contratistasAsignados.length > 1) {
        contratistaMetaHtml = `
          <span>Contratista:
            <select class="inline-contr-select" data-act="${esc(act)}" style="width:auto;padding:2px 6px;font-size:12px">
              ${contratistasAsignados.map(c => `<option value="${esc(c)}" ${c === contratistaActivo ? 'selected' : ''}>${esc(c)}</option>`).join('')}
            </select>
          </span>
        `;
      } else if (contratistaActivo) {
        contratistaMetaHtml = `<span>Contratista: <b>${esc(contratistaActivo)}</b></span>`;
      }

      return `
        <div class="act-card st-${estadoVisual}">
          <div class="act-top">
            <div class="act-info">
              ${st.editMode && ui.multiSelectMode ? `
                <input type="checkbox" class="act-check" data-action="check-act" data-act="${esc(act)}" ${checked ? 'checked' : ''}>
              ` : ''}
              <div style="flex:1">
                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px">
                  <span class="act-name">${esc(act)}</span>
                  <span class="st-pill ${estadoVisual}">${esc(pillLabel)}</span>
                  ${vig && vig._optimistic ? `<span style="font-size:11px;color:#d97706">(por sincronizar)</span>` : ''}
                </div>
                <div class="act-meta">
                  ${contratistaMetaHtml}
                  ${vig && vig.fechaCompromiso ? `<span>Compromiso: <b>${esc(formatDisplayDate(vig.fechaCompromiso))}</b></span>` : ''}
                  ${vig ? `<span>Últ. rev: ${esc(formatDisplayDate(vig.fechaHora, true))} (${esc(vig.inspector)})</span>` : ''}
                  ${regs.length > 0 ? `<button class="btn btn-sm" style="padding:2px 7px;font-size:11px" data-action="open-history" data-apto="${esc(aptoActual.id)}" data-act="${esc(act)}">Historial (${regs.length})</button>` : ''}
                </div>
                ${vig && vig.comentario ? `
                  <div style="margin-top:6px;padding:6px 9px;background:#f8fafc;border-radius:6px;font-size:12.5px">
                    ${esc(vig.comentario).replace(/\n/g, '<br>')}
                  </div>
                ` : ''}
                ${vig && vig.fotos && vig.fotos.length ? renderPhotoThumbs(vig.fotos, false) : ''}
              </div>
            </div>

            ${st.editMode ? `
              <div class="state-btns">
                <button class="q-btn realizado ${vig && vig.estado === 'Realizado' ? 'active' : ''}"
                  data-action="quick-rate" data-act="${esc(act)}" data-estado="Realizado">
                  ✓ Realizado
                </button>
                <button class="q-btn pendiente ${vig && vig.estado === 'Pendiente' ? 'active' : ''}"
                  data-action="open-drawer" data-act="${esc(act)}" data-estado="Pendiente">
                  ! Pendiente
                </button>
                <button class="q-btn na ${vig && vig.estado === 'N/A' ? 'active' : ''}"
                  data-action="quick-rate" data-act="${esc(act)}" data-estado="N/A">
                  — N/A
                </button>
                <button class="btn btn-sm btn-note-extra" title="Calificar agregando comentario o foto"
                  data-action="open-drawer" data-act="${esc(act)}" data-estado="Realizado">
                  + Nota / Foto
                </button>
              </div>
            ` : ''}
          </div>

          ${isDrawerOpen ? renderActivityDrawer(proy, aptoActual, act, contratistasAsignados) : ''}
        </div>
      `;
    }).join('');

    return `
      ${filterHtml}
      <div class="card" style="padding:12px">
        <div class="strip-label">Pisos (Orden ascendente)</div>
        <div class="chip-strip">${pisosChips}</div>
        <div class="strip-label">Apartamentos · Piso ${esc(st.selectedPiso)}</div>
        <div class="chip-strip" style="margin-bottom:0">${aptosChips}</div>
      </div>

      <div class="apto-banner">
        <div>
          <h2>${esc(st.selectedTorre)} · Piso ${esc(aptoActual.piso)} · Apto ${esc(aptoActual.apto)}</h2>
          <div style="font-size:12.5px;color:var(--muted);margin-top:2px">
            Avance apto: <b>${cntApto.pct}%</b> (${cntApto.realizado} realizados, ${cntApto.pendiente} pendientes, ${cntApto.na} N/A, ${cntApto.sinRevisar} sin revisar)
          </div>
        </div>
        <div class="apto-nav-btns">
          <button class="btn btn-sm" ${!prevApto ? 'disabled' : ''} data-action="jump-apto" data-piso="${prevApto ? esc(prevApto.piso) : ''}" data-apto="${prevApto ? esc(prevApto.id) : ''}">
            ← ${prevApto ? 'Apto ' + esc(prevApto.apto) : 'Inicio'}
          </button>
          <button class="btn btn-sm btn-primary" ${!nextApto ? 'disabled' : ''} data-action="jump-apto" data-piso="${nextApto ? esc(nextApto.piso) : ''}" data-apto="${nextApto ? esc(nextApto.id) : ''}">
            ${nextApto ? 'Apto ' + esc(nextApto.apto) + ' →' : 'Fin torre'}
          </button>
        </div>
      </div>

      ${batchHtml}
      <div class="act-list">${actCardsHtml}</div>
    `;
  }

  function renderActivityDrawer(proy, aptoActual, act, contratistasAsignados) {
    const d = ui.drawerDraft;
    const isPend = ui.drawerTargetState === 'Pendiente';

    return `
      <div class="inline-drawer">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
          <strong style="color:var(--primary-dark)">Detalle de revisión · Estado:
            <select id="drawer-estado" style="width:auto;padding:4px 8px;margin-left:4px">
              <option value="Pendiente" ${ui.drawerTargetState === 'Pendiente' ? 'selected' : ''}>Pendiente</option>
              <option value="Realizado" ${ui.drawerTargetState === 'Realizado' ? 'selected' : ''}>Realizado (con nota/foto)</option>
              <option value="N/A" ${ui.drawerTargetState === 'N/A' ? 'selected' : ''}>N/A (con nota)</option>
            </select>
          </strong>
          <button class="btn btn-sm" data-action="close-drawer">Cerrar</button>
        </div>

        <div class="form-grid">
          <div class="field-group">
            <label>Contratista responsable</label>
            ${contratistasAsignados.length > 0 ? `
              <select id="drawer-contratista">
                ${contratistasAsignados.map(c => `<option value="${esc(c)}" ${d.contratista === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
                <option value="__OTRO__" ${d.contratista === '__OTRO__' ? 'selected' : ''}>Otro contratista...</option>
              </select>
              ${d.contratista === '__OTRO__' ? `
                <input type="text" id="drawer-contratista-custom" placeholder="Nombre del contratista" value="${esc(d.contratistaCustom)}" style="margin-top:6px">
              ` : ''}
            ` : `
              <input type="text" id="drawer-contratista-custom" placeholder="Nombre del contratista (opcional)" value="${esc(d.contratistaCustom || d.contratista)}">
            `}
          </div>

          ${isPend ? `
            <div class="field-group">
              <label>Fecha de compromiso</label>
              <input type="date" id="drawer-compromiso" value="${esc(d.fechaCompromiso)}">
            </div>
          ` : ''}
        </div>

        <div class="field-group" style="margin-bottom:10px">
          <label>${isPend ? 'Observación / Detalle del pendiente' : 'Comentario de revisión'}</label>
          <textarea id="drawer-comentario" rows="2" placeholder="${isPend ? 'Ej: Falta remate en filo de ventana y boquilla en ducha...' : 'Observación opcional...'}">${esc(d.comentario)}</textarea>
        </div>

        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px">
          <div>
            <label class="btn btn-sm" style="cursor:pointer">
              📷 ${d.uploadingPhoto ? 'Procesando foto...' : 'Tomar / Adjuntar foto'}
              <input type="file" accept="image/*" capture="environment" id="drawer-photo-input" hidden ${d.uploadingPhoto ? 'disabled' : ''}>
            </label>
            <span style="font-size:11.5px;color:var(--muted);margin-left:6px">${d.fotos.length}/${window.APP_CONFIG.MAX_PHOTOS_PER_REVIEW} fotos</span>
            ${renderPhotoThumbs(d.fotos, true)}
          </div>

          <div style="display:flex;gap:8px">
            <button class="btn" data-action="close-drawer">Cancelar</button>
            <button class="btn btn-primary" ${d.uploadingPhoto ? 'disabled' : ''} data-action="save-drawer" data-act="${esc(act)}">
              Guardar ${esc(ui.drawerTargetState)}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function renderPhotoThumbs(fotos, allowDelete) {
    if (!fotos || !fotos.length) return '';
    return `
      <div class="thumbs-row">
        ${fotos.map((f, idx) => `
          <div class="thumb-box">
            <a href="${esc(f.url || f.thumbUrl)}" target="_blank" rel="noopener">
              <img src="${esc(f.thumbUrl || f.url)}" alt="${esc(f.nombre || 'Foto')}">
            </a>
            ${allowDelete ? `<button type="button" class="thumb-del" data-action="remove-drawer-photo" data-idx="${idx}">×</button>` : ''}
          </div>
        `).join('')}
      </div>
    `;
  }

  /* ==========================================================================
   * VISTA 2: PENDIENTES Y VENCIDOS (Control operativo)
   * ========================================================================== */
  function renderPendientesView() {
    const st = Store.state;
    const proy = Store.getProyecto(st.selectedProyectoId);
    if (!proy) return '';

    const torres = Store.getTorres(proy.id);
    const torreFiltro = ui.pendTorre === '__ALL__' ? '' : ui.pendTorre;
    const analitica = Store.obtenerAnaliticaProyecto(proy.id, torreFiltro);
    if (!analitica) return '';

    const pisosDisp = Store.getPisos(proy.id, torreFiltro, true);
    const contratistasDisp = [...new Set(analitica.pendientesAbiertos.map(p => p.contratista))].sort(Store.cmpNatural);

    // Aplicar sub-filtros
    const filtrados = analitica.pendientesAbiertos.filter(item => {
      if (ui.pendPiso !== '__ALL__' && item.piso !== ui.pendPiso) return false;
      if (ui.pendActividad !== '__ALL__' && item.actividad !== ui.pendActividad) return false;
      if (ui.pendContratista !== '__ALL__' && item.contratista !== ui.pendContratista) return false;
      if (ui.pendSoloVencidos && !item.vencido) return false;
      if (ui.pendSearch.trim()) {
        const q = ui.pendSearch.trim().toLowerCase();
        const hay = [item.apto, item.actividad, item.comentario, item.contratista, item.torre]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const vencidosFiltrados = filtrados.filter(x => x.vencido).length;

    return `
      <div class="filter-bar">
        <div class="field-group">
          <label>Proyecto</label>
          <select id="pend-proyecto">
            ${st.proyectos.map(p => `<option value="${esc(p.id)}" ${p.id === proy.id ? 'selected' : ''}>${esc(p.nombre)}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label>Torre</label>
          <select id="pend-torre">
            <option value="__ALL__" ${ui.pendTorre === '__ALL__' ? 'selected' : ''}>Todas las torres</option>
            ${torres.map(t => `<option value="${esc(t)}" ${ui.pendTorre === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label>Piso</label>
          <select id="pend-piso">
            <option value="__ALL__" ${ui.pendPiso === '__ALL__' ? 'selected' : ''}>Todos los pisos</option>
            ${pisosDisp.map(p => `<option value="${esc(p)}" ${ui.pendPiso === p ? 'selected' : ''}>Piso ${esc(p)}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label>Actividad</label>
          <select id="pend-actividad">
            <option value="__ALL__" ${ui.pendActividad === '__ALL__' ? 'selected' : ''}>Todas las actividades</option>
            ${(proy.actividades || []).map(a => `<option value="${esc(a)}" ${ui.pendActividad === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label>Contratista</label>
          <select id="pend-contratista">
            <option value="__ALL__" ${ui.pendContratista === '__ALL__' ? 'selected' : ''}>Todos</option>
            ${contratistasDisp.map(c => `<option value="${esc(c)}" ${ui.pendContratista === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label>Buscar apto / nota</label>
          <input type="text" id="pend-search" placeholder="Ej: 302, boquilla..." value="${esc(ui.pendSearch)}">
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Pendientes vigentes: ${filtrados.length} ${vencidosFiltrados > 0 ? `<span style="color:var(--venc-text)">(${vencidosFiltrados} vencidos)</span>` : ''}</h3>
          </div>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;cursor:pointer">
            <input type="checkbox" id="pend-solo-venc" ${ui.pendSoloVencidos ? 'checked' : ''}>
            Mostrar solo vencidos
          </label>
        </div>

        ${!filtrados.length ? `
          <div class="empty-state">No hay pendientes abiertos con los filtros seleccionados.</div>
        ` : `
          <!-- Tarjetas optimizadas para celular -->
          <div class="pend-mobile-list">
            ${filtrados.map(item => `
              <div class="pend-m-card ${item.vencido ? 'is-venc' : ''}">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
                  <div>
                    <strong style="font-size:14.5px;color:var(--primary-dark)">${esc(item.torre)} · Piso ${esc(item.piso)} · Apto ${esc(item.apto)}</strong>
                    <div style="font-weight:700;margin-top:2px">${esc(item.actividad)}</div>
                  </div>
                  ${item.vencido
                    ? `<span class="st-pill Vencido">Vencido (${item.diasAtraso} d)</span>`
                    : `<span class="st-pill Pendiente">Pendiente</span>`}
                </div>
                <div style="font-size:12px;color:var(--muted);margin-top:5px">
                  Contratista: <b>${esc(item.contratista)}</b> · Compromiso: <b>${esc(formatDisplayDate(item.fechaCompromiso))}</b> · Abierto: ${item.diasAbierto} d
                </div>
                ${item.comentario ? `<div style="margin-top:6px;padding:6px 8px;background:#f8fafc;border-radius:6px;font-size:13px">${esc(item.comentario).replace(/\n/g, '<br>')}</div>` : ''}
                ${renderPhotoThumbs(item.fotos, false)}
                <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:9px">
                  ${st.editMode ? `
                    <button class="btn btn-sm" style="flex:1;background:var(--ok-bg);color:var(--ok-text);border-color:var(--ok-border)"
                      data-action="close-pending-now"
                      data-apto="${esc(item.aptoId)}"
                      data-act="${esc(item.actividad)}"
                      data-contr="${esc(item.contratista)}">
                      ✓ Marcar Realizado
                    </button>
                  ` : ''}
                  <button class="btn btn-sm" data-action="go-to-apto-from-list"
                    data-torre="${esc(item.torre)}"
                    data-piso="${esc(item.piso)}"
                    data-apto="${esc(item.aptoId)}">
                    Ir al apto
                  </button>
                  <button class="btn btn-sm" data-action="open-history"
                    data-apto="${esc(item.aptoId)}"
                    data-act="${esc(item.actividad)}">
                    Historial
                  </button>
                </div>
              </div>
            `).join('')}
          </div>

          <!-- Tabla amplia para escritorio -->
          <div class="table-scroll pend-desktop-table">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Ubicación</th>
                  <th>Actividad</th>
                  <th>Observación / Fotos</th>
                  <th>Contratista</th>
                  <th>Compromiso</th>
                  <th>Estado / Tiempo</th>
                  <th>Acciones</th>
                </tr>
              </thead>
              <tbody>
                ${filtrados.map(item => `
                  <tr>
                    <td>
                      <strong>${esc(item.torre)} · Apto ${esc(item.apto)}</strong>
                      <div style="font-size:11.5px;color:var(--muted)">Piso ${esc(item.piso)}</div>
                    </td>
                    <td><strong>${esc(item.actividad)}</strong></td>
                    <td>
                      <div>${item.comentario ? esc(item.comentario).replace(/\n/g, '<br>') : '<span style="color:var(--muted)">Sin detalle</span>'}</div>
                      ${renderPhotoThumbs(item.fotos, false)}
                    </td>
                    <td>${esc(item.contratista)}</td>
                    <td>${esc(formatDisplayDate(item.fechaCompromiso))}</td>
                    <td>
                      ${item.vencido
                        ? `<span class="st-pill Vencido">Vencido (${item.diasAtraso} d)</span>`
                        : `<span class="st-pill Pendiente">Pendiente</span>`}
                      <div style="font-size:11px;color:var(--muted);margin-top:3px">Abierto hace ${item.diasAbierto} d</div>
                    </td>
                    <td>
                      <div style="display:flex;flex-wrap:wrap;gap:5px">
                        ${st.editMode ? `
                          <button class="btn btn-sm" style="background:var(--ok-bg);color:var(--ok-text);border-color:var(--ok-border)"
                            data-action="close-pending-now"
                            data-apto="${esc(item.aptoId)}"
                            data-act="${esc(item.actividad)}"
                            data-contr="${esc(item.contratista)}">
                            ✓ Realizado
                          </button>
                        ` : ''}
                        <button class="btn btn-sm" data-action="go-to-apto-from-list"
                          data-torre="${esc(item.torre)}"
                          data-piso="${esc(item.piso)}"
                          data-apto="${esc(item.aptoId)}">
                          Ir al apto
                        </button>
                        <button class="btn btn-sm" data-action="open-history"
                          data-apto="${esc(item.aptoId)}"
                          data-act="${esc(item.actividad)}">
                          Historial
                        </button>
                      </div>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>
    `;
  }

  /* ==========================================================================
   * VISTA 3: ESTADÍSTICAS Y MATRIZ VISUAL DE AVANCE
   * ========================================================================== */
  function renderEstadisticasView() {
    const st = Store.state;
    const proy = Store.getProyecto(st.selectedProyectoId);
    if (!proy) return '';

    const torres = Store.getTorres(proy.id);
    const filtroTorre = (ui.statsTorre !== '__ALL__' && torres.includes(ui.statsTorre)) ? ui.statsTorre : '';
    const an = Store.obtenerAnaliticaProyecto(proy.id, filtroTorre);
    if (!an) return '';

    const g = an.resumenGlobal;

    // Matriz por piso (se muestra cuando hay una torre seleccionada o la primera disponible)
    const torreMatriz = filtroTorre || torres[0] || '';
    const pisosMatriz = torreMatriz ? Store.getPisos(proy.id, torreMatriz, true) : [];

    return `
      <div class="filter-bar">
        <div class="field-group">
          <label>Proyecto</label>
          <select id="stats-proyecto">
            ${st.proyectos.map(p => `<option value="${esc(p.id)}" ${p.id === proy.id ? 'selected' : ''}>${esc(p.nombre)}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label>Alcance del análisis</label>
          <select id="stats-torre">
            <option value="__ALL__" ${!filtroTorre ? 'selected' : ''}>Todo el proyecto (${torres.length} torres)</option>
            ${torres.map(t => `<option value="${esc(t)}" ${filtroTorre === t ? 'selected' : ''}>Solo ${esc(t)}</option>`).join('')}
          </select>
        </div>
      </div>

      <!-- KPIs Ejecutivos -->
      <div class="kpi-grid">
        <div class="kpi-card" style="border-top-color:var(--primary)">
          <div class="kpi-val" style="color:var(--primary)">${g.pct}%</div>
          <div class="kpi-lbl">Avance General</div>
          <div style="font-size:11px;color:var(--muted);margin-top:3px">Realizado ÷ (Total − N/A)</div>
        </div>
        <div class="kpi-card" style="border-top-color:#0f9b8e">
          <div class="kpi-val">${g.aptosCompletos} / ${g.totalAptos}</div>
          <div class="kpi-lbl">Aptos 100% Terminados</div>
        </div>
        <div class="kpi-card" style="border-top-color:var(--ok-border)">
          <div class="kpi-val">${g.realizado}</div>
          <div class="kpi-lbl">Actividades Realizadas</div>
        </div>
        <div class="kpi-card" style="border-top-color:var(--pend-border)">
          <div class="kpi-val">${g.pendiente}</div>
          <div class="kpi-lbl">Pendientes Abiertos</div>
        </div>
        <div class="kpi-card" style="border-top-color:var(--venc-border)">
          <div class="kpi-val" style="color:${g.vencido > 0 ? 'var(--venc-text)' : 'inherit'}">${g.vencido}</div>
          <div class="kpi-lbl">Compromisos Vencidos</div>
        </div>
        <div class="kpi-card" style="border-top-color:#94a3b8">
          <div class="kpi-val">${g.sinRevisar}</div>
          <div class="kpi-lbl">Sin Revisar (${g.na} N/A)</div>
        </div>
      </div>

      <!-- Avance por Actividad (Cuellos de botella) -->
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Avance por Actividad</h3>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th width="26%">Actividad</th>
                <th width="30%">Avance</th>
                <th>Realizado</th>
                <th>Pendiente</th>
                <th>Vencidos</th>
                <th>N/A</th>
                <th>Sin revisar</th>
              </tr>
            </thead>
            <tbody>
              ${an.porActividad.map(x => `
                <tr>
                  <td><strong>${esc(x.actividad)}</strong></td>
                  <td>
                    <div style="display:flex;align-items:center;gap:8px">
                      <div class="prog-wrap"><div class="prog-fill" style="width:${x.pct}%"></div></div>
                      <strong style="min-width:38px">${x.pct}%</strong>
                    </div>
                  </td>
                  <td>${x.realizado}</td>
                  <td>${x.pendiente}</td>
                  <td style="color:${x.vencido ? 'var(--venc-text)' : 'inherit'};font-weight:${x.vencido ? '700' : '400'}">${x.vencido}</td>
                  <td>${x.na}</td>
                  <td>${x.sinRevisar}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <!-- Comparativa por Torre (si aplica) y por Piso -->
      ${!filtroTorre && an.porTorre.length > 1 ? `
        <div class="card">
          <div class="card-header"><h3 class="card-title">Comparativa por Torre</h3></div>
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Torre</th>
                  <th>Aptos 100%</th>
                  <th width="28%">Avance</th>
                  <th>Realizado</th>
                  <th>Pendiente</th>
                  <th>Vencidos</th>
                  <th>Sin revisar</th>
                </tr>
              </thead>
              <tbody>
                ${an.porTorre.map(t => `
                  <tr>
                    <td><strong>${esc(t.torre)}</strong></td>
                    <td>${t.aptosCompletos} / ${t.totalAptos}</td>
                    <td>
                      <div style="display:flex;align-items:center;gap:8px">
                        <div class="prog-wrap"><div class="prog-fill" style="width:${t.pct}%"></div></div>
                        <strong>${t.pct}%</strong>
                      </div>
                    </td>
                    <td>${t.realizado}</td>
                    <td>${t.pendiente}</td>
                    <td style="color:${t.vencido ? 'var(--venc-text)' : 'inherit'};font-weight:${t.vencido ? '700' : '400'}">${t.vencido}</td>
                    <td>${t.sinRevisar}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : ''}

      <div class="card">
        <div class="card-header"><h3 class="card-title">Avance por Piso ${filtroTorre ? '· ' + esc(filtroTorre) : ''}</h3></div>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>Piso</th>
                <th>Aptos 100%</th>
                <th width="28%">Avance</th>
                <th>Realizado</th>
                <th>Pendiente</th>
                <th>Vencidos</th>
                <th>N/A</th>
                <th>Sin revisar</th>
              </tr>
            </thead>
            <tbody>
              ${an.porPiso.map(p => `
                <tr>
                  <td><strong>Piso ${esc(p.piso)}</strong></td>
                  <td>${p.aptosCompletos} / ${p.totalAptos}</td>
                  <td>
                    <div style="display:flex;align-items:center;gap:8px">
                      <div class="prog-wrap"><div class="prog-fill" style="width:${p.pct}%"></div></div>
                      <strong>${p.pct}%</strong>
                    </div>
                  </td>
                  <td>${p.realizado}</td>
                  <td>${p.pendiente}</td>
                  <td style="color:${p.vencido ? 'var(--venc-text)' : 'inherit'};font-weight:${p.vencido ? '700' : '400'}">${p.vencido}</td>
                  <td>${p.na}</td>
                  <td>${p.sinRevisar}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <!-- Control por Contratista -->
      <div class="card">
        <div class="card-header"><h3 class="card-title">Seguimiento por Contratista</h3></div>
        ${!an.porContratista.length ? `<div class="empty-state">Aún no hay calificaciones registradas.</div>` : `
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Contratista</th>
                  <th>Actividades Realizadas</th>
                  <th>Pendientes Abiertos</th>
                  <th>Pendientes Vencidos</th>
                  <th>Pendientes Cerrados</th>
                  <th>Tiempo Promedio Cierre</th>
                </tr>
              </thead>
              <tbody>
                ${an.porContratista.map(c => `
                  <tr>
                    <td><strong>${esc(c.contratista)}</strong></td>
                    <td>${c.realizados}</td>
                    <td>${c.pendientes}</td>
                    <td style="color:${c.vencidos ? 'var(--venc-text)' : 'inherit'};font-weight:${c.vencidos ? '700' : '400'}">${c.vencidos}</td>
                    <td>${c.cerradosCount}</td>
                    <td>${c.promedioDiasCierre !== null ? c.promedioDiasCierre + ' días' : '—'}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>

      <!-- Matriz Visual Piso x Apartamento x Actividad -->
      ${torreMatriz ? renderMatrizTorreCard(proy, torreMatriz, torres, pisosMatriz, an.vigentes) : ''}
    `;
  }

  function renderMatrizTorreCard(proy, torreMatriz, torres, pisosMatriz, vigentes) {
    const acts = proy.actividades || [];
    const cellStyle = estadoKey => {
      if (estadoKey === 'Realizado') return 'background:var(--ok-bg);color:var(--ok-text)';
      if (estadoKey === 'Pendiente') return 'background:var(--pend-bg);color:var(--pend-text)';
      if (estadoKey === 'Vencido')   return 'background:var(--venc-bg);color:var(--venc-text)';
      if (estadoKey === 'N/A')       return 'background:var(--na-bg);color:var(--na-text)';
      return 'background:#f8fafc;color:#94a3b8';
    };

    return `
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Matriz de Estado por Apartamento · ${esc(torreMatriz)}</h3>
            <div style="font-size:12px;color:var(--muted)">Haz clic en cualquier apartamento o celda para ir directo a revisarlo.</div>
          </div>
          ${!ui.statsTorre || ui.statsTorre === '__ALL__' ? (torres.length > 1 ? `
            <select id="matrix-torre-switch" style="width:auto">
              ${torres.map(t => `<option value="${esc(t)}" ${t === torreMatriz ? 'selected' : ''}>Ver ${esc(t)}</option>`).join('')}
            </select>
          ` : '') : ''}
        </div>

        ${pisosMatriz.map(piso => {
          const aptosP = Store.getAptos(proy.id, torreMatriz, piso, true);
          const cnt = Store.calcularConteo(aptosP, acts, vigentes);
          return `
            <div style="margin-bottom:14px">
              <div style="background:var(--primary-soft);padding:6px 10px;border-left:4px solid var(--primary);display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:4px">
                <strong>Piso ${esc(piso)}</strong>
                <span>Avance: <b>${cnt.pct}%</b></span>
              </div>
              <div class="table-scroll">
                <table class="data-table matrix-table">
                  <thead>
                    <tr>
                      <th width="9%">Apto</th>
                      ${acts.map(a => `<th>${esc(a)}</th>`).join('')}
                    </tr>
                  </thead>
                  <tbody>
                    ${aptosP.map(a => `
                      <tr>
                        <td class="mx-cell" style="background:#eaf2ff;color:var(--primary-dark)"
                          data-action="go-to-apto-from-list" data-torre="${esc(torreMatriz)}" data-piso="${esc(piso)}" data-apto="${esc(a.id)}">
                          ${esc(a.apto)}
                        </td>
                        ${acts.map(act => {
                          const d = vigentes[a.id + '|' + act];
                          const k = !d ? '' : (Store.isVencido(d) ? 'Vencido' : d.estado);
                          return `
                            <td class="mx-cell" style="${cellStyle(k)}"
                              data-action="go-to-apto-from-list" data-torre="${esc(torreMatriz)}" data-piso="${esc(piso)}" data-apto="${esc(a.id)}"
                              title="Apto ${esc(a.apto)} · ${esc(act)}: ${esc(k || 'Sin revisar')}">
                              ${!d ? '–' : esc(k)}
                            </td>
                          `;
                        }).join('')}
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  /* ==========================================================================
   * VISTA 4: CONFIGURACIÓN (Proyectos, Torres, Piso 1, Actividades, Contratistas)
   * ========================================================================== */
  function renderConfigView() {
    const st = Store.state;
    if (!st.editMode) {
      return `
        <div class="card empty-state">
          <h3 style="margin-top:0;color:var(--primary-dark)">Configuración protegida por contraseña</h3>
          <p>En modo lectura puedes consultar recorridos, pendientes y estadísticas de todos los proyectos.<br>Para crear proyectos, agregar torres o asignar contratistas, ingresa la contraseña única.</p>
          <div style="display:flex;gap:8px;justify-content:center;margin-top:12px">
            <button class="btn btn-primary" data-action="open-login-modal">Ingresar contraseña de edición</button>
            <button class="btn" data-action="open-conn-modal">Configurar URL Google Sheet</button>
          </div>
        </div>
      `;
    }

    const hasProjects = st.proyectos.length > 0;
    const subTabs = [
      { id: 'nuevo', label: '+ Crear Proyecto Nuevo' },
      ...(hasProjects ? [
        { id: 'torres', label: 'Agregar Torre a Proyecto' },
        { id: 'asignaciones', label: 'Actividades y Contratistas' },
        { id: 'unidades', label: 'Activar / Descartar Aptos' }
      ] : []),
      { id: 'seguridad', label: 'Contraseña y Conexión' }
    ];

    if (!subTabs.some(t => t.id === ui.configSubTab)) {
      ui.configSubTab = 'nuevo';
    }

    let bodyHtml = '';
    if (ui.configSubTab === 'nuevo') bodyHtml = renderConfigNuevoProyecto();
    else if (ui.configSubTab === 'torres') bodyHtml = renderConfigAgregarTorre();
    else if (ui.configSubTab === 'asignaciones') bodyHtml = renderConfigAsignaciones();
    else if (ui.configSubTab === 'unidades') bodyHtml = renderConfigUnidades();
    else if (ui.configSubTab === 'seguridad') bodyHtml = renderConfigSeguridad();

    return `
      <div class="chip-strip" style="margin-bottom:12px">
        ${subTabs.map(t => `
          <button class="btn ${ui.configSubTab === t.id ? 'btn-primary' : ''}" data-action="switch-config-sub" data-sub="${t.id}">
            ${esc(t.label)}
          </button>
        `).join('')}
      </div>
      ${bodyHtml}
    `;
  }

  function buildPiso1AptosList(aptosPorPiso, inicioConsecutivo) {
    const n = Math.max(1, Number(aptosPorPiso) || 1);
    const ini = Math.max(1, Number(inicioConsecutivo) || 1);
    const list = [];
    for (let i = 0; i < n; i++) {
      const c = ini + i;
      const suf = n >= 100 ? String(c).padStart(3, '0') : String(c).padStart(2, '0');
      list.push('1' + suf);
    }
    return list;
  }

  function calcularPreviewTorre(cfg) {
    const pIni = Math.max(1, Number(cfg.pisoInicial) || 1);
    const pFin = Math.max(pIni, Number(cfg.cantidadPisos) || 1);
    const xPiso = Math.max(1, Number(cfg.aptosPorPiso) || 1);
    let totalActivos = 0;
    let pisosIncluidos = 0;
    for (let p = pIni; p <= pFin; p++) {
      if (p === 1 && cfg.modoPiso1 === 'excluir_todo') continue;
      pisosIncluidos++;
      if (p === 1 && cfg.modoPiso1 === 'seleccionar') {
        totalActivos += (cfg.aptosPiso1Activos || []).length;
      } else {
        totalActivos += xPiso;
      }
    }
    return { pisosIncluidos, totalActivos };
  }

  function renderConfigNuevoProyecto() {
    const d = ui.newProj;
    const numTorres = Math.max(1, Math.min(20, Number(d.cantidadTorresIniciales) || 1));
    const usarDiferentes = numTorres > 1 && d.modoTorres === 'diferentes';

    if (usarDiferentes) {
      ensureIndividualTowersCount(d);
    }

    let specHtml = '';
    let previewHtml = '';

    if (!usarDiferentes) {
      const piso1Candidates = buildPiso1AptosList(d.aptosPorPiso, d.inicioConsecutivo);
      const prev = calcularPreviewTorre(d);

      specHtml = `
        <h4 style="margin:0 0 10px;color:var(--primary-dark)">
          Especificación de Pisos y Apartamentos ${numTorres > 1 ? '(Aplicada por igual a las ' + numTorres + ' torres)' : ''}
        </h4>

        <div class="form-grid">
          <div class="field-group">
            <label>Piso inicial</label>
            <input type="number" min="1" max="99" id="np-piso-ini" value="${d.pisoInicial}">
          </div>
          <div class="field-group">
            <label>Piso final (Cantidad de pisos)</label>
            <input type="number" min="1" max="99" id="np-pisos" value="${d.cantidadPisos}">
          </div>
          <div class="field-group">
            <label>Apartamentos por piso (Consecutivo)</label>
            <input type="number" min="1" max="99" id="np-aptos-piso" value="${d.aptosPorPiso}">
          </div>
          <div class="field-group">
            <label>Inicia consecutivo en</label>
            <input type="number" min="1" max="99" id="np-consec-ini" value="${d.inicioConsecutivo}" title="1 genera 01, 02... (Ej: 101, 102)">
          </div>
        </div>

        ${Number(d.pisoInicial) === 1 ? `
          <div class="field-group" style="margin-bottom:10px">
            <label>Configuración del Primer Piso (Locales / Zonas comunes)</label>
            <select id="np-modo-piso1">
              <option value="todos" ${d.modoPiso1 === 'todos' ? 'selected' : ''}>Todos los apartamentos del piso 1 son vivienda (Incluir todos)</option>
              <option value="excluir_todo" ${d.modoPiso1 === 'excluir_todo' ? 'selected' : ''}>Descartar TODO el primer piso</option>
              <option value="seleccionar" ${d.modoPiso1 === 'seleccionar' ? 'selected' : ''}>Seleccionar manualmente qué aptos del piso 1 SÍ son vivienda</option>
            </select>
          </div>

          ${d.modoPiso1 === 'seleccionar' ? `
            <div style="background:#f8fafc;padding:10px;border-radius:8px;border:1px solid var(--border);margin-bottom:10px">
              <div style="font-size:12px;font-weight:700;margin-bottom:6px">Marca los apartamentos del Piso 1 que SÍ entran a revisión:</div>
              <div style="display:flex;flex-wrap:wrap;gap:10px">
                ${piso1Candidates.map(ap => `
                  <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;background:#fff;padding:4px 10px;border-radius:6px;border:1px solid var(--border)">
                    <input type="checkbox" class="np-piso1-check" value="${esc(ap)}" ${d.aptosPiso1Activos.includes(ap) ? 'checked' : ''}>
                    Apto ${esc(ap)}
                  </label>
                `).join('')}
              </div>
            </div>
          ` : ''}
        ` : ''}
      `;

      previewHtml = `
        <div style="background:var(--primary-soft);padding:9px 12px;border-radius:8px;font-size:12.5px;margin-bottom:14px">
          Vista previa: Se crearán <b>${numTorres} torre(s)</b> · <b>${prev.pisosIncluidos} pisos con vivienda</b> por torre · <b>${prev.totalActivos * numTorres} apartamentos activos</b> en total (ej. ${d.pisoInicial}${String(d.inicioConsecutivo).padStart(2, '0')} al ${d.cantidadPisos}${String(Number(d.inicioConsecutivo) + Number(d.aptosPorPiso) - 1).padStart(2, '0')}).
        </div>
      `;
    } else {
      let sumaTotalAptos = 0;
      const bloquesTorres = d.torresIndividuales.map((tItem, idx) => {
        const p1List = buildPiso1AptosList(tItem.aptosPorPiso, tItem.inicioConsecutivo);
        const pTorre = calcularPreviewTorre(tItem);
        sumaTotalAptos += pTorre.totalActivos;

        return `
          <div class="tower-cfg-card">
            <div class="tower-cfg-head">
              <strong style="font-size:14px;color:var(--primary-dark)">Configuración Torre #${idx + 1} (${pTorre.totalActivos} aptos activos)</strong>
              ${idx > 0 ? `
                <button type="button" class="btn btn-sm" data-action="np-copy-prev-tower" data-idx="${idx}">
                  Copiar datos de Torre #${idx}
                </button>
              ` : ''}
            </div>

            <div class="form-grid">
              <div class="field-group">
                <label>Nombre de esta Torre *</label>
                <input type="text" class="npt-nombre" data-idx="${idx}" placeholder="Ej: Torre ${idx + 1}" value="${esc(tItem.nombre)}">
              </div>
              <div class="field-group">
                <label>Piso inicial</label>
                <input type="number" min="1" max="99" class="npt-piso-ini" data-idx="${idx}" value="${tItem.pisoInicial}">
              </div>
              <div class="field-group">
                <label>Piso final (Cant. pisos)</label>
                <input type="number" min="1" max="99" class="npt-pisos" data-idx="${idx}" value="${tItem.cantidadPisos}">
              </div>
              <div class="field-group">
                <label>Aptos por piso</label>
                <input type="number" min="1" max="99" class="npt-aptos-piso" data-idx="${idx}" value="${tItem.aptosPorPiso}">
              </div>
              <div class="field-group">
                <label>Inicia consecutivo en</label>
                <input type="number" min="1" max="99" class="npt-consec-ini" data-idx="${idx}" value="${tItem.inicioConsecutivo}">
              </div>
            </div>

            ${Number(tItem.pisoInicial) === 1 ? `
              <div class="field-group" style="margin-bottom:8px">
                <label>Primer Piso (${esc(tItem.nombre || 'Torre ' + (idx + 1))})</label>
                <select class="npt-modo-piso1" data-idx="${idx}">
                  <option value="todos" ${tItem.modoPiso1 === 'todos' ? 'selected' : ''}>Todos los aptos del piso 1 son vivienda</option>
                  <option value="excluir_todo" ${tItem.modoPiso1 === 'excluir_todo' ? 'selected' : ''}>Descartar TODO el primer piso</option>
                  <option value="seleccionar" ${tItem.modoPiso1 === 'seleccionar' ? 'selected' : ''}>Seleccionar cuáles aptos del piso 1 SÍ aplican</option>
                </select>
              </div>

              ${tItem.modoPiso1 === 'seleccionar' ? `
                <div style="background:#fff;padding:8px 10px;border-radius:8px;border:1px solid var(--border)">
                  <div style="font-size:11.5px;font-weight:700;margin-bottom:6px">Aptos activos en Piso 1 de ${esc(tItem.nombre || 'Torre ' + (idx + 1))}:</div>
                  <div style="display:flex;flex-wrap:wrap;gap:8px">
                    ${p1List.map(ap => `
                      <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;padding:4px 9px;border-radius:6px;border:1px solid var(--border)">
                        <input type="checkbox" class="npt-piso1-check" data-idx="${idx}" value="${esc(ap)}" ${(tItem.aptosPiso1Activos || []).includes(ap) ? 'checked' : ''}>
                        Apto ${esc(ap)}
                      </label>
                    `).join('')}
                  </div>
                </div>
              ` : ''}
            ` : ''}
          </div>
        `;
      }).join('');

      specHtml = `
        <h4 style="margin:0 0 10px;color:var(--primary-dark)">Especificación Independiente por Torre (${numTorres} torres)</h4>
        ${bloquesTorres}
      `;

      previewHtml = `
        <div style="background:var(--primary-soft);padding:9px 12px;border-radius:8px;font-size:12.5px;margin-bottom:14px">
          Vista previa total: Se crearán <b>${numTorres} torres con configuración propia</b> sumando <b>${sumaTotalAptos} apartamentos activos</b>.
        </div>
      `;
    }

    return `
      <div class="card">
        <h3 class="card-title" style="margin-bottom:12px">Crear Nuevo Proyecto</h3>

        <div class="form-grid">
          <div class="field-group">
            <label>Nombre del Proyecto *</label>
            <input type="text" id="np-nombre" placeholder="Ej: Reserva del Parque" value="${esc(d.nombre)}">
          </div>
          <div class="field-group">
            <label>Cantidad de torres a crear ahora</label>
            <input type="number" min="1" max="20" id="np-num-torres" value="${numTorres}" title="Puedes empezar con 1 y agregar más torres después">
          </div>
          ${numTorres === 1 ? `
            <div class="field-group">
              <label>Nombre de la Torre inicial</label>
              <input type="text" id="np-torre-nombre" placeholder="Ej: Torre 1 o Torre C" value="${esc(d.torreNombre)}">
            </div>
          ` : `
            <div class="field-group">
              <label>¿Las torres son iguales o diferentes?</label>
              <select id="np-modo-torres">
                <option value="iguales" ${d.modoTorres === 'iguales' ? 'selected' : ''}>Todas las torres son iguales</option>
                <option value="diferentes" ${d.modoTorres === 'diferentes' ? 'selected' : ''}>Tienen configuraciones diferentes</option>
              </select>
            </div>
          `}
        </div>

        <hr style="border:0;border-top:1px solid var(--border);margin:14px 0">
        ${specHtml}
        ${previewHtml}

        <hr style="border:0;border-top:1px solid var(--border);margin:14px 0">
        <h4 style="margin:0 0 6px;color:var(--primary-dark)">Conjunto de Actividades y Contratistas Asignados (Opcional)</h4>
        <p style="margin:0 0 10px;font-size:12px;color:var(--muted)">Puedes asignar uno o varios contratistas separados por coma (ej: <i>Construmuros, Mampostería Pérez</i>).</p>

        <div style="display:flex;gap:8px;margin-bottom:10px">
          <input type="text" id="np-nueva-act" placeholder="Agregar otra actividad (ej: Estuco, Pintura, Carpintería)...">
          <button class="btn" data-action="np-add-act">+ Agregar</button>
        </div>

        <div class="table-scroll" style="margin-bottom:14px">
          <table class="data-table">
            <thead>
              <tr>
                <th width="8%">Orden</th>
                <th width="34%">Actividad</th>
                <th>Contratista(s) asignado(s) (separados por coma si hay varios)</th>
                <th width="14%">Acción</th>
              </tr>
            </thead>
            <tbody>
              ${d.actividades.map((act, idx) => `
                <tr>
                  <td>#${idx + 1}</td>
                  <td><strong>${esc(act)}</strong></td>
                  <td>
                    <input type="text" class="np-contr-input" data-act="${esc(act)}"
                      placeholder="Ej: Contratista A, Contratista B"
                      value="${esc((d.asignacionesGeneral[act] || []).join(', '))}">
                  </td>
                  <td>
                    <button class="btn btn-sm" data-action="np-move-act" data-idx="${idx}" data-dir="-1" ${idx === 0 ? 'disabled' : ''}>↑</button>
                    <button class="btn btn-sm" data-action="np-move-act" data-idx="${idx}" data-dir="1" ${idx === d.actividades.length - 1 ? 'disabled' : ''}>↓</button>
                    <button class="btn btn-sm" data-action="np-del-act" data-idx="${idx}" title="Quitar">×</button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>

        <div style="display:flex;justify-content:flex-end">
          <button class="btn btn-primary" data-action="submit-create-project">Guardar y Crear Proyecto</button>
        </div>
      </div>
    `;
  }

  function renderConfigAgregarTorre() {
    const st = Store.state;
    const proy = Store.getProyecto(st.selectedProyectoId);
    if (!proy) return '';

    const torresActuales = Store.getTorres(proy.id);
    const d = ui.addTowerDraft;
    if (!d.nombre) {
      d.nombre = 'Torre ' + (torresActuales.length + 1);
    }
    const piso1Candidates = buildPiso1AptosList(d.aptosPorPiso, d.inicioConsecutivo);
    const prev = calcularPreviewTorre(d);

    return `
      <div class="card">
        <h3 class="card-title" style="margin-bottom:10px">Agregar Nueva Torre a Proyecto Existente</h3>

        <div class="form-grid">
          <div class="field-group">
            <label>Proyecto</label>
            <select id="at-proyecto">
              ${st.proyectos.map(p => `<option value="${esc(p.id)}" ${p.id === proy.id ? 'selected' : ''}>${esc(p.nombre)}</option>`).join('')}
            </select>
          </div>
          <div class="field-group">
            <label>Nombre de la Nueva Torre *</label>
            <input type="text" id="at-nombre" placeholder="Ej: Torre 2" value="${esc(d.nombre)}">
          </div>
        </div>

        <p style="font-size:12px;color:var(--muted);margin-top:0">
          Torres actuales en <b>${esc(proy.nombre)}</b>: ${torresActuales.length ? esc(torresActuales.join(', ')) : 'Ninguna'}.
        </p>

        <div class="form-grid">
          <div class="field-group">
            <label>Piso inicial</label>
            <input type="number" min="1" max="99" id="at-piso-ini" value="${d.pisoInicial}">
          </div>
          <div class="field-group">
            <label>Piso final (Cantidad de pisos)</label>
            <input type="number" min="1" max="99" id="at-pisos" value="${d.cantidadPisos}">
          </div>
          <div class="field-group">
            <label>Apartamentos por piso</label>
            <input type="number" min="1" max="99" id="at-aptos-piso" value="${d.aptosPorPiso}">
          </div>
          <div class="field-group">
            <label>Inicia consecutivo en</label>
            <input type="number" min="1" max="99" id="at-consec-ini" value="${d.inicioConsecutivo}">
          </div>
        </div>

        ${Number(d.pisoInicial) === 1 ? `
          <div class="field-group" style="margin-bottom:10px">
            <label>Primer Piso de esta Torre</label>
            <select id="at-modo-piso1">
              <option value="todos" ${d.modoPiso1 === 'todos' ? 'selected' : ''}>Incluir todos los apartamentos del piso 1</option>
              <option value="excluir_todo" ${d.modoPiso1 === 'excluir_todo' ? 'selected' : ''}>Descartar todo el primer piso</option>
              <option value="seleccionar" ${d.modoPiso1 === 'seleccionar' ? 'selected' : ''}>Seleccionar qué apartamentos del piso 1 sí son vivienda</option>
            </select>
          </div>
          ${d.modoPiso1 === 'seleccionar' ? `
            <div style="background:#f8fafc;padding:10px;border-radius:8px;border:1px solid var(--border);margin-bottom:10px">
              <div style="display:flex;flex-wrap:wrap;gap:10px">
                ${piso1Candidates.map(ap => `
                  <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;background:#fff;padding:4px 10px;border-radius:6px;border:1px solid var(--border)">
                    <input type="checkbox" class="at-piso1-check" value="${esc(ap)}" ${d.aptosPiso1Activos.includes(ap) ? 'checked' : ''}>
                    Apto ${esc(ap)}
                  </label>
                `).join('')}
              </div>
            </div>
          ` : ''}
        ` : ''}

        <div style="background:var(--primary-soft);padding:9px 12px;border-radius:8px;font-size:12.5px;margin-bottom:14px">
          Se agregarán <b>${prev.totalActivos} apartamentos activos</b> en <b>${prev.pisosIncluidos} pisos</b> para <b>${esc(d.nombre)}</b>.
        </div>

        <div style="display:flex;justify-content:flex-end">
          <button class="btn btn-primary" data-action="submit-add-tower">Agregar Torre</button>
        </div>
      </div>
    `;
  }

  function renderConfigAsignaciones() {
    const st = Store.state;
    const proy = Store.getProyecto(st.selectedProyectoId);
    if (!proy) return '';
    const torres = Store.getTorres(proy.id);
    if (ui.asigScope !== 'General' && !torres.includes(ui.asigScope)) {
      ui.asigScope = 'General';
    }
    const scopeMap = (proy.asignaciones && proy.asignaciones[ui.asigScope]) || {};

    return `
      <div class="card">
        <h3 class="card-title" style="margin-bottom:10px">Actividades y Contratistas del Proyecto</h3>
        <div class="form-grid">
          <div class="field-group">
            <label>Proyecto</label>
            <select id="asig-proyecto">
              ${st.proyectos.map(p => `<option value="${esc(p.id)}" ${p.id === proy.id ? 'selected' : ''}>${esc(p.nombre)}</option>`).join('')}
            </select>
          </div>
          <div class="field-group">
            <label>Nivel de asignación de contratistas</label>
            <select id="asig-scope">
              <option value="General" ${ui.asigScope === 'General' ? 'selected' : ''}>General para todo el proyecto</option>
              ${torres.map(t => `<option value="${esc(t)}" ${ui.asigScope === t ? 'selected' : ''}>Específico para ${esc(t)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div style="display:flex;gap:8px;margin-bottom:10px">
          <input type="text" id="edit-nueva-act" placeholder="Agregar nueva actividad al proyecto...">
          <button class="btn" data-action="proj-add-act">+ Agregar actividad</button>
        </div>

        <div class="table-scroll" style="margin-bottom:14px">
          <table class="data-table">
            <thead>
              <tr>
                <th>Actividad</th>
                <th>Contratista(s) en ${esc(ui.asigScope)} (separar con coma si son varios)</th>
              </tr>
            </thead>
            <tbody>
              ${(proy.actividades || []).map(act => {
                const arr = Array.isArray(scopeMap[act]) ? scopeMap[act] : (scopeMap[act] ? [scopeMap[act]] : []);
                return `
                  <tr>
                    <td><strong>${esc(act)}</strong></td>
                    <td>
                      <input type="text" class="edit-asig-input" data-act="${esc(act)}"
                        placeholder="Ej: Contratista 1, Contratista 2"
                        value="${esc(arr.join(', '))}">
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>

        <div style="display:flex;justify-content:flex-end">
          <button class="btn btn-primary" data-action="save-proj-asignaciones">Guardar Contratistas</button>
        </div>
      </div>
    `;
  }

  function renderConfigUnidades() {
    const st = Store.state;
    const proy = Store.getProyecto(st.selectedProyectoId);
    if (!proy) return '';
    const torres = Store.getTorres(proy.id);
    const torreSel = st.selectedTorre || torres[0] || '';
    const todasUnidadesTorre = Store.getAptos(proy.id, torreSel, '', false);
    const pisosTodos = Store.getPisos(proy.id, torreSel, false);

    return `
      <div class="card">
        <h3 class="card-title" style="margin-bottom:8px">Activar o Descartar Apartamentos</h3>
        <p style="margin:0 0 12px;font-size:12.5px;color:var(--muted)">
          Los apartamentos desmarcados quedan descartados de los recorridos y cálculos de avance (ej. locales, portería o unidades no residenciales).
        </p>

        <div class="form-grid">
          <div class="field-group">
            <label>Proyecto</label>
            <select id="uni-proyecto">
              ${st.proyectos.map(p => `<option value="${esc(p.id)}" ${p.id === proy.id ? 'selected' : ''}>${esc(p.nombre)}</option>`).join('')}
            </select>
          </div>
          <div class="field-group">
            <label>Torre</label>
            <select id="uni-torre">
              ${torres.map(t => `<option value="${esc(t)}" ${t === torreSel ? 'selected' : ''}>${esc(t)}</option>`).join('')}
            </select>
          </div>
        </div>

        ${pisosTodos.map(piso => {
          const aptosDeP = todasUnidadesTorre.filter(u => u.piso === piso);
          return `
            <div style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px;background:#fff">
              <div style="font-weight:700;font-size:12.5px;margin-bottom:6px">Piso ${esc(piso)}</div>
              <div style="display:flex;flex-wrap:wrap;gap:10px">
                ${aptosDeP.map(u => `
                  <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;padding:4px 9px;border-radius:6px;border:1px solid var(--border);background:${u.activo ? 'var(--ok-bg)' : '#f1f5f9'}">
                    <input type="checkbox" class="unit-toggle-check" data-id="${esc(u.id)}" ${u.activo ? 'checked' : ''}>
                    Apto ${esc(u.apto)}
                  </label>
                `).join('')}
              </div>
            </div>
          `;
        }).join('')}

        <div style="display:flex;justify-content:flex-end;margin-top:12px">
          <button class="btn btn-primary" data-action="save-units-toggle">Guardar Estado de Apartamentos</button>
        </div>
      </div>
    `;
  }

  function renderConfigSeguridad() {
    const apiUrl = Api.getApiUrl();
    return `
      <div class="card">
        <h3 class="card-title" style="margin-bottom:10px">Cambiar Contraseña Única de Edición</h3>
        <div class="form-grid">
          <div class="field-group">
            <label>Contraseña actual</label>
            <input type="password" id="pwd-current" placeholder="Contraseña actual">
          </div>
          <div class="field-group">
            <label>Nueva contraseña</label>
            <input type="password" id="pwd-new" placeholder="Mínimo 4 caracteres">
          </div>
        </div>
        <button class="btn btn-primary" data-action="submit-change-pwd">Actualizar Contraseña</button>
      </div>

      <div class="card">
        <h3 class="card-title" style="margin-bottom:6px">Conexión con Google Sheets (Apps Script)</h3>
        <p style="font-size:12.5px;color:var(--muted);margin-top:0">
          Para producción en GitHub Pages para todos los usuarios, pega la URL <code>https://script.google.com/macros/s/.../exec</code> en el archivo <code>js/config.js</code> (propiedad <code>API_URL</code>). También puedes probarla pegándola aquí abajo:
        </p>
        <div class="field-group" style="margin-bottom:10px">
          <label>URL de Web App de Google Apps Script</label>
          <input type="text" id="cfg-api-url" placeholder="https://script.google.com/macros/s/.../exec" value="${esc(apiUrl)}">
        </div>
        <button class="btn" data-action="save-custom-url">Guardar URL en este navegador</button>
      </div>
    `;
  }

  /* ==========================================================================
   * MODALES (Login, Conexión, Historial de Actividad, Pendiente en Lote)
   * ========================================================================== */
  function closeModal() {
    document.getElementById('modal-root').innerHTML = '';
  }

  function openLoginModal() {
    const stored = Api.getStoredAuth();
    const localHint = Api.isLocalMode()
      ? `<p style="font-size:12px;color:var(--primary);margin:0 0 10px">Modo prueba local activo · Contraseña inicial: <b>admin123</b></p>`
      : '';
    document.getElementById('modal-root').innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal-card" style="max-width:400px">
          <h3 style="margin-top:0;color:var(--primary-dark)">Habilitar Modo Edición</h3>
          <p style="font-size:12.5px;color:var(--muted)">Ingresa la contraseña única para calificar actividades o configurar proyectos.</p>
          ${localHint}
          <form id="login-form">
            <div class="field-group" style="margin-bottom:10px">
              <label>Tu nombre / Inspector (para el historial)</label>
              <input type="text" id="login-inspector" required placeholder="Ej: Ing. Juan Téllez" value="${esc(stored.inspector || '')}">
            </div>
            <div class="field-group" style="margin-bottom:14px">
              <label>Contraseña de edición</label>
              <input type="password" id="login-pwd" required placeholder="Contraseña">
            </div>
            <div id="login-err" style="color:var(--venc-text);font-size:12.5px;margin-bottom:10px"></div>
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button type="button" class="btn" data-action="close-modal">Cancelar</button>
              <button type="submit" class="btn btn-primary" id="login-submit-btn">Desbloquear</button>
            </div>
          </form>
        </div>
      </div>
    `;
    setTimeout(() => {
      const inp = document.getElementById('login-inspector');
      const pwd = document.getElementById('login-pwd');
      if (inp && !inp.value) inp.focus();
      else if (pwd) pwd.focus();
    }, 50);
  }

  function openConnModal() {
    const url = Api.getApiUrl();
    const fromConfigFile = Boolean((window.APP_CONFIG && window.APP_CONFIG.API_URL || '').trim());
    document.getElementById('modal-root').innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal-card">
          <h3 style="margin-top:0;color:var(--primary-dark)">Conexión con Google Sheets</h3>
          <p style="font-size:13px;color:var(--muted)">
            ${url
              ? 'Conectado a Google Apps Script.'
              : 'Actualmente estás en <b>Modo Prueba Local</b> (los datos se guardan en este navegador para que pruebes toda la lógica de inmediato).'}
          </p>
          ${fromConfigFile ? `
            <p style="font-size:12.5px;background:var(--ok-bg);color:var(--ok-text);padding:8px 10px;border-radius:6px">
              La URL está fijada en <code>js/config.js</code> para todos los visitantes de GitHub Pages.
            </p>
          ` : `
            <div class="field-group" style="margin-bottom:12px">
              <label>URL de implementación de Apps Script (/exec)</label>
              <input type="text" id="modal-api-url" placeholder="https://script.google.com/macros/s/.../exec" value="${esc(url)}">
            </div>
          `}
          <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px">
            ${Api.isLocalMode() ? `<button type="button" class="btn" data-action="seed-demo-project">Cargar Proyecto de Ejemplo</button>` : '<span></span>'}
            <div style="display:flex;gap:8px">
              <button type="button" class="btn" data-action="close-modal">Cerrar</button>
              ${!fromConfigFile ? `<button type="button" class="btn btn-primary" data-action="save-modal-url">Guardar y Conectar</button>` : ''}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function openHistoryModal(aptoId, actividad) {
    const st = Store.state;
    const aptoObj = st.unidades.find(u => u.id === aptoId);
    if (!aptoObj) return;
    const { porClave } = Store.buildProjectIndex(aptoObj.proyectoId);
    const regs = porClave[aptoId + '|' + actividad] || [];
    const hist = Store.analizarHistorialClave(regs);

    document.getElementById('modal-root').innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal-card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
            <h3 style="margin:0;color:var(--primary-dark)">Historial · Apto ${esc(aptoObj.apto)} · ${esc(actividad)}</h3>
            <button class="btn btn-sm" data-action="close-modal">Cerrar</button>
          </div>
          ${!hist ? `<div class="empty-state">Sin registros previos.</div>` : `
            <div style="display:flex;flex-direction:column;gap:8px">
              ${hist.registros.slice().reverse().map((r, idx) => {
                const vigente = idx === 0;
                const k = (vigente && Store.isVencido(r)) ? 'Vencido' : (r.estado === 'N/A' ? 'NA' : r.estado);
                return `
                  <div style="border:1px solid var(--border);border-radius:8px;padding:10px;background:${vigente ? '#f8fbff' : '#fff'}">
                    <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px">
                      <div>
                        <span class="st-pill ${k}">${esc(k === 'NA' ? 'N/A' : k)}</span>
                        ${vigente ? `<strong style="font-size:11.5px;color:var(--primary);margin-left:6px">Registro vigente</strong>` : ''}
                        ${r.notaCiclo ? `<span style="font-size:11.5px;color:var(--ok-text);margin-left:6px">· ${esc(r.notaCiclo)}</span>` : ''}
                      </div>
                      <span style="font-size:12px;color:var(--muted)">${esc(formatDisplayDate(r.fechaHora, true))}</span>
                    </div>
                    <div style="font-size:12px;color:var(--muted);margin-top:5px">
                      Inspector: <b>${esc(r.inspector || '—')}</b>
                      ${r.contratista ? ` · Contratista: <b>${esc(r.contratista)}</b>` : ''}
                      ${r.fechaCompromiso ? ` · Compromiso: <b>${esc(formatDisplayDate(r.fechaCompromiso))}</b>` : ''}
                    </div>
                    ${r.comentario ? `<div style="margin-top:6px;font-size:13px">${esc(r.comentario).replace(/\n/g, '<br>')}</div>` : ''}
                    ${renderPhotoThumbs(r.fotos, false)}
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>
      </div>
    `;
  }

  function openBatchPendienteModal() {
    const acts = [...ui.selectedActs];
    if (!acts.length) return;
    document.getElementById('modal-root').innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal-card" style="max-width:460px">
          <h3 style="margin-top:0;color:var(--primary-dark)">Marcar ${acts.length} actividades como Pendiente</h3>
          <p style="font-size:12px;color:var(--muted)">Actividades: <b>${esc(acts.join(', '))}</b></p>
          <div class="field-group" style="margin-bottom:10px">
            <label>Fecha de compromiso</label>
            <input type="date" id="batch-compromiso" value="${defaultCommitmentDate(7)}">
          </div>
          <div class="field-group" style="margin-bottom:12px">
            <label>Comentario general</label>
            <textarea id="batch-comentario" rows="3" placeholder="Detalle del pendiente para estas actividades..."></textarea>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button class="btn" data-action="close-modal">Cancelar</button>
            <button class="btn btn-primary" data-action="confirm-batch-pendiente">Guardar Pendientes</button>
          </div>
        </div>
      </div>
    `;
  }

  /* ==========================================================================
   * ACCIONES Y MANEJADORES DE EVENTOS
   * ========================================================================== */
  function resolveDefaultContractorFor(proy, torre, act, vig) {
    const chosen = ui.contractorChoiceByAct[torre + '|' + act];
    if (chosen) return chosen;
    if (vig && vig.contratista) return vig.contratista;
    const list = Store.getContratistasActividad(proy, torre, act);
    return list[0] || '';
  }

  function openActivityDrawer(act, targetState) {
    const st = Store.state;
    const proy = Store.getProyecto(st.selectedProyectoId);
    const aptoObj = st.unidades.find(u => u.id === st.selectedAptoId);
    if (!proy || !aptoObj) return;

    const { vigentes } = Store.buildProjectIndex(proy.id);
    const vig = vigentes[aptoObj.id + '|' + act] || null;
    const asignados = Store.getContratistasActividad(proy, aptoObj.torre, act);
    const defContr = resolveDefaultContractorFor(proy, aptoObj.torre, act, vig);

    let selContr = '';
    let customContr = '';
    if (asignados.length > 0) {
      if (defContr && asignados.includes(defContr)) {
        selContr = defContr;
      } else if (defContr) {
        selContr = '__OTRO__';
        customContr = defContr;
      } else {
        selContr = asignados[0];
      }
    } else {
      customContr = defContr;
    }

    ui.openDrawerAct = act;
    ui.drawerTargetState = targetState || 'Pendiente';
    ui.drawerDraft = {
      comentario: (vig && vig.estado === 'Pendiente' && targetState === 'Pendiente') ? (vig.comentario || '') : '',
      contratista: selContr,
      contratistaCustom: customContr,
      fechaCompromiso: (vig && vig.fechaCompromiso) || defaultCommitmentDate(7),
      fotos: [],
      uploadingPhoto: false
    };
    renderMain();
  }

  function syncNewProjDraftFromInputs() {
    const d = ui.newProj;
    const nom = document.getElementById('np-nombre');
    if (nom) d.nombre = nom.value;
    const numT = document.getElementById('np-num-torres');
    if (numT) d.cantidadTorresIniciales = Math.max(1, Math.min(20, Number(numT.value) || 1));
    const modoT = document.getElementById('np-modo-torres');
    if (modoT) d.modoTorres = modoT.value;
    const tNom = document.getElementById('np-torre-nombre');
    if (tNom) d.torreNombre = tNom.value;
    const pIni = document.getElementById('np-piso-ini');
    if (pIni) d.pisoInicial = Math.max(1, Number(pIni.value) || 1);
    const pisos = document.getElementById('np-pisos');
    if (pisos) d.cantidadPisos = Math.max(d.pisoInicial, Number(pisos.value) || 1);
    const xPiso = document.getElementById('np-aptos-piso');
    if (xPiso) d.aptosPorPiso = Math.max(1, Number(xPiso.value) || 1);
    const cIni = document.getElementById('np-consec-ini');
    if (cIni) d.inicioConsecutivo = Math.max(1, Number(cIni.value) || 1);

    // Sincronizar bloques individuales de torres cuando aplica
    document.querySelectorAll('.npt-nombre').forEach(inp => {
      const idx = Number(inp.dataset.idx);
      if (d.torresIndividuales[idx]) d.torresIndividuales[idx].nombre = inp.value;
    });
    document.querySelectorAll('.npt-piso-ini').forEach(inp => {
      const idx = Number(inp.dataset.idx);
      if (d.torresIndividuales[idx]) d.torresIndividuales[idx].pisoInicial = Math.max(1, Number(inp.value) || 1);
    });
    document.querySelectorAll('.npt-pisos').forEach(inp => {
      const idx = Number(inp.dataset.idx);
      if (d.torresIndividuales[idx]) {
        const ini = d.torresIndividuales[idx].pisoInicial || 1;
        d.torresIndividuales[idx].cantidadPisos = Math.max(ini, Number(inp.value) || 1);
      }
    });
    document.querySelectorAll('.npt-aptos-piso').forEach(inp => {
      const idx = Number(inp.dataset.idx);
      if (d.torresIndividuales[idx]) d.torresIndividuales[idx].aptosPorPiso = Math.max(1, Number(inp.value) || 1);
    });
    document.querySelectorAll('.npt-consec-ini').forEach(inp => {
      const idx = Number(inp.dataset.idx);
      if (d.torresIndividuales[idx]) d.torresIndividuales[idx].inicioConsecutivo = Math.max(1, Number(inp.value) || 1);
    });

    document.querySelectorAll('.np-contr-input').forEach(inp => {
      const act = inp.dataset.act;
      d.asignacionesGeneral[act] = inp.value
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
    });
  }

  function syncAddTowerDraftFromInputs() {
    const d = ui.addTowerDraft;
    const nom = document.getElementById('at-nombre');
    if (nom) d.nombre = nom.value;
    const pIni = document.getElementById('at-piso-ini');
    if (pIni) d.pisoInicial = Math.max(1, Number(pIni.value) || 1);
    const pisos = document.getElementById('at-pisos');
    if (pisos) d.cantidadPisos = Math.max(d.pisoInicial, Number(pisos.value) || 1);
    const xPiso = document.getElementById('at-aptos-piso');
    if (xPiso) d.aptosPorPiso = Math.max(1, Number(xPiso.value) || 1);
    const cIni = document.getElementById('at-consec-ini');
    if (cIni) d.inicioConsecutivo = Math.max(1, Number(cIni.value) || 1);
  }

  async function seedSampleProject() {
    if (!Store.state.editMode) {
      await Store.loginEditMode('admin123', 'Ing. Demo');
    }
    const payload = {
      nombre: 'Conjunto Mirador del Valle',
      actividades: window.APP_CONFIG.DEFAULT_ACTIVIDADES.slice(),
      asignaciones: {
        General: {
          'Remates': ['Acabados del Norte'],
          'Mampostería interna': ['Construmuros SAS', 'Cuadrilla Vargas'],
          'Mampostería externa': ['Construmuros SAS'],
          'Pañete': ['Pañetes y Estucos J&M'],
          'Cargue de piso': ['Pisos Nivelados SAS'],
          'Enchape': ['Enchapes Premium', 'Cerámicas Ruiz']
        }
      },
      torres: [
        {
          nombre: 'Torre 1',
          pisoInicial: 1,
          cantidadPisos: 5,
          aptosPorPiso: 4,
          inicioConsecutivo: 1,
          modoPiso1: 'seleccionar',
          aptosPiso1Activos: ['103', '104']
        }
      ]
    };
    const res = await Api.createProject(payload);
    Store.applyBootstrapData(res.data);
    closeModal();
    Store.setSelection({ activeTab: 'recorrido' });
    showToast('Proyecto de ejemplo creado. Prueba calificar con 1 clic.');
  }

  // Delegación global de clics
  document.addEventListener('click', async e => {
    if (e.target && e.target.id === 'modal-bg') {
      closeModal();
      return;
    }

    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    try {
      switch (action) {
        case 'switch-tab':
          ui.openDrawerAct = '';
          Store.setSelection({ activeTab: btn.dataset.tab });
          break;

        case 'open-login-modal':
          openLoginModal();
          break;

        case 'logout-edit':
          Store.logoutEditMode();
          ui.multiSelectMode = false;
          ui.openDrawerAct = '';
          showToast('Modo edición bloqueado.');
          break;

        case 'open-conn-modal':
          openConnModal();
          break;

        case 'close-modal':
          closeModal();
          break;

        case 'save-modal-url': {
          const inp = document.getElementById('modal-api-url');
          Api.setCustomApiUrl(inp ? inp.value : '');
          Api.clearAuth();
          Store.logoutEditMode();
          closeModal();
          await Store.refreshBootstrap();
          showToast('Configuración de conexión actualizada.');
          break;
        }

        case 'save-custom-url': {
          const inp = document.getElementById('cfg-api-url');
          Api.setCustomApiUrl(inp ? inp.value : '');
          await Store.refreshBootstrap();
          showToast('URL actualizada en este navegador.');
          break;
        }

        case 'refresh-data':
          await Store.flushQueue();
          await Store.refreshBootstrap();
          showToast('Datos actualizados.');
          break;

        case 'retry-sync':
          await Store.flushQueue();
          break;

        case 'seed-demo-project':
          await seedSampleProject();
          break;

        case 'select-piso':
          ui.openDrawerAct = '';
          ui.selectedActs.clear();
          Store.setSelection({ piso: btn.dataset.piso });
          break;

        case 'select-apto':
          ui.openDrawerAct = '';
          ui.selectedActs.clear();
          Store.setSelection({ aptoId: btn.dataset.apto });
          break;

        case 'jump-apto':
          if (!btn.dataset.apto) return;
          ui.openDrawerAct = '';
          ui.selectedActs.clear();
          Store.setSelection({ piso: btn.dataset.piso, aptoId: btn.dataset.apto });
          break;

        case 'quick-rate': {
          const act = btn.dataset.act;
          const nuevoEstado = btn.dataset.estado;
          const st = Store.state;
          const proy = Store.getProyecto(st.selectedProyectoId);
          const { vigentes } = Store.buildProjectIndex(proy.id);
          const vig = vigentes[st.selectedAptoId + '|' + act];
          const contr = resolveDefaultContractorFor(proy, st.selectedTorre, act, vig);

          ui.openDrawerAct = '';
          Store.enqueueReviews([{
            aptoId: st.selectedAptoId,
            actividad: act,
            estado: nuevoEstado,
            contratista: contr,
            comentario: '',
            fechaCompromiso: '',
            fotos: []
          }]);
          showToast(`${act}: ${nuevoEstado}`);
          break;
        }

        case 'open-drawer':
          openActivityDrawer(btn.dataset.act, btn.dataset.estado);
          break;

        case 'close-drawer':
          ui.openDrawerAct = '';
          renderMain();
          break;

        case 'remove-drawer-photo': {
          const idx = Number(btn.dataset.idx);
          ui.drawerDraft.fotos.splice(idx, 1);
          renderMain();
          break;
        }

        case 'save-drawer': {
          const act = btn.dataset.act;
          const st = Store.state;
          const comEl = document.getElementById('drawer-comentario');
          const fcEl = document.getElementById('drawer-compromiso');
          const selC = document.getElementById('drawer-contratista');
          const custC = document.getElementById('drawer-contratista-custom');

          let contratistaFinal = '';
          if (selC) {
            contratistaFinal = selC.value === '__OTRO__'
              ? (custC ? custC.value.trim() : '')
              : selC.value;
          } else if (custC) {
            contratistaFinal = custC.value.trim();
          }

          if (contratistaFinal) {
            ui.contractorChoiceByAct[st.selectedTorre + '|' + act] = contratistaFinal;
          }

          Store.enqueueReviews([{
            aptoId: st.selectedAptoId,
            actividad: act,
            estado: ui.drawerTargetState,
            contratista: contratistaFinal,
            fechaCompromiso: ui.drawerTargetState === 'Pendiente' && fcEl ? fcEl.value : '',
            comentario: comEl ? comEl.value.trim() : '',
            fotos: ui.drawerDraft.fotos.slice()
          }]);

          ui.openDrawerAct = '';
          showToast(`${act} guardado como ${ui.drawerTargetState}.`);
          break;
        }

        case 'toggle-multiselect':
          ui.multiSelectMode = !ui.multiSelectMode;
          ui.selectedActs.clear();
          renderMain();
          break;

        case 'check-act': {
          const act = btn.dataset.act;
          if (btn.checked) ui.selectedActs.add(act);
          else ui.selectedActs.delete(act);
          renderMain();
          break;
        }

        case 'select-unreviewed-acts': {
          const st = Store.state;
          const proy = Store.getProyecto(st.selectedProyectoId);
          const { vigentes } = Store.buildProjectIndex(proy.id);
          ui.selectedActs.clear();
          (proy.actividades || []).forEach(a => {
            if (!vigentes[st.selectedAptoId + '|' + a]) ui.selectedActs.add(a);
          });
          renderMain();
          break;
        }

        case 'select-all-acts': {
          const proy = Store.getProyecto(Store.state.selectedProyectoId);
          (proy.actividades || []).forEach(a => ui.selectedActs.add(a));
          renderMain();
          break;
        }

        case 'clear-selected-acts':
          ui.selectedActs.clear();
          renderMain();
          break;

        case 'batch-apply': {
          const estado = btn.dataset.estado;
          const st = Store.state;
          const proy = Store.getProyecto(st.selectedProyectoId);
          const { vigentes } = Store.buildProjectIndex(proy.id);
          const items = [...ui.selectedActs].map(act => ({
            aptoId: st.selectedAptoId,
            actividad: act,
            estado,
            contratista: resolveDefaultContractorFor(proy, st.selectedTorre, act, vigentes[st.selectedAptoId + '|' + act]),
            comentario: '',
            fechaCompromiso: '',
            fotos: []
          }));
          Store.enqueueReviews(items);
          ui.selectedActs.clear();
          showToast(`${items.length} actividades marcadas como ${estado}.`);
          break;
        }

        case 'open-batch-pendiente':
          openBatchPendienteModal();
          break;

        case 'confirm-batch-pendiente': {
          const st = Store.state;
          const proy = Store.getProyecto(st.selectedProyectoId);
          const { vigentes } = Store.buildProjectIndex(proy.id);
          const fc = (document.getElementById('batch-compromiso') || {}).value || '';
          const com = ((document.getElementById('batch-comentario') || {}).value || '').trim();
          const items = [...ui.selectedActs].map(act => ({
            aptoId: st.selectedAptoId,
            actividad: act,
            estado: 'Pendiente',
            contratista: resolveDefaultContractorFor(proy, st.selectedTorre, act, vigentes[st.selectedAptoId + '|' + act]),
            comentario: com,
            fechaCompromiso: fc,
            fotos: []
          }));
          Store.enqueueReviews(items);
          ui.selectedActs.clear();
          closeModal();
          showToast(`${items.length} actividades marcadas como Pendiente.`);
          break;
        }

        case 'open-history':
          openHistoryModal(btn.dataset.apto, btn.dataset.act);
          break;

        case 'close-pending-now': {
          Store.enqueueReviews([{
            aptoId: btn.dataset.apto,
            actividad: btn.dataset.act,
            estado: 'Realizado',
            contratista: btn.dataset.contr === 'Sin asignar' ? '' : btn.dataset.contr,
            comentario: 'Pendiente subsanado',
            fechaCompromiso: '',
            fotos: []
          }]);
          showToast(`Pendiente cerrado (${btn.dataset.act}).`);
          break;
        }

        case 'go-to-apto-from-list':
          Store.setSelection({
            activeTab: 'recorrido',
            torre: btn.dataset.torre,
            piso: btn.dataset.piso,
            aptoId: btn.dataset.apto
          });
          window.scrollTo({ top: 0, behavior: 'smooth' });
          break;

        case 'go-add-tower':
          ui.configSubTab = 'torres';
          Store.setSelection({ activeTab: 'config' });
          break;

        case 'switch-config-sub':
          ui.configSubTab = btn.dataset.sub;
          renderMain();
          break;

        case 'np-add-act': {
          syncNewProjDraftFromInputs();
          const inp = document.getElementById('np-nueva-act');
          const val = (inp ? inp.value : '').trim();
          if (val && !ui.newProj.actividades.some(a => a.toLowerCase() === val.toLowerCase())) {
            ui.newProj.actividades.push(val);
            ui.newProj.asignacionesGeneral[val] = [];
            renderMain();
          }
          break;
        }

        case 'np-move-act': {
          syncNewProjDraftFromInputs();
          const idx = Number(btn.dataset.idx);
          const dir = Number(btn.dataset.dir);
          const arr = ui.newProj.actividades;
          const target = idx + dir;
          if (target >= 0 && target < arr.length) {
            const tmp = arr[idx];
            arr[idx] = arr[target];
            arr[target] = tmp;
            renderMain();
          }
          break;
        }

        case 'np-del-act': {
          syncNewProjDraftFromInputs();
          const idx = Number(btn.dataset.idx);
          if (ui.newProj.actividades.length <= 1) {
            alert('El proyecto debe tener al menos 1 actividad.');
            return;
          }
          ui.newProj.actividades.splice(idx, 1);
          renderMain();
          break;
        }

        case 'np-copy-prev-tower': {
          syncNewProjDraftFromInputs();
          const idx = Number(btn.dataset.idx);
          const prevT = ui.newProj.torresIndividuales[idx - 1];
          const curT = ui.newProj.torresIndividuales[idx];
          if (prevT && curT) {
            curT.pisoInicial = prevT.pisoInicial;
            curT.cantidadPisos = prevT.cantidadPisos;
            curT.aptosPorPiso = prevT.aptosPorPiso;
            curT.inicioConsecutivo = prevT.inicioConsecutivo;
            curT.modoPiso1 = prevT.modoPiso1;
            curT.aptosPiso1Activos = (prevT.aptosPiso1Activos || []).slice();
            renderMain();
            showToast('Configuración copiada de ' + (prevT.nombre || 'la torre anterior'));
          }
          break;
        }

        case 'submit-create-project': {
          syncNewProjDraftFromInputs();
          const d = ui.newProj;
          if (!d.nombre.trim()) {
            alert('Ingresa el nombre del proyecto.');
            return;
          }

          const nTorres = Math.max(1, Math.min(20, Number(d.cantidadTorresIniciales) || 1));
          const torresPayload = [];

          if (nTorres > 1 && d.modoTorres === 'diferentes') {
            ensureIndividualTowersCount(d);
            const seenNames = new Set();
            for (let i = 0; i < nTorres; i++) {
              const tItem = d.torresIndividuales[i];
              const cleanName = (tItem.nombre || '').trim() || ('Torre ' + (i + 1));
              const key = cleanName.toLowerCase();
              if (seenNames.has(key)) {
                alert('Cada torre debe tener un nombre distinto. Nombre repetido: ' + cleanName);
                return;
              }
              seenNames.add(key);
              torresPayload.push({
                nombre: cleanName,
                pisoInicial: tItem.pisoInicial,
                cantidadPisos: tItem.cantidadPisos,
                aptosPorPiso: tItem.aptosPorPiso,
                inicioConsecutivo: tItem.inicioConsecutivo,
                modoPiso1: tItem.modoPiso1,
                aptosPiso1Activos: tItem.aptosPiso1Activos
              });
            }
          } else {
            for (let i = 1; i <= nTorres; i++) {
              torresPayload.push({
                nombre: nTorres === 1 ? (d.torreNombre.trim() || 'Torre 1') : ('Torre ' + i),
                pisoInicial: d.pisoInicial,
                cantidadPisos: d.cantidadPisos,
                aptosPorPiso: d.aptosPorPiso,
                inicioConsecutivo: d.inicioConsecutivo,
                modoPiso1: d.modoPiso1,
                aptosPiso1Activos: d.aptosPiso1Activos
              });
            }
          }

          btn.disabled = true;
          btn.textContent = 'Creando proyecto...';

          const res = await Api.createProject({
            nombre: d.nombre.trim(),
            actividades: d.actividades,
            asignaciones: { General: d.asignacionesGeneral },
            torres: torresPayload
          });

          const newName = d.nombre.trim();
          ui.newProj = createDefaultNewProjDraft();
          Store.applyBootstrapData(res.data);
          const created = Store.state.proyectos.find(p => p.nombre === newName);
          Store.setSelection({
            proyectoId: created ? created.id : Store.state.selectedProyectoId,
            activeTab: 'recorrido'
          });
          showToast('Proyecto creado correctamente.');
          break;
        }

        case 'submit-add-tower': {
          syncAddTowerDraftFromInputs();
          const d = ui.addTowerDraft;
          if (!d.nombre.trim()) {
            alert('Ingresa el nombre de la nueva torre.');
            return;
          }
          btn.disabled = true;
          btn.textContent = 'Agregando torre...';
          const res = await Api.addTower({
            proyectoId: Store.state.selectedProyectoId,
            torre: {
              nombre: d.nombre.trim(),
              pisoInicial: d.pisoInicial,
              cantidadPisos: d.cantidadPisos,
              aptosPorPiso: d.aptosPorPiso,
              inicioConsecutivo: d.inicioConsecutivo,
              modoPiso1: d.modoPiso1,
              aptosPiso1Activos: d.aptosPiso1Activos
            }
          });
          const addedName = d.nombre.trim();
          ui.addTowerDraft.nombre = '';
          Store.applyBootstrapData(res.data);
          Store.setSelection({ torre: addedName, activeTab: 'recorrido' });
          showToast(`${addedName} agregada exitosamente.`);
          break;
        }

        case 'proj-add-act': {
          const inp = document.getElementById('edit-nueva-act');
          const nueva = (inp ? inp.value : '').trim();
          if (!nueva) return;
          const proy = Store.getProyecto(Store.state.selectedProyectoId);
          if (proy.actividades.some(a => a.toLowerCase() === nueva.toLowerCase())) {
            alert('Esa actividad ya existe en el proyecto.');
            return;
          }
          const nuevasActs = proy.actividades.concat([nueva]);
          const res = await Api.updateProjectConfig({
            proyectoId: proy.id,
            actividades: nuevasActs
          });
          Store.applyBootstrapData(res.data);
          renderMain();
          showToast('Actividad agregada al proyecto.');
          break;
        }

        case 'save-proj-asignaciones': {
          const proy = Store.getProyecto(Store.state.selectedProyectoId);
          const nextAsig = JSON.parse(JSON.stringify(proy.asignaciones || { General: {} }));
          nextAsig[ui.asigScope] = {};
          document.querySelectorAll('.edit-asig-input').forEach(inp => {
            const act = inp.dataset.act;
            nextAsig[ui.asigScope][act] = inp.value
              .split(',')
              .map(s => s.trim())
              .filter(Boolean);
          });
          btn.disabled = true;
          const res = await Api.updateProjectConfig({
            proyectoId: proy.id,
            asignaciones: nextAsig
          });
          Store.applyBootstrapData(res.data);
          renderMain();
          showToast('Contratistas guardados.');
          break;
        }

        case 'save-units-toggle': {
          const cambios = [];
          document.querySelectorAll('.unit-toggle-check').forEach(chk => {
            cambios.push({ aptoId: chk.dataset.id, activo: chk.checked });
          });
          btn.disabled = true;
          const res = await Api.toggleUnits({ cambios });
          Store.applyBootstrapData(res.data);
          renderMain();
          showToast('Disponibilidad de apartamentos actualizada.');
          break;
        }

        case 'submit-change-pwd': {
          const cur = (document.getElementById('pwd-current') || {}).value || '';
          const nw = (document.getElementById('pwd-new') || {}).value || '';
          if (!cur || nw.length < 4) {
            alert('Completa la contraseña actual y una nueva de mínimo 4 caracteres.');
            return;
          }
          const res = await Api.changePassword(cur, nw, Store.state.inspector);
          if (res.token) Api.saveAuth(res.token, Store.state.inspector);
          document.getElementById('pwd-current').value = '';
          document.getElementById('pwd-new').value = '';
          showToast('Contraseña actualizada con éxito.');
          break;
        }
      }
    } catch (err) {
      alert(err.message || 'Ocurrió un error al procesar la acción.');
      render();
    }
  });

  // Delegación global de cambios en inputs y selects
  document.addEventListener('change', async e => {
    const t = e.target;
    if (!t) return;

    if (t.id === 'sel-proyecto' || t.id === 'pend-proyecto' || t.id === 'stats-proyecto' ||
        t.id === 'at-proyecto' || t.id === 'asig-proyecto' || t.id === 'uni-proyecto') {
      ui.openDrawerAct = '';
      ui.addTowerDraft.nombre = '';
      Store.setSelection({ proyectoId: t.value });
      return;
    }

    if (t.id === 'sel-torre' || t.id === 'uni-torre') {
      ui.openDrawerAct = '';
      Store.setSelection({ torre: t.value });
      return;
    }

    if (t.classList.contains('inline-contr-select')) {
      const act = t.dataset.act;
      ui.contractorChoiceByAct[Store.state.selectedTorre + '|' + act] = t.value;
      return;
    }

    if (t.id === 'drawer-estado') {
      ui.drawerTargetState = t.value;
      ui.drawerDraft.comentario = (document.getElementById('drawer-comentario') || {}).value || '';
      renderMain();
      return;
    }

    if (t.id === 'drawer-contratista') {
      ui.drawerDraft.contratista = t.value;
      ui.drawerDraft.comentario = (document.getElementById('drawer-comentario') || {}).value || '';
      renderMain();
      return;
    }

    if (t.id === 'drawer-photo-input' && t.files && t.files[0]) {
      const file = t.files[0];
      if (ui.drawerDraft.fotos.length >= window.APP_CONFIG.MAX_PHOTOS_PER_REVIEW) {
        alert('Máximo ' + window.APP_CONFIG.MAX_PHOTOS_PER_REVIEW + ' fotos por registro.');
        return;
      }
      // Conservar textos actuales antes de re-renderizar
      ui.drawerDraft.comentario = (document.getElementById('drawer-comentario') || {}).value || '';
      const fcEl = document.getElementById('drawer-compromiso');
      if (fcEl) ui.drawerDraft.fechaCompromiso = fcEl.value;

      ui.drawerDraft.uploadingPhoto = true;
      renderMain();

      try {
        const compressed = await Api.compressImageFile(file);
        const st = Store.state;
        const proy = Store.getProyecto(st.selectedProyectoId);
        const aptoObj = st.unidades.find(u => u.id === st.selectedAptoId);

        const up = await Api.uploadPhoto({
          base64Data: compressed.base64Data,
          mimeType: compressed.mimeType,
          proyecto: proy ? proy.nombre : '',
          torre: st.selectedTorre,
          apto: aptoObj ? aptoObj.apto : '',
          actividad: ui.openDrawerAct
        });
        ui.drawerDraft.fotos.push(up.photo);
      } catch (err) {
        alert('No se pudo subir la foto: ' + (err.message || err));
      } finally {
        ui.drawerDraft.uploadingPhoto = false;
        renderMain();
      }
      return;
    }

    // Filtros en Pendientes
    if (t.id === 'pend-torre') { ui.pendTorre = t.value; ui.pendPiso = '__ALL__'; renderMain(); return; }
    if (t.id === 'pend-piso') { ui.pendPiso = t.value; renderMain(); return; }
    if (t.id === 'pend-actividad') { ui.pendActividad = t.value; renderMain(); return; }
    if (t.id === 'pend-contratista') { ui.pendContratista = t.value; renderMain(); return; }
    if (t.id === 'pend-solo-venc') { ui.pendSoloVencidos = t.checked; renderMain(); return; }

    // Filtros en Estadísticas
    if (t.id === 'stats-torre' || t.id === 'matrix-torre-switch') {
      ui.statsTorre = t.value;
      renderMain();
      return;
    }

    // Controles reactivos en Configuración -> Nuevo Proyecto
    if (['np-num-torres', 'np-modo-torres', 'np-piso-ini', 'np-pisos', 'np-aptos-piso', 'np-consec-ini', 'np-modo-piso1'].includes(t.id)) {
      syncNewProjDraftFromInputs();
      if (t.id === 'np-modo-piso1') ui.newProj.modoPiso1 = t.value;
      if (t.id === 'np-aptos-piso' || t.id === 'np-consec-ini') {
        ui.newProj.aptosPiso1Activos = buildPiso1AptosList(ui.newProj.aptosPorPiso, ui.newProj.inicioConsecutivo);
      }
      ensureIndividualTowersCount(ui.newProj);
      renderMain();
      return;
    }

    if (t.classList.contains('np-piso1-check')) {
      syncNewProjDraftFromInputs();
      ui.newProj.aptosPiso1Activos = [...document.querySelectorAll('.np-piso1-check:checked')].map(c => c.value);
      renderMain();
      return;
    }

    // Controles reactivos por torre individual (cuando modoTorres === 'diferentes')
    if (t.classList.contains('npt-piso-ini') || t.classList.contains('npt-pisos') ||
        t.classList.contains('npt-aptos-piso') || t.classList.contains('npt-consec-ini') ||
        t.classList.contains('npt-modo-piso1') || t.classList.contains('npt-nombre')) {
      syncNewProjDraftFromInputs();
      const idx = Number(t.dataset.idx);
      const tItem = ui.newProj.torresIndividuales[idx];
      if (tItem) {
        if (t.classList.contains('npt-modo-piso1')) tItem.modoPiso1 = t.value;
        if (t.classList.contains('npt-aptos-piso') || t.classList.contains('npt-consec-ini')) {
          tItem.aptosPiso1Activos = buildPiso1AptosList(tItem.aptosPorPiso, tItem.inicioConsecutivo);
        }
      }
      renderMain();
      return;
    }

    if (t.classList.contains('npt-piso1-check')) {
      syncNewProjDraftFromInputs();
      const idx = Number(t.dataset.idx);
      const tItem = ui.newProj.torresIndividuales[idx];
      if (tItem) {
        tItem.aptosPiso1Activos = [...document.querySelectorAll(`.npt-piso1-check[data-idx="${idx}"]:checked`)].map(c => c.value);
      }
      renderMain();
      return;
    }

    // Controles reactivos en Configuración -> Agregar Torre
    if (['at-piso-ini', 'at-pisos', 'at-aptos-piso', 'at-consec-ini', 'at-modo-piso1'].includes(t.id)) {
      syncAddTowerDraftFromInputs();
      if (t.id === 'at-modo-piso1') ui.addTowerDraft.modoPiso1 = t.value;
      if (t.id === 'at-aptos-piso' || t.id === 'at-consec-ini') {
        ui.addTowerDraft.aptosPiso1Activos = buildPiso1AptosList(ui.addTowerDraft.aptosPorPiso, ui.addTowerDraft.inicioConsecutivo);
      }
      renderMain();
      return;
    }

    if (t.classList.contains('at-piso1-check')) {
      syncAddTowerDraftFromInputs();
      ui.addTowerDraft.aptosPiso1Activos = [...document.querySelectorAll('.at-piso1-check:checked')].map(c => c.value);
      renderMain();
      return;
    }

    if (t.id === 'asig-scope') {
      ui.asigScope = t.value;
      renderMain();
    }
  });

  // Buscador en vivo en Pendientes
  document.addEventListener('input', e => {
    if (e.target && e.target.id === 'pend-search') {
      ui.pendSearch = e.target.value;
      const pos = e.target.selectionStart;
      renderMain();
      const again = document.getElementById('pend-search');
      if (again) {
        again.focus();
        again.setSelectionRange(pos, pos);
      }
    }
  });

  // Formulario de Login
  document.addEventListener('submit', async e => {
    if (e.target && e.target.id === 'login-form') {
      e.preventDefault();
      const insp = document.getElementById('login-inspector').value.trim();
      const pwd = document.getElementById('login-pwd').value;
      const errBox = document.getElementById('login-err');
      const btn = document.getElementById('login-submit-btn');
      btn.disabled = true;
      errBox.textContent = '';
      try {
        await Store.loginEditMode(pwd, insp);
        closeModal();
        showToast('Modo edición habilitado.');
      } catch (err) {
        errBox.textContent = err.message || 'Contraseña incorrecta.';
        btn.disabled = false;
      }
    }
  });

  // Suscribir vista al Store e iniciar
  Store.subscribe(render);
  Store.init();

  // Registrar Service Worker para soporte PWA en GitHub Pages
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
