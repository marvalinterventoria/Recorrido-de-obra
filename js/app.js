/**
 * Interfaz funcional completa - Control de Recorridos de Obra
 * Vistas: Recorrido (1 toque + lote), Pendientes, Estadísticas (KPIs + Matriz) y Configuración.
 */
(function () {
  const Store = window.AppStore;
  const Api = window.ApiClient;

  const TAB_ORDER = ['recorrido', 'pendientes', 'estadisticas', 'informe'];
  let photoGroups = {};
  let photoGroupSeq = 0;
  const photoDataCache = {};
  let deferredInstallPrompt = null;

  // Estado efímero de la interfaz (no requiere ir al servidor)
  const ui = {
    prevMainTab: 'recorrido',
    // Recorrido: selectores desplegables de pisos, aptos y filtro de actividades
    floorGridOpen: false,
    aptoGridOpen: localStorage.getItem('ro_apto_grid_open') === '1',
    actFocusOpen: false,
    focusedActivities: [], // [] = Todas las actividades; ['Enchape'] = Solo esa(s)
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
      uploadingPhoto: false,
      uploadProgressText: ''
    },
    // Visor de fotos integrado (Lightbox) y estado de voz / anotador
    lightbox: null, // { list: [], index: 0 }
    voiceRecordingTarget: '', // id del textarea activo en dictado
    annotator: null, // { photoIdx, dataUrl, color, tool, strokes }
    // Recordatorio rápido de contratista elegido por actividad cuando hay múltiples
    contractorChoiceByAct: {},

    // Filtros en pestaña Estadísticas
    statsTorre: '__ALL__',
    statsActividad: '__ALL__',
    statsChartMode: 'ritmo', // 'ritmo' | 'acumulado'
    statsMostrarVacios: false,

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
    asigScope: 'General',

    // Generador de Informe PDF (pestaña 4)
    report: {
      proyectoId: '',
      torresSel: null, // null = selección inicial automática; Array = torres marcadas por el usuario
      pisosSel: [],
      porActividad: false,
      actsSel: [],
      generating: false,
      error: '',
      result: null
    }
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
   * INPUTS DE CÁMARA Y GALERÍA PERSISTENTES (Fuera de #app-main para que ningún
   * redibujado en segundo plano desconecte la foto tomada en la cámara nativa)
   * ========================================================================== */
  function getPersistentPhotoInput(kind) {
    const id = kind === 'camera' ? 'ro-persistent-camera' : 'ro-persistent-gallery';
    let inp = document.getElementById(id);
    if (!inp) {
      inp = document.createElement('input');
      inp.type = 'file';
      inp.id = id;
      inp.accept = 'image/*';
      inp.hidden = true;
      if (kind === 'camera') {
        inp.setAttribute('capture', 'environment');
      } else {
        inp.multiple = true;
      }
      document.body.appendChild(inp);
    }
    return inp;
  }

  /* ==========================================================================
   * RENDER PRINCIPAL REACTIVO
   * ========================================================================== */
  function render(st, meta) {
    const isBackgroundSync = Boolean(meta && meta.syncOnly);
    const activeEl = document.activeElement;
    const isEditingField = Boolean(
      activeEl &&
      activeEl.closest &&
      activeEl.closest('#app-main input, #app-main textarea, #app-main select')
    );

    // Si solo cambió el estado de sincronización en segundo plano y el usuario tiene abierto
    // el cajón de nota/foto o está escribiendo, actualizar solo barra superior sin tocar #app-main
    if (isBackgroundSync && (Boolean(ui.openDrawerAct) || isEditingField)) {
      renderTopbar();
      renderNavTabs();
      return;
    }

    photoGroups = {};
    photoGroupSeq = 0;
    renderTopbar();
    renderNavTabs();
    renderMain();
    renderLightbox();
  }

  function getTheme() {
    return document.documentElement.getAttribute('data-theme') || 'light';
  }

  function toggleTheme() {
    const next = getTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('ro_theme_v1', next); } catch (e) {}
    renderTopbar();
  }

  function switchTabWithAnim(nextTab, direction) {
    if (!nextTab || nextTab === Store.state.activeTab) return;
    if (nextTab !== 'config') {
      ui.prevMainTab = nextTab;
    }
    ui.openDrawerAct = '';
    Store.setSelection({ activeTab: nextTab });
    const main = document.getElementById('app-main');
    if (main && direction) {
      const cls = direction > 0 ? 'anim-next' : 'anim-prev';
      main.classList.remove('anim-next', 'anim-prev');
      void main.offsetWidth;
      main.classList.add(cls);
    }
  }

  function renderTopbar() {
    const st = Store.state;
    const el = document.getElementById('topbar');
    const local = Api.isLocalMode();
    const qLen = st.pendingQueue.length;
    const isDark = getTheme() === 'dark';

    let syncHtml = '';
    if (st.syncStatus === 'syncing') {
      syncHtml = `<span class="badge badge-sync-work">Guardando (${qLen})...</span>`;
    } else if (st.syncStatus === 'error') {
      syncHtml = `<span class="badge badge-sync-err" data-action="retry-sync" title="${esc(st.syncError)}">Error sync (${qLen}) · Reintentar</span>`;
    } else if (qLen > 0) {
      syncHtml = `<span class="badge badge-sync-work" data-action="retry-sync">En cola (${qLen})</span>`;
    } else {
      syncHtml = `<span class="badge badge-sync-ok">Sincronizado</span>`;
    }

    const modeBadge = st.editMode
      ? `<span class="badge badge-edit">Edición · ${esc(st.inspector)}</span>`
      : `<span class="badge badge-read">Lectura</span>`;

    const connBadge = local
      ? `<span class="badge badge-local" title="Ejecutando en almacenamiento local del navegador">Modo Local</span>`
      : '';

    const authBtn = st.editMode
      ? `<button class="btn btn-sm" data-action="logout-edit">Bloquear</button>`
      : `<button class="btn btn-primary btn-sm" data-action="open-login-modal">Editar</button>`;

    const themeIcon = isDark
      ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>'
      : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

    const isStandalone = Boolean(
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true
    );
    const isIos = /iphone|ipad|ipod/i.test(window.navigator.userAgent || '');
    const installBtn = (!isStandalone && (deferredInstallPrompt || isIos))
      ? `<button class="btn btn-sm pwa-install-btn" data-action="install-pwa" title="Instalar app con ícono en tu celular">📲 Instalar</button>`
      : '';

    const gearIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
    const isConfigActive = st.activeTab === 'config';

    el.innerHTML = `
      <div class="brand">
        <span class="brand-title">Recorrido de Obra</span>
        ${modeBadge}
      </div>
      <div class="topbar-actions">
        ${connBadge}
        ${syncHtml}
        ${installBtn}
        <button class="btn btn-sm" data-action="refresh-data" title="Recargar datos">↻</button>
        <button class="theme-btn" data-action="toggle-theme" title="Cambiar tema Claro / Oscuro">${themeIcon}</button>
        <button class="theme-btn ${isConfigActive ? 'is-active' : ''}" data-action="toggle-config-view" title="Configuración de proyectos, torres y contraseñas">${gearIcon}</button>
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
        id: 'informe',
        label: '4. Informe PDF',
        shortLabel: 'Informe',
        icon: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>'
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

  let activeGlassSelect = null;

  function closeGlassDropdown() {
    const portal = document.getElementById('dropdown-portal');
    if (portal) portal.innerHTML = '';
    document.querySelectorAll('.g-select-btn.is-open').forEach(b => b.classList.remove('is-open'));
    activeGlassSelect = null;
  }

  function openGlassDropdown(sel, btn) {
    closeGlassDropdown();
    const portal = document.getElementById('dropdown-portal');
    if (!portal) return;

    activeGlassSelect = sel;
    btn.classList.add('is-open');

    const rect = btn.getBoundingClientRect();
    const menuWidth = Math.min(window.innerWidth - 20, Math.max(rect.width, 190));
    const left = Math.max(10, Math.min(rect.left, window.innerWidth - menuWidth - 10));
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < 220 && rect.top > 230;
    const posStyle = openUp
      ? `left:${left}px;width:${menuWidth}px;bottom:${window.innerHeight - rect.top + 6}px;`
      : `left:${left}px;width:${menuWidth}px;top:${rect.bottom + 6}px;`;

    const options = [...sel.options];
    portal.innerHTML = `
      <div class="g-portal-backdrop" id="g-portal-bg"></div>
      <div class="g-portal-menu" style="${posStyle}">
        ${options.map((opt, i) => `
          <button type="button" class="g-portal-item ${i === sel.selectedIndex ? 'selected' : ''}" data-opt-idx="${i}">
            <span>${esc(opt.textContent)}</span>
            ${i === sel.selectedIndex ? '<span>✓</span>' : ''}
          </button>
        `).join('')}
      </div>
    `;

    portal.querySelector('#g-portal-bg').addEventListener('click', () => closeGlassDropdown());
    portal.querySelectorAll('.g-portal-item').forEach(itemBtn => {
      itemBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        const idx = Number(itemBtn.dataset.optIdx);
        const chosen = sel.options[idx];
        if (chosen) {
          sel.selectedIndex = idx;
          sel.value = chosen.value;
          const lbl = btn.querySelector('.g-select-label');
          if (lbl) lbl.textContent = chosen.textContent;
        }
        closeGlassDropdown();
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
    });
  }

  function enhanceGlassSelects(container) {
    if (!container) return;
    container.querySelectorAll('select:not(.g-enhanced)').forEach(sel => {
      sel.classList.add('g-enhanced', 'g-select-native');
      const isInline = sel.classList.contains('inline-contr-select') ||
        sel.id === 'drawer-estado' ||
        sel.id === 'matrix-torre-switch';
      const wrap = document.createElement('div');
      wrap.className = 'g-select-wrap' + (isInline ? ' is-inline' : '');
      sel.parentNode.insertBefore(wrap, sel);
      wrap.appendChild(sel);

      const selectedOpt = sel.options[sel.selectedIndex];
      const labelText = selectedOpt ? selectedOpt.textContent : 'Seleccionar';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'g-select-btn';
      btn.disabled = sel.disabled;
      btn.innerHTML = `
        <span class="g-select-label">${esc(labelText)}</span>
        <span class="g-select-chevron">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>
        </span>
      `;
      btn.addEventListener('click', ev => {
        ev.stopPropagation();
        if (sel.disabled) return;
        if (activeGlassSelect === sel) {
          closeGlassDropdown();
        } else {
          openGlassDropdown(sel, btn);
        }
      });
      wrap.appendChild(btn);
    });
  }

  function getVisibleActivities(proy) {
    const all = (proy && proy.actividades) || [];
    if (!ui.focusedActivities.length) return all;
    const valid = all.filter(a => ui.focusedActivities.includes(a));
    return valid.length ? valid : all;
  }

  function renderMain() {
    closeGlassDropdown();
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
            <button class="btn btn-primary" data-action="refresh-data">Reintentar conexión</button>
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
    } else if (st.activeTab === 'informe') {
      main.innerHTML = renderInformeView();
    } else if (st.activeTab === 'config') {
      main.innerHTML = renderConfigView();
    }

    enhanceGlassSelects(main);
  }

  function renderEmptyProjectsWelcome() {
    const st = Store.state;
    const local = Api.isLocalMode();
    return `
      <div class="card empty-state">
        <h2 style="margin-top:0;color:var(--primary-dark)">Aún no hay proyectos registrados</h2>
        <p style="max-width:520px;margin:8px auto 18px">
          ${st.editMode
            ? 'Toca el botón de Configuración (⚙️ arriba a la derecha) o el botón de abajo para crear tu primer proyecto con sus torres, pisos, apartamentos y contratistas.'
            : 'Habilita el Modo Edición con la contraseña única para crear el primer proyecto desde la aplicación.'}
        </p>
        <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center">
          ${st.editMode
            ? `<button class="btn btn-primary" data-action="toggle-config-view">⚙️ Crear primer proyecto</button>`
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

    const actividadesVisibles = getVisibleActivities(proy);
    const filtrandoActividades = actividadesVisibles.length < actividades.length;

    // Navegación de pisos mediante selector desplegable + flechas
    const pisoIdx = pisos.indexOf(st.selectedPiso);
    const prevPiso = pisoIdx > 0 ? pisos[pisoIdx - 1] : null;
    const nextPiso = pisoIdx >= 0 && pisoIdx < pisos.length - 1 ? pisos[pisoIdx + 1] : null;
    const cntPisoActual = Store.calcularConteo(aptosPiso, actividadesVisibles, vigentes);

    const pisosGridItems = pisos.map(p => {
      const aptosDeP = Store.getAptos(proy.id, st.selectedTorre, p, true);
      const cnt = Store.calcularConteo(aptosDeP, actividadesVisibles, vigentes);
      const cls = [
        'nav-chip',
        p === st.selectedPiso ? 'active' : '',
        cnt.vencido > 0 ? 'has-venc' : '',
        cnt.pct === 100 && cnt.total > cnt.na ? 'is-done' : ''
      ].filter(Boolean).join(' ');
      return `
        <button class="${cls}" data-action="select-piso" data-piso="${esc(p)}">
          <strong>Piso ${esc(p)}</strong>
          <small>${cnt.pct}% · ${aptosDeP.length} apt</small>
        </button>
      `;
    }).join('');

    // Ítems del selector desplegable de apartamentos del piso activo
    const aptosGridItems = aptosPiso.map(a => {
      const cnt = Store.calcularConteo([a], actividadesVisibles, vigentes);
      const cls = [
        'nav-chip',
        a.id === st.selectedAptoId ? 'active' : '',
        cnt.vencido > 0 ? 'has-venc' : '',
        cnt.pct === 100 && cnt.total > cnt.na ? 'is-done' : ''
      ].filter(Boolean).join(' ');
      const sub = cnt.pendiente > 0
        ? `${cnt.realizado}/${actividadesVisibles.length - cnt.na} · ${cnt.pendiente} pend`
        : `${cnt.realizado}/${actividadesVisibles.length - cnt.na} ok`;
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
    const cntApto = Store.calcularConteo([aptoActual], actividadesVisibles, vigentes);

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
              <button class="btn btn-sm" style="background:var(--ok-bg);color:var(--ok-text);border-color:var(--ok-border)" data-action="batch-apply" data-estado="Realizado">✓ Realizado (${selCount})</button>
              <button class="btn btn-sm" style="background:var(--pend-bg);color:var(--pend-text);border-color:var(--pend-border)" data-action="open-batch-pendiente">! Pendiente (${selCount})</button>
              <button class="btn btn-sm" style="background:var(--na-bg);color:var(--na-text);border-color:var(--na-border)" data-action="batch-apply" data-estado="N/A">— N/A (${selCount})</button>
              <button class="btn btn-sm" data-action="batch-clear-state">✕ Desmarcar (${selCount})</button>
            </div>
          ` : ''}
        </div>
      `;
    }

    // Tarjetas de actividades visibles del apartamento activo
    const actCardsHtml = actividadesVisibles.map(act => {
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
                  <div class="comment-bubble">
                    ${esc(vig.comentario).replace(/\n/g, '<br>')}
                  </div>
                ` : ''}
                ${vig && vig.fotos && vig.fotos.length ? renderPhotoThumbs(vig.fotos, false) : ''}
              </div>
            </div>

            ${st.editMode ? (() => {
              // Exclusión mutua estricta: jamás puede haber dos botones de estado iluminados al mismo tiempo
              const activeBtnState = isDrawerOpen
                ? ui.drawerTargetState
                : (vig ? vig.estado : '');
              return `
                <div class="state-btns">
                  <button class="q-btn realizado ${activeBtnState === 'Realizado' ? 'active' : ''}"
                    data-action="quick-rate" data-act="${esc(act)}" data-estado="Realizado"
                    title="${vig && vig.estado === 'Realizado' ? 'Toca de nuevo para deseleccionar' : 'Marcar Realizado'}">
                    ✓ Realizado
                  </button>
                  <button class="q-btn pendiente ${activeBtnState === 'Pendiente' ? 'active' : ''}"
                    data-action="toggle-pendiente-btn" data-act="${esc(act)}"
                    title="${vig && vig.estado === 'Pendiente' ? 'Toca de nuevo para deseleccionar' : 'Marcar Pendiente'}">
                    ! Pendiente
                  </button>
                  <button class="q-btn na ${activeBtnState === 'N/A' ? 'active' : ''}"
                    data-action="quick-rate" data-act="${esc(act)}" data-estado="N/A"
                    title="${vig && vig.estado === 'N/A' ? 'Toca de nuevo para deseleccionar' : 'Marcar N/A'}">
                    — N/A
                  </button>
                  <button class="btn btn-sm btn-note-extra" title="Agregar o editar comentario y fotos"
                    data-action="open-drawer" data-act="${esc(act)}" data-estado="${esc(vig ? vig.estado : 'Realizado')}">
                    + Nota / Foto
                  </button>
                </div>
              `;
            })() : ''}
          </div>

          ${isDrawerOpen ? renderActivityDrawer(proy, aptoActual, act, contratistasAsignados) : ''}
        </div>
      `;
    }).join('');

    const resumenEnfoqueTxt = !filtrandoActividades
      ? `Todas las actividades (${actividades.length})`
      : (actividadesVisibles.length === 1
          ? `Solo: ${actividadesVisibles[0]}`
          : `${actividadesVisibles.length} actividades (${actividadesVisibles.join(', ')})`);

    return `
      ${filterHtml}
      <div class="card" style="padding:12px">
        <div class="stepper-stack">
          <!-- Selector desplegable de Piso -->
          <div class="floor-stepper-row">
            <button class="step-arrow" ${!prevPiso ? 'disabled' : ''} data-action="select-piso" data-piso="${prevPiso ? esc(prevPiso) : ''}" title="Piso anterior">‹</button>
            <button class="floor-picker-trigger ${ui.floorGridOpen ? 'is-open' : ''}" data-action="toggle-floor-grid">
              <span>Piso ${esc(st.selectedPiso)} · ${cntPisoActual.pct}%</span>
              <span style="font-size:12px;color:var(--primary)">${ui.floorGridOpen ? 'Ocultar ▲' : `Pisos (${pisos.length}) ▼`}</span>
            </button>
            <button class="step-arrow" ${!nextPiso ? 'disabled' : ''} data-action="select-piso" data-piso="${nextPiso ? esc(nextPiso) : ''}" title="Siguiente piso">›</button>
          </div>

          ${ui.floorGridOpen ? `
            <div class="floor-grid-panel">
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--muted);margin-bottom:6px">Selecciona un piso:</div>
              <div class="unit-grid">${pisosGridItems}</div>
            </div>
          ` : ''}

          <!-- Selector desplegable de Apartamento (igual al de Pisos) -->
          <div class="floor-stepper-row">
            <button class="step-arrow" ${!prevApto ? 'disabled' : ''} data-action="jump-apto" data-piso="${prevApto ? esc(prevApto.piso) : ''}" data-apto="${prevApto ? esc(prevApto.id) : ''}" title="Apartamento anterior">‹</button>
            <button class="floor-picker-trigger ${ui.aptoGridOpen ? 'is-open' : ''}" data-action="toggle-apto-grid">
              <span>Apto ${esc(aptoActual.apto)} · ${cntApto.realizado}/${actividadesVisibles.length - cntApto.na} ok${cntApto.pendiente ? ` (${cntApto.pendiente} pend)` : ''}</span>
              <span style="font-size:12px;color:var(--primary)">${ui.aptoGridOpen ? 'Ocultar ▲' : `Aptos (${aptosPiso.length}) ▼`}</span>
            </button>
            <button class="step-arrow" ${!nextApto ? 'disabled' : ''} data-action="jump-apto" data-piso="${nextApto ? esc(nextApto.piso) : ''}" data-apto="${nextApto ? esc(nextApto.id) : ''}" title="Siguiente apartamento">›</button>
          </div>

          ${ui.aptoGridOpen ? `
            <div class="floor-grid-panel">
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--muted);margin-bottom:6px">Apartamentos en Piso ${esc(st.selectedPiso)}:</div>
              <div class="unit-grid">${aptosGridItems}</div>
            </div>
          ` : ''}

          <!-- Selector de actividades a revisar (1 única actividad o varias) -->
          <button class="floor-picker-trigger ${ui.actFocusOpen || filtrandoActividades ? 'is-open' : ''}" data-action="toggle-act-focus" style="min-height:38px">
            <span style="font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">🔍 ${esc(resumenEnfoqueTxt)}</span>
            <span style="font-size:12px;color:var(--primary);flex:none">${ui.actFocusOpen ? 'Listo ▲' : 'Filtrar ▼'}</span>
          </button>

          ${ui.actFocusOpen ? `
            <div class="act-focus-panel">
              <div style="font-size:11.5px;color:var(--muted)">
                Toca una actividad para revisar <b>solo esa</b>, o toca más para combinarlas:
              </div>
              <div class="focus-pills-wrap">
                <button type="button" class="focus-pill ${!filtrandoActividades ? 'active' : ''}" data-action="focus-all-acts">
                  Todas (${actividades.length})
                </button>
                ${actividades.map(a => {
                  const isActSelected = filtrandoActividades && actividadesVisibles.includes(a);
                  return `
                    <button type="button" class="focus-pill ${isActSelected ? 'active' : ''}" data-action="toggle-focus-act" data-act="${esc(a)}">
                      ${esc(a)}
                    </button>
                  `;
                }).join('')}
              </div>
            </div>
          ` : ''}
        </div>
      </div>

      ${batchHtml}
      <div class="act-list">${actCardsHtml}</div>
    `;
  }

  function getFindingsForActivity(act) {
    const map = (window.APP_CONFIG && window.APP_CONFIG.HALLAZGOS_FRECUENTES) || {};
    if (map[act]) return map[act];
    const norm = s => String(s || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const target = norm(act);
    const foundKey = Object.keys(map).find(k => k !== '_default' && norm(k) === target);
    return foundKey ? map[foundKey] : (map._default || []);
  }

  let activeSpeechRec = null;

  function toggleVoiceDictation(textareaId) {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      alert('Tu navegador no soporta dictado por voz directo. Usa el micrófono del teclado de tu celular.');
      return;
    }
    if (activeSpeechRec) {
      try { activeSpeechRec.stop(); } catch (e) {}
      activeSpeechRec = null;
      ui.voiceRecordingTarget = '';
      renderMain();
      return;
    }

    const rec = new SpeechRec();
    rec.lang = 'es-CO';
    rec.continuous = false;
    rec.interimResults = false;
    activeSpeechRec = rec;
    ui.voiceRecordingTarget = textareaId;

    // Preservar comentario escrito hasta el momento antes de actualizar botón
    const curTa = document.getElementById(textareaId);
    if (curTa && textareaId === 'drawer-comentario') {
      ui.drawerDraft.comentario = curTa.value;
    }
    renderMain();

    rec.onresult = ev => {
      const transcript = Array.from(ev.results)
        .map(r => r[0] && r[0].transcript ? r[0].transcript.trim() : '')
        .filter(Boolean)
        .join(' ');
      if (transcript) {
        const ta = document.getElementById(textareaId);
        const sentence = transcript.charAt(0).toUpperCase() + transcript.slice(1);
        if (ta) {
          const prev = ta.value.trim();
          ta.value = prev ? (prev + (/[.;,]$/.test(prev) ? ' ' : '. ') + sentence) : sentence;
          if (textareaId === 'drawer-comentario') ui.drawerDraft.comentario = ta.value;
        } else if (textareaId === 'drawer-comentario') {
          const prev = (ui.drawerDraft.comentario || '').trim();
          ui.drawerDraft.comentario = prev ? (prev + '. ' + sentence) : sentence;
        }
        showToast('Dictado agregado.');
      }
    };
    rec.onerror = () => {
      showToast('No se detectó voz o faltó permiso de micrófono.');
    };
    rec.onend = () => {
      activeSpeechRec = null;
      ui.voiceRecordingTarget = '';
      const ta = document.getElementById(textareaId);
      if (ta && textareaId === 'drawer-comentario') ui.drawerDraft.comentario = ta.value;
      renderMain();
    };
    try {
      rec.start();
    } catch (e) {
      activeSpeechRec = null;
      ui.voiceRecordingTarget = '';
      renderMain();
    }
  }

  function renderActivityDrawer(proy, aptoActual, act, contratistasAsignados) {
    const d = ui.drawerDraft;
    const isPend = ui.drawerTargetState === 'Pendiente';
    const findings = isPend ? getFindingsForActivity(act) : [];
    const currentCommentLower = String(d.comentario || '').toLowerCase();
    const isRec = ui.voiceRecordingTarget === 'drawer-comentario';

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
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
            <label>${isPend ? 'Observación / Detalle del pendiente' : 'Comentario de revisión'}</label>
            <button type="button" class="mic-btn ${isRec ? 'recording' : ''}" data-action="toggle-voice" data-target="drawer-comentario">
              🎤 ${isRec ? 'Escuchando... (toca para parar)' : 'Dictar por voz'}
            </button>
          </div>

          ${findings.length ? `
            <div class="quick-findings-row" style="margin-bottom:4px">
              ${findings.map(itemTxt => {
                const used = currentCommentLower.includes(itemTxt.toLowerCase());
                return `
                  <button type="button" class="finding-chip ${used ? 'used' : ''}" data-action="toggle-finding-chip" data-text="${esc(itemTxt)}">
                    ${used ? '✓ ' : '+ '}${esc(itemTxt)}
                  </button>
                `;
              }).join('')}
            </div>
          ` : ''}

          <textarea id="drawer-comentario" rows="2" placeholder="${isPend ? 'Toca un hallazgo rápido arriba, dicta por voz o escribe el detalle...' : 'Observación opcional...'}">${esc(d.comentario)}</textarea>
        </div>

        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px">
          <div>
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px">
              <button type="button" class="btn btn-sm" data-action="trigger-camera" ${d.uploadingPhoto ? 'disabled' : ''}>
                📷 Cámara
              </button>
              <button type="button" class="btn btn-sm" data-action="trigger-gallery" ${d.uploadingPhoto ? 'disabled' : ''}>
                🖼️ Galería
              </button>
              <span style="font-size:11.5px;color:var(--muted)">
                ${d.uploadingPhoto ? esc(d.uploadProgressText || 'Procesando...') : `${d.fotos.length} foto(s) (toca ✏️ para señalar detalle)`}
              </span>
            </div>
            ${renderPhotoThumbs(d.fotos, true)}
          </div>

          <div style="display:flex;gap:8px">
            <button class="btn" data-action="close-drawer">Cerrar</button>
            <button class="btn btn-primary" ${d.uploadingPhoto ? 'disabled' : ''} data-action="save-drawer" data-act="${esc(act)}">
              Guardar ${esc(ui.drawerTargetState)}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function resolvePhotoPreviewSrc(f, preferFull) {
    if (!f) return '';
    if (f._localDataUrl) return f._localDataUrl;
    if (f.id && window.__RO_LOCAL_PHOTO_CACHE__ && window.__RO_LOCAL_PHOTO_CACHE__[f.id]) {
      return window.__RO_LOCAL_PHOTO_CACHE__[f.id];
    }
    if (f.id && photoDataCache[f.id]) return photoDataCache[f.id];
    if (f.id && !String(f.id).startsWith('LOC_IMG_') && !String(f.id).startsWith('OFFLINE_IMG_')) {
      return preferFull
        ? (f.fullUrl || 'https://lh3.googleusercontent.com/d/' + f.id + '=w1600')
        : (f.thumbUrl && f.thumbUrl.includes('googleusercontent')
            ? f.thumbUrl
            : 'https://lh3.googleusercontent.com/d/' + f.id + '=w500');
    }
    return (preferFull ? f.fullUrl : f.thumbUrl) || f.thumbUrl || f.url || '';
  }

  function renderPhotoThumbs(fotos, allowDelete) {
    if (!fotos || !fotos.length) return '';
    const gid = 'pg_' + (++photoGroupSeq);
    photoGroups[gid] = fotos;
    const trulyOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return `
      <div class="thumbs-row">
        ${fotos.map((f, idx) => {
          const isStaged = Boolean(f && (f.offline || String(f.id || '').startsWith('OFFLINE_IMG_')));
          const canAnnotate = allowDelete && Boolean(f && (f._localDataUrl || isStaged || String(f.url || '').startsWith('data:')));
          const tagHtml = isStaged
            ? (trulyOffline
                ? `<span class="thumb-offline-tag" title="Guardada en celular, se subirá al tener señal">OFFLINE</span>`
                : `<span class="thumb-offline-tag is-syncing" title="Subiendo a Google Drive en segundo plano">SUBIENDO</span>`)
            : '';
          return `
            <div class="thumb-box" data-action="open-lightbox" data-gid="${gid}" data-idx="${idx}" title="Toca para ampliar">
              ${tagHtml}
              <img src="${esc(resolvePhotoPreviewSrc(f, false))}"
                data-file-id="${esc(f.id || '')}"
                alt="${esc(f.nombre || 'Foto')}">
              ${canAnnotate ? `<button type="button" class="thumb-edit" data-action="annotate-drawer-photo" data-idx="${idx}" title="Rayar o señalar detalle sobre la foto">✏️ Rayar</button>` : ''}
              ${allowDelete ? `<button type="button" class="thumb-del" data-action="remove-drawer-photo" data-idx="${idx}">×</button>` : ''}
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  /* ==========================================================================
   * EDITOR TÁCTIL / MOUSE PARA RAYAR Y MARCAR FOTOS ANTES DE GUARDAR
   * ========================================================================== */
  let annotatorImgObj = null;
  let annotatorDrawing = false;

  function openPhotoAnnotator(photoIdx) {
    const f = ui.drawerDraft.fotos[photoIdx];
    if (!f) return;
    const src = f._localDataUrl || f.fullUrl || f.thumbUrl || f.url;
    if (!src || !String(src).startsWith('data:')) {
      showToast('Solo se pueden rayar fotos recién tomadas.');
      return;
    }

    // Preservar borrador de texto actual
    const comEl = document.getElementById('drawer-comentario');
    if (comEl) ui.drawerDraft.comentario = comEl.value;
    const fcEl = document.getElementById('drawer-compromiso');
    if (fcEl) ui.drawerDraft.fechaCompromiso = fcEl.value;

    ui.annotator = {
      photoIdx,
      baseSrc: f._originalDataUrl || src,
      color: '#ef4444',
      tool: 'pen', // 'pen' | 'arrow' | 'circle'
      strokes: [],
      saving: false
    };
    renderAnnotatorModal();
  }

  function closePhotoAnnotator() {
    ui.annotator = null;
    annotatorImgObj = null;
    annotatorDrawing = false;
    const root = document.getElementById('annotator-root');
    if (root) root.innerHTML = '';
  }

  function redrawAnnotatorCanvas() {
    const canvas = document.getElementById('annotator-canvas');
    if (!canvas || !annotatorImgObj || !ui.annotator) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(annotatorImgObj, 0, 0, canvas.width, canvas.height);

    const lineWidth = Math.max(4, Math.round(Math.min(canvas.width, canvas.height) * 0.0075));

    ui.annotator.strokes.forEach(st => {
      ctx.strokeStyle = st.color;
      ctx.fillStyle = st.color;
      ctx.lineWidth = lineWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (st.tool === 'pen' && st.points.length > 0) {
        ctx.beginPath();
        ctx.moveTo(st.points[0].x, st.points[0].y);
        for (let i = 1; i < st.points.length; i++) {
          ctx.lineTo(st.points[i].x, st.points[i].y);
        }
        ctx.stroke();
      } else if (st.tool === 'arrow' && st.points.length >= 2) {
        const p1 = st.points[0];
        const p2 = st.points[st.points.length - 1];
        const headLen = lineWidth * 4.2;
        const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(p2.x, p2.y);
        ctx.lineTo(p2.x - headLen * Math.cos(angle - Math.PI / 6), p2.y - headLen * Math.sin(angle - Math.PI / 6));
        ctx.lineTo(p2.x - headLen * Math.cos(angle + Math.PI / 6), p2.y - headLen * Math.sin(angle + Math.PI / 6));
        ctx.closePath();
        ctx.fill();
      } else if (st.tool === 'circle' && st.points.length >= 2) {
        const p1 = st.points[0];
        const p2 = st.points[st.points.length - 1];
        const cx = (p1.x + p2.x) / 2;
        const cy = (p1.y + p2.y) / 2;
        const rx = Math.max(8, Math.abs(p2.x - p1.x) / 2);
        const ry = Math.max(8, Math.abs(p2.y - p1.y) / 2);
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    });
  }

  function renderAnnotatorModal() {
    const root = document.getElementById('annotator-root');
    if (!root) return;
    if (!ui.annotator) {
      root.innerHTML = '';
      return;
    }
    const a = ui.annotator;
    const colors = [
      { hex: '#ef4444', name: 'Rojo' },
      { hex: '#facc15', name: 'Amarillo' },
      { hex: '#38bdf8', name: 'Cian' },
      { hex: '#ffffff', name: 'Blanco' }
    ];

    root.innerHTML = `
      <div class="annotator-backdrop">
        <div class="annotator-toolbar">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <button type="button" class="btn btn-sm ${a.tool === 'pen' ? 'btn-primary' : ''}" style="color:#fff" data-action="ann-tool" data-tool="pen">✏️ Trazo</button>
            <button type="button" class="btn btn-sm ${a.tool === 'circle' ? 'btn-primary' : ''}" style="color:#fff" data-action="ann-tool" data-tool="circle">⭕ Óvalo</button>
            <button type="button" class="btn btn-sm ${a.tool === 'arrow' ? 'btn-primary' : ''}" style="color:#fff" data-action="ann-tool" data-tool="arrow">↗ Flecha</button>
            <span style="margin:0 4px;opacity:.4">|</span>
            ${colors.map(c => `
              <button type="button" class="color-dot ${a.color === c.hex ? 'active' : ''}"
                style="background:${c.hex}" title="${c.name}"
                data-action="ann-color" data-color="${c.hex}"></button>
            `).join('')}
          </div>
          <div style="display:flex;gap:6px">
            <button type="button" class="btn btn-sm" style="color:#fff;background:rgba(255,255,255,0.14)" data-action="ann-undo">↶ Deshacer</button>
            <button type="button" class="btn btn-sm" style="color:#fff;background:rgba(255,255,255,0.14)" data-action="ann-clear">Limpiar</button>
          </div>
        </div>

        <div class="annotator-stage">
          <canvas id="annotator-canvas"></canvas>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding-bottom:env(safe-area-inset-bottom,4px)">
          <span style="font-size:12px;color:#cbd5e1">Dibuja con el dedo o mouse para señalar el hallazgo</span>
          <div style="display:flex;gap:8px">
            <button type="button" class="btn" style="color:#fff;background:rgba(255,255,255,0.14)" data-action="ann-cancel" ${a.saving ? 'disabled' : ''}>Cancelar</button>
            <button type="button" class="btn btn-primary" data-action="ann-save" ${a.saving ? 'disabled' : ''}>
              ${a.saving ? 'Guardando...' : '✓ Aplicar marca'}
            </button>
          </div>
        </div>
      </div>
    `;

    const canvas = document.getElementById('annotator-canvas');
    const img = new Image();
    img.onload = () => {
      annotatorImgObj = img;
      canvas.width = img.width;
      canvas.height = img.height;
      redrawAnnotatorCanvas();
    };
    img.src = a.baseSrc;

    const getCanvasCoords = ev => {
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / rect.width;
      const scaleY = canvas.height / rect.height;
      return {
        x: (ev.clientX - rect.left) * scaleX,
        y: (ev.clientY - rect.top) * scaleY
      };
    };

    canvas.addEventListener('pointerdown', ev => {
      if (!ui.annotator) return;
      ev.preventDefault();
      canvas.setPointerCapture(ev.pointerId);
      annotatorDrawing = true;
      const pt = getCanvasCoords(ev);
      ui.annotator.strokes.push({
        tool: ui.annotator.tool,
        color: ui.annotator.color,
        points: [pt]
      });
      redrawAnnotatorCanvas();
    });

    canvas.addEventListener('pointermove', ev => {
      if (!annotatorDrawing || !ui.annotator) return;
      ev.preventDefault();
      const curStroke = ui.annotator.strokes[ui.annotator.strokes.length - 1];
      if (!curStroke) return;
      const pt = getCanvasCoords(ev);
      if (curStroke.tool === 'pen') {
        curStroke.points.push(pt);
      } else {
        curStroke.points[1] = pt;
      }
      redrawAnnotatorCanvas();
    });

    const stopDraw = () => { annotatorDrawing = false; };
    canvas.addEventListener('pointerup', stopDraw);
    canvas.addEventListener('pointercancel', stopDraw);
  }

  async function saveAnnotatedPhoto() {
    if (!ui.annotator) return;
    const canvas = document.getElementById('annotator-canvas');
    if (!canvas) return;

    ui.annotator.saving = true;
    renderAnnotatorModal();
    // Esperar a que redibuje el canvas con los trazos actuales
    await new Promise(r => setTimeout(r, 40));
    const finalCanvas = document.getElementById('annotator-canvas');
    const quality = (window.APP_CONFIG && window.APP_CONFIG.PHOTO_JPEG_QUALITY) || 0.80;
    const newDataUrl = finalCanvas.toDataURL('image/jpeg', quality);
    const newBase64 = newDataUrl.split(',')[1];

    const idx = ui.annotator.photoIdx;
    const oldPhoto = ui.drawerDraft.fotos[idx];
    const baseSrcOriginal = ui.annotator.baseSrc;

    try {
      const st = Store.state;
      const proy = Store.getProyecto(st.selectedProyectoId);
      const aptoObj = st.unidades.find(u => u.id === st.selectedAptoId);

      // Si la versión anterior era offline, limpiar su registro previo de IndexedDB
      if (oldPhoto && String(oldPhoto.id || '').startsWith('OFFLINE_IMG_')) {
        await Api.deleteOfflinePhotoRecord(oldPhoto.id);
      }

      const up = await Api.uploadOrQueuePhoto({
        base64Data: newBase64,
        mimeType: 'image/jpeg',
        proyecto: proy ? proy.nombre : '',
        torre: st.selectedTorre,
        piso: aptoObj ? aptoObj.piso : st.selectedPiso,
        apto: aptoObj ? aptoObj.apto : '',
        actividad: ui.openDrawerAct
      });

      ui.drawerDraft.fotos[idx] = Object.assign({}, up.photo, {
        _localDataUrl: newDataUrl,
        _originalDataUrl: baseSrcOriginal
      });
      closePhotoAnnotator();
      renderMain();
      showToast(up.queuedOffline ? 'Marca aplicada (guardada offline).' : 'Marca aplicada y subida.');
    } catch (err) {
      ui.annotator.saving = false;
      renderAnnotatorModal();
      alert('Error al guardar la marca: ' + (err.message || err));
    }
  }

  function renderLightbox() {
    const root = document.getElementById('lightbox-root');
    if (!root) return;
    if (!ui.lightbox || !ui.lightbox.list || !ui.lightbox.list.length) {
      root.innerHTML = '';
      return;
    }
    const { list, index } = ui.lightbox;
    const f = list[index] || list[0];
    const src = resolvePhotoPreviewSrc(f, true);
    const hasMany = list.length > 1;

    root.innerHTML = `
      <div class="lightbox-backdrop" id="lightbox-bg">
        <div class="lightbox-top">
          <strong style="font-size:13.5px">${index + 1} / ${list.length} · ${esc(f.nombre || 'Evidencia')}</strong>
          <div style="display:flex;gap:8px">
            ${f.url && !String(f.url).startsWith('data:') ? `
              <a class="btn btn-sm" style="color:#fff;border-color:rgba(255,255,255,0.25);background:rgba(255,255,255,0.12);text-decoration:none" href="${esc(f.url)}" target="_blank" rel="noopener">Abrir en Drive</a>
            ` : ''}
            <button class="btn btn-sm" style="color:#fff;border-color:rgba(255,255,255,0.25);background:rgba(255,255,255,0.16)" data-action="close-lightbox">✕ Cerrar</button>
          </div>
        </div>
        <div class="lightbox-stage">
          ${hasMany ? `<button class="lb-nav prev" data-action="lb-prev" ${index === 0 ? 'disabled style="opacity:.3"' : ''}>‹</button>` : ''}
          <img src="${esc(src)}" data-file-id="${esc(f.id || '')}" alt="${esc(f.nombre || 'Foto')}">
          ${hasMany ? `<button class="lb-nav next" data-action="lb-next" ${index === list.length - 1 ? 'disabled style="opacity:.3"' : ''}>›</button>` : ''}
        </div>
        <div class="lightbox-caption">
          ${f.ruta ? `📁 ${esc(f.ruta)}` : 'Desliza hacia los lados para ver más fotos'}
        </div>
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
                ${item.comentario ? `<div class="comment-bubble">${esc(item.comentario).replace(/\n/g, '<br>')}</div>` : ''}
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
    const todasActs = proy.actividades || [];
    const filtroTorre = (ui.statsTorre !== '__ALL__' && torres.includes(ui.statsTorre)) ? ui.statsTorre : '';
    const filtroAct = (ui.statsActividad !== '__ALL__' && todasActs.includes(ui.statsActividad)) ? ui.statsActividad : '';
    const an = Store.obtenerAnaliticaProyecto(proy.id, filtroTorre, filtroAct);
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
          <label>Alcance (Torre)</label>
          <select id="stats-torre">
            <option value="__ALL__" ${!filtroTorre ? 'selected' : ''}>Todo</option>
            ${torres.map(t => `<option value="${esc(t)}" ${filtroTorre === t ? 'selected' : ''}>Solo ${esc(t)}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label>Tipo de actividad</label>
          <select id="stats-actividad">
            <option value="__ALL__" ${!filtroAct ? 'selected' : ''}>Todas las actividades (${todasActs.length})</option>
            ${todasActs.map(a => `<option value="${esc(a)}" ${filtroAct === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}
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

      <!-- Ritmo de Avance Semana tras Semana -->
      ${renderRitmoSemanalCard(an.ritmoSemanal)}

      ${(() => {
        const tieneInfo = row => (row.realizado + row.pendiente + (row.na || 0)) > 0;
        const actsTabla = ui.statsMostrarVacios ? an.porActividad : an.porActividad.filter(tieneInfo);
        const torresTabla = ui.statsMostrarVacios ? an.porTorre : an.porTorre.filter(tieneInfo);
        const pisosTabla = ui.statsMostrarVacios ? an.porPiso : an.porPiso.filter(tieneInfo);

        const actsOcultas = an.porActividad.length - actsTabla.length;
        const pisosOcultos = an.porPiso.length - pisosTabla.length;
        const resumenOcultos = [];
        if (pisosOcultos > 0) resumenOcultos.push(`${pisosOcultos} piso(s) sin iniciar`);
        if (actsOcultas > 0) resumenOcultos.push(`${actsOcultas} actividad(es) sin iniciar`);

        const toggleBarHtml = `
          <div class="card" style="padding:10px 13px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px">
            <span style="font-size:12px;color:var(--muted)">
              ${ui.statsMostrarVacios
                ? 'Mostrando todos los pisos y actividades (incluyendo los que aún no tienen revisiones).'
                : `Mostrando solo tablas, pisos y columnas con datos revisados${resumenOcultos.length ? ` (${esc(resumenOcultos.join(' · '))} ocultos)` : ''}.`}
            </span>
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;cursor:pointer">
              <input type="checkbox" id="stats-mostrar-vacios" ${ui.statsMostrarVacios ? 'checked' : ''}>
              Mostrar también en 0%
            </label>
          </div>
        `;

        if (!ui.statsMostrarVacios && !actsTabla.length && !pisosTabla.length) {
          return toggleBarHtml + `
            <div class="card empty-state">
              Aún no hay apartamentos revisados para esta selección.<br>
              <span style="font-size:12px">Activa «Mostrar también en 0%» arriba si deseas ver la estructura completa sin diligenciar.</span>
            </div>
          `;
        }

        return `
          ${toggleBarHtml}

          <!-- Avance por Actividad (solo actividades con información salvo que el switch esté activo) -->
          ${actsTabla.length ? `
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
                    ${actsTabla.map(x => `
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
          ` : ''}

          <!-- Comparativa por Torre (si aplica y tiene información) -->
          ${!filtroTorre && an.porTorre.length > 1 && torresTabla.length ? `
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
                    ${torresTabla.map(t => `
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

          <!-- Avance por Piso (solo pisos con información) -->
          ${pisosTabla.length ? `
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
                    ${pisosTabla.map(p => `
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
          ` : ''}

          <!-- Control por Contratista -->
          ${an.porContratista.length ? `
            <div class="card">
              <div class="card-header"><h3 class="card-title">Seguimiento por Contratista</h3></div>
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
            </div>
          ` : ''}

          <!-- Matriz Visual Piso x Apartamento x Actividad -->
          ${torreMatriz ? renderMatrizTorreCard(proy, torreMatriz, torres, pisosMatriz, an.vigentes, an.actividades) : ''}
        `;
      })()}
    `;
  }

  function renderRitmoSemanalCard(ritmo) {
    const filtroActTxt = ui.statsActividad && ui.statsActividad !== '__ALL__'
      ? ` · ${esc(ui.statsActividad)}`
      : '';

    if (!ritmo || !ritmo.semanas || !ritmo.semanas.length) {
      return `
        <div class="card">
          <div class="card-header"><h3 class="card-title">Evolución Temporal Semana a Semana${filtroActTxt}</h3></div>
          <div class="empty-state" style="padding:14px">Aún no hay historial semanal registrado para graficar la curva de producción.</div>
        </div>
      `;
    }

    const semanas = ritmo.semanas;
    const isAcum = ui.statsChartMode === 'acumulado';
    const diff = ritmo.diferenciaSemanal;
    const diffTxt = diff > 0 ? `+${diff} vs sem. pasada` : (diff < 0 ? `${diff} vs sem. pasada` : 'Igual a sem. pasada');
    const diffColor = diff > 0 ? 'var(--ok-text)' : (diff < 0 ? 'var(--venc-text)' : 'var(--muted)');

    // Geometría SVG responsiva
    const W = 680;
    const H = 236;
    const padL = 44;
    const padR = 24;
    const padT = 28;
    const padB = 46;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const rawMax = isAcum
      ? 100
      : Math.max(4, ...semanas.map(s => Math.max(s.realizados, s.pendientes)));
    // Redondear tope del eje Y a un múltiplo limpio de 4 para 4 líneas de grilla exactas
    const yMax = isAcum ? 100 : Math.ceil(rawMax / 4) * 4;

    const xAt = idx => {
      if (semanas.length === 1) return padL + plotW / 2;
      return padL + (idx / (semanas.length - 1)) * plotW;
    };
    const yAt = val => {
      const clamped = Math.max(0, Math.min(yMax, Number(val) || 0));
      return padT + plotH - (clamped / yMax) * plotH;
    };

    const buildSmoothPath = pts => {
      if (!pts.length) return '';
      if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
      let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[i];
        const p1 = pts[i + 1];
        const cx = ((p0.x + p1.x) / 2).toFixed(1);
        d += ` C ${cx} ${p0.y.toFixed(1)}, ${cx} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
      }
      return d;
    };

    const buildAreaPath = pts => {
      if (pts.length < 2) return '';
      const baseLine = (padT + plotH).toFixed(1);
      return `${buildSmoothPath(pts)} L ${pts[pts.length - 1].x.toFixed(1)} ${baseLine} L ${pts[0].x.toFixed(1)} ${baseLine} Z`;
    };

    // Líneas horizontales de referencia (0%, 25%, 50%, 75%, 100% del tope)
    const gridSteps = [0, 0.25, 0.5, 0.75, 1];
    const gridSvg = gridSteps.map(step => {
      const val = Math.round(yMax * step);
      const y = yAt(val).toFixed(1);
      const lbl = isAcum ? `${val}%` : String(val);
      return `
        <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" class="lc-grid-line ${step === 0 ? 'is-axis' : ''}" />
        <text x="${padL - 8}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" class="lc-axis-txt">${lbl}</text>
      `;
    }).join('');

    let seriesSvg = '';
    if (isAcum) {
      const ptsAcum = semanas.map((s, i) => ({ x: xAt(i), y: yAt(s.pctAcumulado), val: s.pctAcumulado, sem: s }));
      const areaD = buildAreaPath(ptsAcum);
      const lineD = buildSmoothPath(ptsAcum);
      seriesSvg = `
        ${areaD ? `<path d="${areaD}" fill="url(#roGradPrimary)" />` : ''}
        <path d="${lineD}" fill="none" stroke="var(--primary)" stroke-width="3" stroke-linecap="round" />
        ${ptsAcum.map(p => `
          ${p.sem.esActual ? `<line x1="${p.x.toFixed(1)}" y1="${padT}" x2="${p.x.toFixed(1)}" y2="${padT + plotH}" class="lc-current-guide" />` : ''}
          <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${p.sem.esActual ? '6' : '4.6'}" fill="var(--primary)" stroke="var(--glass-bg-strong)" stroke-width="2.2">
            <title>${esc(p.sem.label)}: ${p.val}% avance acumulado</title>
          </circle>
          <text x="${p.x.toFixed(1)}" y="${(p.y - 10).toFixed(1)}" text-anchor="middle" class="lc-val-txt" style="fill:var(--primary)">${p.val}%</text>
        `).join('')}
      `;
    } else {
      const ptsReal = semanas.map((s, i) => ({ x: xAt(i), y: yAt(s.realizados), val: s.realizados, sem: s }));
      const ptsPend = semanas.map((s, i) => ({ x: xAt(i), y: yAt(s.pendientes), val: s.pendientes, sem: s }));
      const areaRealD = buildAreaPath(ptsReal);
      const lineRealD = buildSmoothPath(ptsReal);
      const linePendD = buildSmoothPath(ptsPend);

      seriesSvg = `
        ${areaRealD ? `<path d="${areaRealD}" fill="url(#roGradOk)" />` : ''}
        <path d="${linePendD}" fill="none" stroke="var(--pend-border)" stroke-width="2.4" stroke-dasharray="5 4" stroke-linecap="round" />
        <path d="${lineRealD}" fill="none" stroke="var(--ok-border)" stroke-width="3" stroke-linecap="round" />
        ${semanas.map((s, i) => {
          const pr = ptsReal[i];
          const pp = ptsPend[i];
          // Evitar solape de números cuando realizadas y pendientes están muy cerca
          const closeTogether = Math.abs(pr.y - pp.y) < 16;
          const yLblReal = pr.y <= pp.y ? pr.y - 10 : (closeTogether ? pr.y + 15 : pr.y - 10);
          const yLblPend = pp.y < pr.y ? pp.y - 10 : (closeTogether ? pp.y + 15 : pp.y - 9);
          return `
            ${s.esActual ? `<line x1="${pr.x.toFixed(1)}" y1="${padT}" x2="${pr.x.toFixed(1)}" y2="${padT + plotH}" class="lc-current-guide" />` : ''}
            <circle cx="${pp.x.toFixed(1)}" cy="${pp.y.toFixed(1)}" r="4.2" fill="var(--pend-border)" stroke="var(--glass-bg-strong)" stroke-width="2">
              <title>${esc(s.label)}: ${pp.val} pendientes</title>
            </circle>
            ${pp.val > 0 ? `<text x="${pp.x.toFixed(1)}" y="${yLblPend.toFixed(1)}" text-anchor="middle" class="lc-val-txt is-pend">${pp.val}</text>` : ''}
            <circle cx="${pr.x.toFixed(1)}" cy="${pr.y.toFixed(1)}" r="${s.esActual ? '5.8' : '4.6'}" fill="var(--ok-border)" stroke="var(--glass-bg-strong)" stroke-width="2.2">
              <title>${esc(s.label)}: ${pr.val} realizadas (${s.pctAcumulado}% acum.)</title>
            </circle>
            <text x="${pr.x.toFixed(1)}" y="${yLblReal.toFixed(1)}" text-anchor="middle" class="lc-val-txt is-ok">${pr.val}</text>
          `;
        }).join('')}
      `;
    }

    const xLabelsSvg = semanas.map((s, i) => {
      const x = xAt(i).toFixed(1);
      return `
        <text x="${x}" y="${H - 22}" text-anchor="middle" class="lc-x-txt ${s.esActual ? 'is-current' : ''}">
          ${esc(s.label)}
        </text>
        <text x="${x}" y="${H - 8}" text-anchor="middle" class="lc-x-sub">
          ${s.esActual ? 'Actual · ' : ''}${s.pctAcumulado}%
        </text>
      `;
    }).join('');

    return `
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Ritmo de Avance Semana tras Semana${filtroActTxt}</h3>
            <div style="font-size:12px;color:var(--muted)">Serie temporal de actividades liberadas por semana y evolución acumulada.</div>
          </div>
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px">
            <div class="chart-mode-switch" role="group" aria-label="Modo de gráfico">
              <button type="button" class="chart-mode-btn ${!isAcum ? 'active' : ''}" data-action="set-stats-chart-mode" data-mode="ritmo">
                Producción semanal
              </button>
              <button type="button" class="chart-mode-btn ${isAcum ? 'active' : ''}" data-action="set-stats-chart-mode" data-mode="acumulado">
                % Acumulado
              </button>
            </div>
          </div>
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:8px;font-size:12px;margin-bottom:8px">
          <span class="badge badge-edit">Esta semana: ${ritmo.estaSemanaRealizados} realizadas</span>
          <span class="badge badge-sync-ok">Sem. anterior: ${ritmo.semanaAnteriorRealizados}</span>
          <span class="badge badge-sync-ok" style="color:${diffColor};font-weight:700">${esc(diffTxt)}</span>
          <span class="badge badge-sync-ok">Promedio: ${ritmo.promedioSemanal} / sem</span>
        </div>

        <div class="line-chart-wrap">
          <svg viewBox="0 0 ${W} ${H}" class="line-chart-svg" role="img" aria-label="Gráfico de líneas de avance semanal">
            <defs>
              <linearGradient id="roGradOk" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#10b981" stop-opacity="0.28" />
                <stop offset="100%" stop-color="#10b981" stop-opacity="0.0" />
              </linearGradient>
              <linearGradient id="roGradPrimary" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="var(--primary)" stop-opacity="0.28" />
                <stop offset="100%" stop-color="var(--primary)" stop-opacity="0.0" />
              </linearGradient>
            </defs>
            ${gridSvg}
            ${seriesSvg}
            ${xLabelsSvg}
          </svg>
        </div>

        <div class="line-chart-legend">
          ${isAcum ? `
            <span class="lc-leg-item"><i style="background:var(--primary)"></i> % Avance acumulado al cierre de cada semana</span>
          ` : `
            <span class="lc-leg-item"><i style="background:var(--ok-border)"></i> Realizadas por semana</span>
            <span class="lc-leg-item"><i class="is-dashed" style="border-color:var(--pend-border)"></i> Pendientes detectados</span>
            <span style="font-size:11.5px;color:var(--muted)">· Debajo de cada fecha se muestra el % acumulado</span>
          `}
        </div>
      </div>
    `;
  }

  function extractAptoSerie(aptoStr, pisoStr) {
    const a = String(aptoStr == null ? '' : aptoStr).trim();
    const p = String(pisoStr == null ? '' : pisoStr).trim();
    if (!a) return '';
    if (p && a.length > p.length && a.startsWith(p)) {
      const rest = a.substring(p.length).replace(/^[\s\-_]+/, '');
      if (rest) return rest;
    }
    return a;
  }

  function matrixIconHtml(estadoKey) {
    if (estadoKey === 'Realizado') {
      return '<svg class="mx-ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round" aria-label="Realizado"><polyline points="4 10.5 8.2 14.7 16 6"/></svg>';
    }
    if (estadoKey === 'Pendiente') {
      return '<svg class="mx-ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-label="Pendiente"><path d="M10 3.1L17.6 16.4H2.4L10 3.1Z"/><line x1="10" y1="8.2" x2="10" y2="11.7"/><circle cx="10" cy="14.2" r="0.75" fill="currentColor" stroke="none"/></svg>';
    }
    if (estadoKey === 'Vencido') {
      return '<svg class="mx-ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.7" stroke-linecap="round" aria-label="Vencido"><line x1="5.3" y1="5.3" x2="14.7" y2="14.7"/><line x1="14.7" y1="5.3" x2="5.3" y2="14.7"/></svg>';
    }
    if (estadoKey === 'N/A') {
      return '<span class="mx-na-lbl">N/A</span>';
    }
    return '<span class="mx-dash-lbl">–</span>';
  }

  function renderMatrizTorreCard(proy, torreMatriz, torres, pisosMatriz, vigentes, actsFiltradas) {
    const actsBase = (actsFiltradas && actsFiltradas.length) ? actsFiltradas : (proy.actividades || []);
    const aptosPorPiso = {};
    const aptoActivoPorPisoSerie = {};
    const todosAptosTorre = [];
    const seriesSet = new Set();

    // Incluir series de todas las unidades de la torre (activas e inactivas) para conservar la
    // alineación exacta de columnas cuando en Piso 1 se descartaron apartamentos (locales/zonas comunes)
    Store.state.unidades.forEach(u => {
      if (u.proyectoId === proy.id && u.torre === torreMatriz) {
        const s = extractAptoSerie(u.apto, u.piso);
        if (s) seriesSet.add(s);
      }
    });

    pisosMatriz.forEach(piso => {
      const lista = Store.getAptos(proy.id, torreMatriz, piso, true);
      aptosPorPiso[piso] = lista;
      lista.forEach(u => {
        todosAptosTorre.push(u);
        const s = extractAptoSerie(u.apto, piso);
        if (s) {
          seriesSet.add(s);
          aptoActivoPorPisoSerie[piso + '|' + s] = u;
        }
      });
    });

    const series = [...seriesSet].sort(Store.cmpNatural);

    // Actividades a mostrar: solo las que ya tengan al menos 1 apto revisado (salvo switch 0%)
    const acts = ui.statsMostrarVacios
      ? actsBase
      : actsBase.filter(act => todosAptosTorre.some(a => Boolean(vigentes[a.id + '|' + act])));

    const cellStyle = estadoKey => {
      if (estadoKey === 'Realizado') return 'background:var(--ok-bg);color:var(--ok-text)';
      if (estadoKey === 'Pendiente') return 'background:var(--pend-bg);color:var(--pend-text)';
      if (estadoKey === 'Vencido')   return 'background:var(--venc-bg);color:var(--venc-text)';
      if (estadoKey === 'N/A')       return 'background:var(--na-bg);color:var(--na-text)';
      return 'background:var(--mx-empty-bg);color:var(--muted)';
    };

    const torreSelectorHtml = (!ui.statsTorre || ui.statsTorre === '__ALL__') && torres.length > 1 ? `
      <select id="matrix-torre-switch" style="width:auto">
        ${torres.map(t => `<option value="${esc(t)}" ${t === torreMatriz ? 'selected' : ''}>Ver ${esc(t)}</option>`).join('')}
      </select>
    ` : '';

    if (!pisosMatriz.length || !acts.length || !series.length) {
      if (!torreSelectorHtml) return '';
      return `
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Matrices de Estado por Actividad · ${esc(torreMatriz)}</h3>
              <div style="font-size:12px;color:var(--muted)">Esta torre aún no tiene apartamentos revisados en la selección actual.</div>
            </div>
            ${torreSelectorHtml}
          </div>
        </div>
      `;
    }

    // Detectar si en las matrices visibles aparecerá alguna celda descartada (ej. locales en Piso 1)
    let hayCeldasDescartadas = false;
    const matricesData = acts.map(act => {
      const pisosAct = ui.statsMostrarVacios
        ? pisosMatriz
        : pisosMatriz.filter(piso =>
            (aptosPorPiso[piso] || []).some(a => Boolean(vigentes[a.id + '|' + act]))
          );
      pisosAct.forEach(piso => {
        series.forEach(s => {
          if (!aptoActivoPorPisoSerie[piso + '|' + s]) hayCeldasDescartadas = true;
        });
      });
      const cntTorreAct = Store.calcularConteo(todosAptosTorre, [act], vigentes);
      return { act, pisosAct, cntTorreAct };
    }).filter(m => m.pisosAct.length > 0);

    const gridColsClass = (matricesData.length === 1 || series.length > 6) ? 'is-single' : '';
    // Ancho mínimo dinámico: permite que en escritorio las celdas se auto-ajusten ocupando el 100% sin scroll,
    // activando desplazamiento horizontal únicamente si hubiese una cantidad inmensa de columnas (>35-40 series)
    const minTablePx = 132 + (series.length * 32);

    return `
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Matrices de Estado por Actividad · ${esc(torreMatriz)}</h3>
            <div style="font-size:12px;color:var(--muted)">Filas = Pisos · Columnas = Serie de Apto. Toca cualquier celda para ver su detalle flotante.</div>
          </div>
          ${torreSelectorHtml}
        </div>

        <!-- Leyenda compacta de íconos y colores -->
        <div class="mx-legend-bar">
          <span class="mx-leg-pill" style="background:var(--ok-bg);color:var(--ok-text)">${matrixIconHtml('Realizado')} Realizado</span>
          <span class="mx-leg-pill" style="background:var(--pend-bg);color:var(--pend-text)">${matrixIconHtml('Pendiente')} Pendiente</span>
          <span class="mx-leg-pill" style="background:var(--venc-bg);color:var(--venc-text)">${matrixIconHtml('Vencido')} Vencido</span>
          <span class="mx-leg-pill" style="background:var(--na-bg);color:var(--na-text)">${matrixIconHtml('N/A')} No aplica</span>
          <span class="mx-leg-pill" style="background:var(--mx-empty-bg);color:var(--muted);border:1px solid var(--border)">${matrixIconHtml('')} Sin revisar</span>
          ${hayCeldasDescartadas ? `<span class="mx-leg-pill mx-leg-disabled">Descartado / No vivienda</span>` : ''}
        </div>

        <div class="act-matrices-grid ${gridColsClass}">
          ${matricesData.map(({ act, pisosAct, cntTorreAct }) => {
            const aplicablesTorre = cntTorreAct.total - cntTorreAct.na;
            return `
              <div class="act-mx-card">
                <div class="act-mx-head">
                  <strong>${esc(act)}</strong>
                  <span>Avance: <b>${cntTorreAct.pct}%</b> <small style="color:var(--muted)">(${cntTorreAct.realizado}/${aplicablesTorre})</small></span>
                </div>
                <div class="table-scroll">
                  <table class="data-table matrix-table act-serie-matrix" style="min-width:${minTablePx}px">
                    <thead>
                      <tr>
                        <th class="mx-th-piso">Piso / Apto</th>
                        ${series.map(s => `<th>${esc(s)}</th>`).join('')}
                        <th class="mx-th-pct">%</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${pisosAct.map(piso => {
                        const aptosP = aptosPorPiso[piso] || [];
                        const cntPiso = Store.calcularConteo(aptosP, [act], vigentes);
                        return `
                          <tr>
                            <td class="mx-piso-col">${esc(piso)}</td>
                            ${series.map(s => {
                              const u = aptoActivoPorPisoSerie[piso + '|' + s];
                              if (!u) {
                                return `<td class="mx-cell-disabled" title="Piso ${esc(piso)} · Serie ${esc(s)}: Descartado / No vivienda"></td>`;
                              }
                              const d = vigentes[u.id + '|' + act];
                              const k = !d ? '' : (Store.isVencido(d) ? 'Vencido' : d.estado);
                              return `
                                <td class="mx-cell" style="${cellStyle(k)}"
                                  data-action="open-matrix-cell" data-apto="${esc(u.id)}" data-act="${esc(act)}"
                                  title="Apto ${esc(u.apto)} · ${esc(act)}: ${esc(k || 'Sin revisar')}">
                                  ${matrixIconHtml(k)}
                                </td>
                              `;
                            }).join('')}
                            <td class="mx-pct-col">${cntPiso.pct}%</td>
                          </tr>
                        `;
                      }).join('')}
                    </tbody>
                  </table>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  /* ==========================================================================
   * VISTA 4: GENERADOR DE INFORME TÉCNICO EN PDF (1 o múltiples torres)
   * ========================================================================== */
  function getActiveReportTowers(proy) {
    if (!proy) return [];
    const torres = Store.getTorres(proy.id);
    if (!torres.length) return [];
    if (torres.length === 1) {
      ui.report.proyectoId = proy.id;
      ui.report.torresSel = [torres[0]];
      return [torres[0]];
    }
    if (ui.report.proyectoId !== proy.id || !Array.isArray(ui.report.torresSel)) {
      const defT = (Store.state.selectedTorre && torres.includes(Store.state.selectedTorre))
        ? Store.state.selectedTorre
        : torres[0];
      ui.report.proyectoId = proy.id;
      ui.report.torresSel = defT ? [defT] : [];
    } else {
      ui.report.torresSel = ui.report.torresSel.filter(t => torres.includes(t));
    }
    return ui.report.torresSel;
  }

  function computeReportOptions(proy, torresActivas) {
    if (!proy) {
      return { torresConInfo: new Set(), pisosConInfo: [], pisosSelValidos: [], actsDisp: [] };
    }
    const listaTorresProy = Store.getTorres(proy.id);
    const { vigentes, porClave } = Store.buildProjectIndex(proy.id);
    const ordenAct = proy.actividades || [];

    const torresConInfo = new Set();
    const pisosSet = new Set();
    const actsPorTorrePiso = {};
    const setTorresSel = new Set(Array.isArray(torresActivas) ? torresActivas : []);

    listaTorresProy.forEach(tName => {
      const pisosTodos = Store.getPisos(proy.id, tName, true);
      pisosTodos.forEach(piso => {
        const aptos = Store.getAptos(proy.id, tName, piso, true);
        aptos.forEach(a => {
          ordenAct.forEach(act => {
            const key = a.id + '|' + act;
            const hasVig = Boolean(vigentes[key]);
            const hadPend = (porClave[key] || []).some(r => r.estado === 'Pendiente');
            if (hasVig || hadPend) {
              torresConInfo.add(tName);
              if (setTorresSel.has(tName)) {
                pisosSet.add(piso);
                const tpKey = tName + '|' + piso;
                if (!actsPorTorrePiso[tpKey]) actsPorTorrePiso[tpKey] = new Set();
                actsPorTorrePiso[tpKey].add(act);
              }
            }
          });
        });
      });
    });

    const pisosConInfo = [...pisosSet].sort(Store.cmpNatural);
    const pisosSelValidos = ui.report.pisosSel.filter(p => pisosConInfo.includes(p));
    const pisosEfectivos = pisosSelValidos.length ? pisosSelValidos : pisosConInfo;

    const dispSet = new Set();
    (torresActivas || []).forEach(tName => {
      pisosEfectivos.forEach(p => {
        const s = actsPorTorrePiso[tName + '|' + p];
        if (s) s.forEach(a => dispSet.add(a));
      });
    });

    const actsDisp = ordenAct.filter(a => dispSet.has(a));
    dispSet.forEach(a => { if (!actsDisp.includes(a)) actsDisp.push(a); });

    return { torresConInfo, pisosConInfo, pisosSelValidos, actsDisp };
  }

  function renderInformeView() {
    const st = Store.state;
    const proy = Store.getProyecto(st.selectedProyectoId);
    if (!proy) return '';

    const torres = Store.getTorres(proy.id);
    const rep = ui.report;
    const torresActivas = getActiveReportTowers(proy);
    const tieneMultiplesTorres = torres.length > 1;

    const { torresConInfo, pisosConInfo, pisosSelValidos, actsDisp } = computeReportOptions(proy, torresActivas);
    rep.pisosSel = pisosSelValidos;
    rep.actsSel = rep.actsSel.filter(a => actsDisp.includes(a));

    const sinDatosSeleccion = !torresActivas.length || pisosConInfo.length === 0;
    const faltaAct = rep.porActividad && rep.actsSel.length === 0;
    const canGenerate = !rep.generating && !sinDatosSeleccion && !faltaAct;
    const canNativeShare = Boolean(navigator.share);

    return `
      <div class="card" style="max-width:680px;margin:0 auto 14px">
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px">
          <div class="rep-head-icon">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M9 15l2 2 4-4"/></svg>
          </div>
          <div>
            <h2 style="margin:0;font-size:18px;color:var(--primary-dark)">Generar Informe PDF</h2>
            <div style="font-size:12.5px;color:var(--muted)">Avance por torre, matriz de estado, historial de pendientes y registro fotográfico</div>
          </div>
        </div>

        ${!tieneMultiplesTorres ? `
          <!-- Proyecto con 1 sola torre: diseño compacto en 2 columnas -->
          <div class="form-grid" style="margin-bottom:12px">
            <div class="rep-step-card">
              <div class="rep-step-title"><span class="rep-step-num">1</span> Proyecto</div>
              <select id="rep-proyecto" ${rep.generating ? 'disabled' : ''}>
                ${st.proyectos.map(p => `<option value="${esc(p.id)}" ${p.id === proy.id ? 'selected' : ''}>${esc(p.nombre)}</option>`).join('')}
              </select>
            </div>
            <div class="rep-step-card">
              <div class="rep-step-title"><span class="rep-step-num">2</span> Torre</div>
              <div style="padding:8.5px 12px;border-radius:var(--radius-sm);border:1px solid var(--border);background:var(--glass-input);font-weight:700;color:var(--text)">
                ${torres.length ? esc(torres[0]) : 'Sin torres registradas'}
              </div>
            </div>
          </div>
        ` : `
          <!-- Proyecto con múltiples torres: permite seleccionar 1, varias o todas -->
          <div class="rep-step-card" style="margin-bottom:12px">
            <div class="rep-step-title"><span class="rep-step-num">1</span> Proyecto</div>
            <select id="rep-proyecto" ${rep.generating ? 'disabled' : ''}>
              ${st.proyectos.map(p => `<option value="${esc(p.id)}" ${p.id === proy.id ? 'selected' : ''}>${esc(p.nombre)}</option>`).join('')}
            </select>
          </div>

          <div class="rep-step-card" style="margin-bottom:12px">
            <div class="rep-step-title"><span class="rep-step-num">2</span> Torres a incluir (${torresActivas.length} de ${torres.length})</div>
            <div class="rep-step-note">Selecciona una, varias o todas las torres. Si eliges más de una, el PDF incluirá un resumen comparativo consolidado y el detalle de cada torre.</div>
            <div class="rep-chips-box">
              ${torres.map(t => {
                const checked = torresActivas.includes(t);
                const conDatos = torresConInfo.has(t);
                return `
                  <label class="rep-chip ${checked ? 'is-checked' : ''}" title="${conDatos ? 'Tiene avances registrados' : 'Aún sin revisiones'}">
                    <input type="checkbox" class="rep-torre-chk" value="${esc(t)}" ${checked ? 'checked' : ''} ${rep.generating ? 'disabled' : ''}>
                    <span>${esc(t)}${!conDatos ? ' (0%)' : ''}</span>
                  </label>
                `;
              }).join('')}
            </div>
            <div class="rep-quick-links">
              <button type="button" class="rep-link-btn" data-action="rep-select-all-torres" ${rep.generating ? 'disabled' : ''}>Marcar todas</button>
              <span>·</span>
              <button type="button" class="rep-link-btn" data-action="rep-clear-torres" ${rep.generating ? 'disabled' : ''}>Quitar marcas</button>
            </div>
          </div>
        `}

        <!-- 3. Pisos -->
        <div class="rep-step-card" style="margin-bottom:12px">
          <div class="rep-step-title"><span class="rep-step-num">3</span> Pisos a detallar</div>
          <div class="rep-step-note">
            Opcional. Si no marcas ninguno se incluyen todos los pisos que ya tienen información${torresActivas.length > 1 ? ' en cada torre seleccionada' : ` (${pisosConInfo.length})`}.
          </div>

          <div class="rep-chips-box">
            ${!torresActivas.length ? `<span class="rep-empty-msg">Selecciona al menos una torre arriba</span>` : (
              !pisosConInfo.length
                ? `<span class="rep-empty-msg">${torresActivas.length > 1 ? 'Las torres seleccionadas aún no tienen información diligenciada' : 'Esta torre aún no tiene información diligenciada'}</span>`
                : pisosConInfo.map(p => {
                    const checked = rep.pisosSel.includes(p);
                    return `
                      <label class="rep-chip ${checked ? 'is-checked' : ''}">
                        <input type="checkbox" class="rep-piso-chk" value="${esc(p)}" ${checked ? 'checked' : ''} ${rep.generating ? 'disabled' : ''}>
                        <span>Piso ${esc(p)}</span>
                      </label>
                    `;
                  }).join('')
            )}
          </div>

          ${pisosConInfo.length > 0 ? `
            <div class="rep-quick-links">
              <button type="button" class="rep-link-btn" data-action="rep-select-all-pisos" ${rep.generating ? 'disabled' : ''}>Marcar todos</button>
              <span>·</span>
              <button type="button" class="rep-link-btn" data-action="rep-clear-pisos" ${rep.generating ? 'disabled' : ''}>Quitar marcas</button>
            </div>
          ` : ''}
        </div>

        <!-- 4. ¿Informe por actividades? -->
        <div class="rep-step-card" style="margin-bottom:14px">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
            <div class="rep-step-title" style="margin-bottom:0"><span class="rep-step-num">4</span> ¿Informe por actividades?</div>
            <label class="rep-switch" title="Filtrar informe por actividades">
              <input type="checkbox" id="rep-por-act" ${rep.porActividad ? 'checked' : ''} ${rep.generating ? 'disabled' : ''}>
              <span class="rep-switch-track"></span>
            </label>
          </div>
          <div class="rep-step-note">
            ${rep.porActividad
              ? 'Marca una o varias actividades a incluir en el informe.'
              : 'Actívalo si deseas generar el informe únicamente para ciertas actividades.'}
          </div>

          ${rep.porActividad ? `
            <div class="rep-acts-box">
              ${!actsDisp.length
                ? `<span class="rep-empty-msg">No hay actividades diligenciadas en los pisos seleccionados</span>`
                : actsDisp.map(a => {
                    const chk = rep.actsSel.includes(a);
                    return `
                      <label class="rep-act-row ${chk ? 'is-checked' : ''}">
                        <input type="checkbox" class="rep-act-chk" value="${esc(a)}" ${chk ? 'checked' : ''} ${rep.generating ? 'disabled' : ''}>
                        <span>${esc(a)}</span>
                      </label>
                    `;
                  }).join('')
              }
            </div>
            ${actsDisp.length > 0 ? `
              <div class="rep-quick-links">
                <button type="button" class="rep-link-btn" data-action="rep-select-all-acts" ${rep.generating ? 'disabled' : ''}>Marcar todas</button>
                <span>·</span>
                <button type="button" class="rep-link-btn" data-action="rep-clear-acts" ${rep.generating ? 'disabled' : ''}>Quitar marcas</button>
              </div>
            ` : ''}
          ` : ''}
        </div>

        <!-- Botón Principal -->
        <button type="button" class="btn btn-primary" style="width:100%;padding:12px 16px;font-size:14.5px"
          data-action="generate-pdf-report" ${!canGenerate ? 'disabled' : ''}>
          ${rep.generating
            ? `<span class="rep-spinner"></span> Generando informe PDF... (puede tardar si hay muchas fotos)`
            : '📄 Generar informe PDF'}
        </button>

        ${rep.error ? `
          <div class="rep-result-box is-err">
            <strong>No se pudo generar el informe:</strong> ${esc(rep.error)}
          </div>
        ` : ''}

        ${rep.result ? `
          <div class="rep-result-box is-ok">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:8px">
              <strong>✓ Informe PDF listo (${esc(rep.result.generatedAt)})</strong>
              <span style="font-size:11.5px;color:var(--muted)">${esc(rep.result.resumen)}</span>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:8px">
              ${rep.result.blobUrl ? `
                <a class="btn btn-primary btn-sm" style="text-decoration:none" href="${esc(rep.result.blobUrl)}" download="${esc(rep.result.fileName || 'Informe_Obra.pdf')}">
                  📥 Descargar PDF
                </a>
                <a class="btn btn-sm" style="text-decoration:none" href="${esc(rep.result.blobUrl)}" target="_blank" rel="noopener">
                  👁️ Abrir PDF
                </a>
              ` : `
                <a class="btn btn-primary btn-sm" style="text-decoration:none" href="${esc(rep.result.downloadUrl || rep.result.url)}" target="_blank" rel="noopener">
                  📥 Descargar / Abrir PDF
                </a>
              `}
              <button type="button" class="btn btn-sm" data-action="share-pdf-report">
                ${canNativeShare ? '📤 Compartir (WhatsApp / Correo)' : '📲 Enviar por WhatsApp'}
              </button>
              ${rep.result.url ? `
                <a class="btn btn-sm" style="text-decoration:none" href="${esc(rep.result.url)}" target="_blank" rel="noopener">
                  ☁️ Ver copia en Drive
                </a>
              ` : ''}
            </div>
            ${rep.result.avisos && rep.result.avisos.length ? `
              <ul style="margin:8px 0 0 18px;padding:0;font-size:12px;color:var(--pend-text)">
                ${rep.result.avisos.map(av => `<li>${esc(av)}</li>`).join('')}
              </ul>
            ` : ''}
          </div>
        ` : ''}
      </div>
    `;
  }

  function base64ToPdfBlob(b64) {
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new Blob([bytes], { type: 'application/pdf' });
  }

  async function triggerGeneratePdf() {
    const st = Store.state;
    const proy = Store.getProyecto(st.selectedProyectoId);
    const rep = ui.report;
    const torresEnviar = getActiveReportTowers(proy);
    if (!proy || !torresEnviar.length || rep.generating) return;

    rep.generating = true;
    rep.error = '';
    renderMain();

    try {
      // Si el usuario tiene calificaciones o fotos recién tomadas en cola, sincronizarlas primero
      if (st.editMode && st.pendingQueue.length > 0) {
        await Store.flushQueue();
      }

      const pisosEnviar = rep.pisosSel.slice();
      const actsEnviar = rep.porActividad ? rep.actsSel.slice() : [];

      const res = await Api.generatePdfReport({
        proyecto: proy.nombre,
        torres: torresEnviar,
        torre: torresEnviar[0] || '',
        pisos: pisosEnviar,
        actividades: actsEnviar
      });

      const data = (res && res.data) ? res.data : res;
      if (rep.result && rep.result.blobUrl) {
        try { URL.revokeObjectURL(rep.result.blobUrl); } catch (e) {}
      }

      let blobUrl = '';
      let pdfFile = null;
      const torresLabel = torresEnviar.join(', ');
      const fileName = (data && data.fileName) || `Informe_${proy.nombre}_${torresEnviar.join('-')}.pdf`;
      if (data && data.base64Pdf) {
        try {
          const blob = base64ToPdfBlob(data.base64Pdf);
          blobUrl = URL.createObjectURL(blob);
          if (typeof File === 'function') {
            pdfFile = new File([blob], fileName, { type: 'application/pdf' });
          }
        } catch (e) {}
      }

      const now = new Date();
      const pad = n => String(n).padStart(2, '0');
      const horaTxt = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
      const pisosTxt = pisosEnviar.length ? `Pisos: ${pisosEnviar.join(', ')}` : 'Todos los pisos con datos';
      const actsTxt = actsEnviar.length ? `${actsEnviar.length} act.` : 'Todas las act.';

      rep.result = {
        url: (data && data.url) || '',
        downloadUrl: (data && data.downloadUrl) || '',
        fileName,
        blobUrl,
        pdfFile,
        avisos: (data && data.avisos) || [],
        generatedAt: horaTxt,
        resumen: `${proy.nombre} · ${torresLabel} · ${pisosTxt} · ${actsTxt}`
      };
      showToast('Informe PDF generado con éxito.');
    } catch (err) {
      rep.error = err.message || 'Ocurrió un error al generar el PDF.';
    } finally {
      rep.generating = false;
      renderMain();
    }
  }

  async function shareGeneratedPdf() {
    const r = ui.report && ui.report.result;
    if (!r) return;
    const title = r.fileName || 'Informe de Avance de Obra';
    const text = `Informe de avance de obra (${r.resumen})`;

    // 1. Intentar compartir el archivo PDF nativamente (Android / iOS hacia WhatsApp, Correo, Telegram...)
    if (navigator.share && r.pdfFile && (!navigator.canShare || navigator.canShare({ files: [r.pdfFile] }))) {
      try {
        await navigator.share({
          title,
          text,
          files: [r.pdfFile]
        });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }

    // 2. Respaldo: compartir enlace directo de Google Drive nativamente o abrir WhatsApp con el enlace
    if (navigator.share && r.url) {
      try {
        await navigator.share({ title, text, url: r.url });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }

    if (r.url) {
      const waMsg = encodeURIComponent(`${text}: ${r.url}`);
      window.open(`https://wa.me/?text=${waMsg}`, '_blank', 'noopener');
    }
  }

  /* ==========================================================================
   * VISTA CONFIGURACIÓN (Accesible desde el ícono ⚙️ de la barra superior)
   * ========================================================================== */
  function renderConfigView() {
    const st = Store.state;
    const configTopHeader = `
      <div class="card" style="padding:10px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px">
        <div style="display:flex;align-items:center;gap:8px">
          <strong style="font-size:15.5px;color:var(--primary-dark)">⚙️ Configuración del Sistema</strong>
        </div>
        <button type="button" class="btn btn-sm" data-action="toggle-config-view">← Volver</button>
      </div>
    `;

    if (!st.editMode) {
      return `
        ${configTopHeader}
        <div class="card empty-state">
          <h3 style="margin-top:0;color:var(--primary-dark)">Configuración protegida por contraseña</h3>
          <p>En modo lectura puedes consultar recorridos, pendientes, estadísticas y generar informes PDF de todos los proyectos.<br>Para crear proyectos, agregar torres o asignar contratistas, ingresa la contraseña de edición.</p>
          <div style="display:flex;gap:8px;justify-content:center;margin-top:12px">
            <button class="btn btn-primary" data-action="open-login-modal">Ingresar contraseña de edición</button>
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
      { id: 'seguridad', label: 'Contraseña de Edición' }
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
      ${configTopHeader}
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
            <div style="background:var(--glass-sub);padding:10px 12px;border-radius:12px;border:1px solid var(--border);margin-bottom:10px">
              <div style="font-size:12px;font-weight:700;color:var(--primary-dark);margin-bottom:8px">Marca los apartamentos del Piso 1 que SÍ entran a revisión:</div>
              <div style="display:flex;flex-wrap:wrap;gap:10px">
                ${piso1Candidates.map(ap => {
                  const isAct = d.aptosPiso1Activos.includes(ap);
                  return `
                    <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;background:${isAct ? 'var(--primary-soft)' : 'var(--glass-input)'};color:var(--text);padding:5px 11px;border-radius:8px;border:1px solid ${isAct ? 'var(--primary)' : 'var(--border)'}">
                      <input type="checkbox" class="np-piso1-check" value="${esc(ap)}" ${isAct ? 'checked' : ''}>
                      Apto ${esc(ap)}
                    </label>
                  `;
                }).join('')}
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
                <div style="background:var(--glass-input);padding:9px 11px;border-radius:12px;border:1px solid var(--border)">
                  <div style="font-size:11.5px;font-weight:700;color:var(--primary-dark);margin-bottom:7px">Aptos activos en Piso 1 de ${esc(tItem.nombre || 'Torre ' + (idx + 1))}:</div>
                  <div style="display:flex;flex-wrap:wrap;gap:8px">
                    ${p1List.map(ap => {
                      const isAct = (tItem.aptosPiso1Activos || []).includes(ap);
                      return `
                        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;background:${isAct ? 'var(--primary-soft)' : 'var(--glass-sub)'};color:var(--text);padding:5px 10px;border-radius:8px;border:1px solid ${isAct ? 'var(--primary)' : 'var(--border)'}">
                          <input type="checkbox" class="npt-piso1-check" data-idx="${idx}" value="${esc(ap)}" ${isAct ? 'checked' : ''}>
                          Apto ${esc(ap)}
                        </label>
                      `;
                    }).join('')}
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
            <div style="background:var(--glass-sub);padding:10px 12px;border-radius:12px;border:1px solid var(--border);margin-bottom:10px">
              <div style="font-size:12px;font-weight:700;color:var(--primary-dark);margin-bottom:8px">Marca los apartamentos del Piso 1 que SÍ son vivienda:</div>
              <div style="display:flex;flex-wrap:wrap;gap:10px">
                ${piso1Candidates.map(ap => {
                  const isAct = d.aptosPiso1Activos.includes(ap);
                  return `
                    <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;background:${isAct ? 'var(--primary-soft)' : 'var(--glass-input)'};color:var(--text);padding:5px 11px;border-radius:8px;border:1px solid ${isAct ? 'var(--primary)' : 'var(--border)'}">
                      <input type="checkbox" class="at-piso1-check" value="${esc(ap)}" ${isAct ? 'checked' : ''}>
                      Apto ${esc(ap)}
                    </label>
                  `;
                }).join('')}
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
            <div style="padding:8px 10px;border:1px solid var(--border);border-radius:12px;margin-bottom:8px;background:var(--glass-sub)">
              <div style="font-weight:700;font-size:12.5px;margin-bottom:6px">Piso ${esc(piso)}</div>
              <div style="display:flex;flex-wrap:wrap;gap:10px">
                ${aptosDeP.map(u => `
                  <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;padding:4px 9px;border-radius:8px;border:1px solid var(--border);background:${u.activo ? 'var(--ok-bg)' : 'var(--na-bg)'}">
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
    return `
      <div class="card">
        <h3 class="card-title" style="margin-bottom:6px">Cambiar Contraseña de Edición</h3>
        <p style="font-size:12.5px;color:var(--muted);margin:0 0 12px">
          Para evitar que usuarios con permiso de recorrido cambien la clave, esta operación exige tu <b>Contraseña Maestra de Administrador</b> (configurable también desde el menú <i>Recorrido de Obra</i> en tu Google Sheet).
        </p>
        <div class="form-grid">
          <div class="field-group">
            <label>Contraseña Maestra (Administrador) *</label>
            <input type="password" id="pwd-master" placeholder="Clave maestra de autorización">
          </div>
          <div class="field-group">
            <label>Nueva Contraseña de Edición *</label>
            <input type="password" id="pwd-new" placeholder="Mínimo 4 caracteres">
          </div>
          <div class="field-group">
            <label>Confirmar Nueva Contraseña *</label>
            <input type="password" id="pwd-confirm" placeholder="Repite la nueva clave">
          </div>
        </div>
        <button class="btn btn-primary" data-action="submit-change-pwd">Autorizar y Actualizar Contraseña</button>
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

  function openMatrixCellModal(aptoId, actividad) {
    const st = Store.state;
    const aptoObj = st.unidades.find(u => u.id === aptoId);
    if (!aptoObj) return;
    const proy = Store.getProyecto(aptoObj.proyectoId);
    const { vigentes, porClave } = Store.buildProjectIndex(aptoObj.proyectoId);
    const key = aptoId + '|' + actividad;
    const vig = vigentes[key] || null;
    const regs = porClave[key] || [];
    const hist = Store.analizarHistorialClave(regs);
    const contratistasAsig = proy ? Store.getContratistasActividad(proy, aptoObj.torre, actividad) : [];

    const venc = vig ? Store.isVencido(vig) : false;
    const atraso = venc ? Store.diasAtraso(vig) : 0;
    const estadoClave = !vig ? 'Sin' : (venc ? 'Vencido' : (vig.estado === 'N/A' ? 'NA' : vig.estado));
    const estadoTexto = !vig
      ? 'Sin revisar'
      : (venc ? `Vencido (${atraso} d de atraso)` : vig.estado);
    const contrMostrar = (vig && vig.contratista)
      ? vig.contratista
      : (contratistasAsig.length ? contratistasAsig.join(', ') : 'Sin asignar');

    const historialPrevio = (hist && hist.registros.length > 1)
      ? hist.registros.slice(0, hist.registros.length - 1).reverse()
      : [];

    document.getElementById('modal-root').innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal-card" style="max-width:520px">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:12px">
            <div>
              <div style="font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.4px;color:var(--muted)">
                ${esc(aptoObj.proyecto)} · ${esc(aptoObj.torre)} · Piso ${esc(aptoObj.piso)}
              </div>
              <h3 style="margin:2px 0 0;color:var(--primary-dark);font-size:17px">
                Apto ${esc(aptoObj.apto)} · ${esc(actividad)}
              </h3>
            </div>
            <button type="button" class="btn btn-sm" data-action="close-modal">✕ Cerrar</button>
          </div>

          <!-- Tarjeta de Estado Vigente -->
          <div style="border:1px solid var(--border);border-radius:14px;padding:12px;background:var(--glass-sub);margin-bottom:12px">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px">
              <span class="st-pill ${estadoClave}" style="font-size:12.5px;padding:4px 11px">${esc(estadoTexto)}</span>
              ${vig ? `<span style="font-size:12px;color:var(--muted)">Últ. revisión: <b>${esc(formatDisplayDate(vig.fechaHora, true))}</b></span>` : ''}
            </div>

            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:6px 12px;font-size:12.5px;color:var(--text)">
              <div><span style="color:var(--muted)">Contratista:</span> <b>${esc(contrMostrar)}</b></div>
              ${vig ? `<div><span style="color:var(--muted)">Inspector:</span> <b>${esc(vig.inspector || '—')}</b></div>` : ''}
              ${vig && vig.fechaCompromiso ? `<div><span style="color:var(--muted)">Compromiso:</span> <b>${esc(formatDisplayDate(vig.fechaCompromiso))}</b></div>` : ''}
              ${hist && hist.diasAbierto !== null && vig && vig.estado === 'Pendiente' ? `<div><span style="color:var(--muted)">Tiempo abierto:</span> <b>${hist.diasAbierto} día(s)</b></div>` : ''}
            </div>

            ${vig ? (
              vig.comentario
                ? `<div class="comment-bubble" style="margin-top:9px">${esc(vig.comentario).replace(/\n/g, '<br>')}</div>`
                : `<div style="margin-top:8px;font-size:12px;color:var(--muted);font-style:italic">Sin comentario registrado.</div>`
            ) : `
              <div style="margin-top:8px;font-size:12.5px;color:var(--muted)">
                Esta actividad aún no ha sido calificada en el Apto ${esc(aptoObj.apto)}.
              </div>
            `}

            ${vig && vig.fotos && vig.fotos.length ? renderPhotoThumbs(vig.fotos, false) : ''}
          </div>

          ${historialPrevio.length ? `
            <div style="margin-bottom:12px">
              <div style="font-size:11.5px;font-weight:700;text-transform:uppercase;color:var(--muted);margin-bottom:6px">
                Historial anterior (${historialPrevio.length})
              </div>
              <div style="display:flex;flex-direction:column;gap:7px;max-height:210px;overflow-y:auto;padding-right:2px">
                ${historialPrevio.map(r => {
                  const k = r.estado === 'N/A' ? 'NA' : (r.estado === 'Sin revisar' ? 'Sin' : r.estado);
                  const lbl = k === 'NA' ? 'N/A' : (k === 'Sin' ? 'Desmarcado (Sin revisar)' : k);
                  return `
                    <div style="border:1px solid var(--border);border-radius:11px;padding:8px 10px;background:var(--glass-input);font-size:12px">
                      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px">
                        <div>
                          <span class="st-pill ${k}">${esc(lbl)}</span>
                          ${r.notaCiclo ? `<span style="color:var(--ok-text);margin-left:5px;font-weight:600">· ${esc(r.notaCiclo)}</span>` : ''}
                        </div>
                        <span style="color:var(--muted)">${esc(formatDisplayDate(r.fechaHora, true))}</span>
                      </div>
                      <div style="color:var(--muted);margin-top:3px">
                        Inspector: <b>${esc(r.inspector || '—')}</b>${r.contratista ? ` · Contratista: <b>${esc(r.contratista)}</b>` : ''}
                      </div>
                      ${r.comentario ? `<div style="margin-top:4px;color:var(--text)">${esc(r.comentario).replace(/\n/g, '<br>')}</div>` : ''}
                      ${renderPhotoThumbs(r.fotos, false)}
                    </div>
                  `;
                }).join('')}
              </div>
            </div>
          ` : ''}

          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
            <button type="button" class="btn btn-sm" data-action="jump-from-modal-to-apto"
              data-torre="${esc(aptoObj.torre)}" data-piso="${esc(aptoObj.piso)}" data-apto="${esc(aptoObj.id)}">
              Ir al apto en Recorrido →
            </button>
            <button type="button" class="btn btn-primary" data-action="close-modal">Volver a la matriz</button>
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
                const k = (vigente && Store.isVencido(r))
                  ? 'Vencido'
                  : (r.estado === 'N/A' ? 'NA' : (r.estado === 'Sin revisar' ? 'Sin' : r.estado));
                const labelK = k === 'NA' ? 'N/A' : (k === 'Sin' ? 'Desmarcado (Sin revisar)' : k);
                return `
                  <div style="border:1px solid var(--border);border-radius:12px;padding:10px;background:${vigente ? 'var(--primary-soft)' : 'var(--glass-sub)'}">
                    <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px">
                      <div>
                        <span class="st-pill ${k}">${esc(labelK)}</span>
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

  function openActivityDrawer(act, targetState, opts) {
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

    const tState = targetState || 'Pendiente';
    const sameExistingState = Boolean(vig && vig.estado === tState);

    ui.openDrawerAct = act;
    ui.drawerTargetState = tState;
    ui.drawerDraft = {
      editingRecordId: (opts && opts.editingRecordId) || (sameExistingState && vig && vig.id ? vig.id : ''),
      editingBaseState: (opts && opts.editingBaseState) || (sameExistingState ? tState : ''),
      comentario: sameExistingState ? (vig.comentario || '') : '',
      contratista: selContr,
      contratistaCustom: customContr,
      fechaCompromiso: (vig && vig.fechaCompromiso) || defaultCommitmentDate(7),
      fotos: (sameExistingState && Array.isArray(vig.fotos)) ? vig.fotos.map(f => Object.assign({}, f)) : [],
      uploadingPhoto: false,
      uploadProgressText: ''
    };
    if (!opts || !opts.skipRender) {
      renderMain();
    }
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

  function openInstallPwaGuideModal() {
    document.getElementById('modal-root').innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal-card" style="max-width:420px">
          <div style="display:flex;align-items:center;gap:12px;margin-bottom:10px">
            <img src="icons/icon-192.png" alt="Ícono Recorrido de Obra" style="width:48px;height:48px;border-radius:12px;flex:none">
            <div>
              <h3 style="margin:0;color:var(--primary-dark)">Instalar en tu celular</h3>
              <div style="font-size:12px;color:var(--muted)">Acceso directo en pantalla de inicio</div>
            </div>
          </div>
          <div style="font-size:13px;line-height:1.5;background:var(--glass-sub);border:1px solid var(--border);border-radius:12px;padding:12px;margin-bottom:14px">
            <b>En iPhone / iPad (Safari):</b><br>
            1. Toca el botón <b>Compartir</b> (cuadro con flecha hacia arriba ⬆️ en la barra inferior).<br>
            2. Desliza hacia abajo y selecciona <b>«Agregar a pantalla de inicio»</b>.<br>
            3. Toca <b>Agregar</b> arriba a la derecha.
          </div>
          <div style="display:flex;justify-content:flex-end">
            <button type="button" class="btn btn-primary" data-action="close-modal">Entendido</button>
          </div>
        </div>
      </div>
    `;
  }

  // Delegación global de clics
  document.addEventListener('click', async e => {
    if (e.target && e.target.id === 'modal-bg') {
      closeModal();
      return;
    }
    if (e.target && e.target.id === 'lightbox-bg') {
      ui.lightbox = null;
      renderLightbox();
      return;
    }

    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    try {
      switch (action) {
        case 'toggle-theme':
          toggleTheme();
          break;

        case 'toggle-config-view': {
          if (Store.state.activeTab === 'config') {
            const backTab = TAB_ORDER.includes(ui.prevMainTab) ? ui.prevMainTab : 'recorrido';
            switchTabWithAnim(backTab, -1);
          } else {
            ui.prevMainTab = Store.state.activeTab;
            switchTabWithAnim('config', 1);
          }
          break;
        }

        case 'rep-select-all-torres': {
          const proy = Store.getProyecto(Store.state.selectedProyectoId);
          if (proy) {
            ui.report.proyectoId = proy.id;
            ui.report.torresSel = Store.getTorres(proy.id);
            ui.report.error = '';
            renderMain();
          }
          break;
        }

        case 'rep-clear-torres': {
          const proy = Store.getProyecto(Store.state.selectedProyectoId);
          if (proy) {
            ui.report.proyectoId = proy.id;
            ui.report.torresSel = [];
            ui.report.pisosSel = [];
            ui.report.actsSel = [];
            ui.report.error = '';
            renderMain();
          }
          break;
        }

        case 'rep-select-all-pisos': {
          const proy = Store.getProyecto(Store.state.selectedProyectoId);
          const { pisosConInfo } = computeReportOptions(proy, getActiveReportTowers(proy));
          ui.report.pisosSel = pisosConInfo.slice();
          renderMain();
          break;
        }

        case 'rep-clear-pisos':
          ui.report.pisosSel = [];
          renderMain();
          break;

        case 'rep-select-all-acts': {
          const proy = Store.getProyecto(Store.state.selectedProyectoId);
          const { actsDisp } = computeReportOptions(proy, getActiveReportTowers(proy));
          ui.report.actsSel = actsDisp.slice();
          renderMain();
          break;
        }

        case 'rep-clear-acts':
          ui.report.actsSel = [];
          renderMain();
          break;

        case 'generate-pdf-report':
          await triggerGeneratePdf();
          break;

        case 'share-pdf-report':
          await shareGeneratedPdf();
          break;

        case 'install-pwa': {
          if (deferredInstallPrompt) {
            deferredInstallPrompt.prompt();
            const choice = await deferredInstallPrompt.userChoice.catch(() => null);
            if (choice && choice.outcome === 'accepted') {
              deferredInstallPrompt = null;
              showToast('Instalando Recorrido de Obra en tu dispositivo...');
            }
            renderTopbar();
          } else {
            openInstallPwaGuideModal();
          }
          break;
        }

        case 'set-stats-chart-mode': {
          const nextMode = btn.dataset.mode === 'acumulado' ? 'acumulado' : 'ritmo';
          if (ui.statsChartMode !== nextMode) {
            ui.statsChartMode = nextMode;
            renderMain();
          }
          break;
        }

        case 'switch-tab': {
          const curIdx = TAB_ORDER.indexOf(Store.state.activeTab);
          const nextIdx = TAB_ORDER.indexOf(btn.dataset.tab);
          const dir = curIdx < 0 ? -1 : (nextIdx - curIdx);
          switchTabWithAnim(btn.dataset.tab, dir);
          break;
        }

        case 'toggle-floor-grid':
          ui.floorGridOpen = !ui.floorGridOpen;
          renderMain();
          break;

        case 'toggle-apto-grid':
          ui.aptoGridOpen = !ui.aptoGridOpen;
          try { localStorage.setItem('ro_apto_grid_open', ui.aptoGridOpen ? '1' : '0'); } catch (e) {}
          renderMain();
          break;

        case 'toggle-act-focus':
          ui.actFocusOpen = !ui.actFocusOpen;
          renderMain();
          break;

        case 'focus-all-acts':
          ui.focusedActivities = [];
          ui.selectedActs.clear();
          renderMain();
          break;

        case 'toggle-focus-act': {
          const targetAct = btn.dataset.act;
          const proy = Store.getProyecto(Store.state.selectedProyectoId);
          const allActs = (proy && proy.actividades) || [];
          // Limpiar nombres que no pertenezcan al proyecto actual
          let current = ui.focusedActivities.filter(a => allActs.includes(a));
          if (!current.length) {
            // Estaba en "Todas": con 1 toque aisla únicamente esta actividad
            current = [targetAct];
          } else if (current.includes(targetAct)) {
            current = current.filter(a => a !== targetAct);
          } else {
            current.push(targetAct);
            if (current.length >= allActs.length) current = [];
          }
          ui.focusedActivities = current;
          ui.selectedActs.clear();
          renderMain();
          break;
        }

        case 'open-lightbox': {
          if (e.target.closest('.thumb-del') || e.target.closest('.thumb-edit')) return;
          const list = photoGroups[btn.dataset.gid];
          if (list && list.length) {
            ui.lightbox = { list, index: Number(btn.dataset.idx) || 0 };
            renderLightbox();
          }
          break;
        }

        case 'toggle-finding-chip': {
          const phrase = btn.dataset.text || '';
          if (!phrase) return;
          const ta = document.getElementById('drawer-comentario');
          const curVal = ta ? ta.value : (ui.drawerDraft.comentario || '');
          const lines = curVal
            .split('\n')
            .map(s => s.trim())
            .filter(Boolean);
          const idxExist = lines.findIndex(l => l.replace(/^[•\-]\s*/, '').toLowerCase() === phrase.toLowerCase());
          if (idxExist >= 0) {
            lines.splice(idxExist, 1);
          } else {
            lines.push('• ' + phrase);
          }
          ui.drawerDraft.comentario = lines.join('\n');
          const fcEl = document.getElementById('drawer-compromiso');
          if (fcEl) ui.drawerDraft.fechaCompromiso = fcEl.value;
          renderMain();
          break;
        }

        case 'toggle-voice':
          toggleVoiceDictation(btn.dataset.target || 'drawer-comentario');
          break;

        case 'annotate-drawer-photo':
          e.stopPropagation();
          openPhotoAnnotator(Number(btn.dataset.idx));
          break;

        case 'ann-tool':
          if (ui.annotator) {
            ui.annotator.tool = btn.dataset.tool;
            renderAnnotatorModal();
          }
          break;

        case 'ann-color':
          if (ui.annotator) {
            ui.annotator.color = btn.dataset.color;
            renderAnnotatorModal();
          }
          break;

        case 'ann-undo':
          if (ui.annotator && ui.annotator.strokes.length) {
            ui.annotator.strokes.pop();
            redrawAnnotatorCanvas();
          }
          break;

        case 'ann-clear':
          if (ui.annotator) {
            ui.annotator.strokes = [];
            redrawAnnotatorCanvas();
          }
          break;

        case 'ann-cancel':
          closePhotoAnnotator();
          break;

        case 'ann-save':
          await saveAnnotatedPhoto();
          break;

        case 'close-lightbox':
          ui.lightbox = null;
          renderLightbox();
          break;

        case 'lb-prev':
          if (ui.lightbox && ui.lightbox.index > 0) {
            ui.lightbox.index--;
            renderLightbox();
          }
          break;

        case 'lb-next':
          if (ui.lightbox && ui.lightbox.index < ui.lightbox.list.length - 1) {
            ui.lightbox.index++;
            renderLightbox();
          }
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

        case 'close-modal':
          closeModal();
          break;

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
          if (!btn.dataset.piso) return;
          ui.floorGridOpen = false;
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

          ui.openDrawerAct = '';

          // Si ya tenía ese mismo estado activo, deseleccionar volviendo a "Sin revisar"
          if (vig && vig.estado === nuevoEstado) {
            Store.clearActivityReviews(st.selectedAptoId, [act]);
            showToast(`${act}: Deseleccionado (Sin revisar)`);
            break;
          }

          const contr = resolveDefaultContractorFor(proy, st.selectedTorre, act, vig);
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

        case 'toggle-pendiente-btn': {
          const act = btn.dataset.act;
          const st = Store.state;
          const proy = Store.getProyecto(st.selectedProyectoId);
          const { vigentes } = Store.buildProjectIndex(proy.id);
          const vig = vigentes[st.selectedAptoId + '|' + act];

          // 1. Si ya estaba en Pendiente, tocar de nuevo la deselecciona volviendo a "Sin revisar"
          if (vig && vig.estado === 'Pendiente') {
            ui.openDrawerAct = '';
            Store.clearActivityReviews(st.selectedAptoId, [act]);
            showToast(`${act}: Deseleccionado (Sin revisar)`);
            break;
          }

          // 2. Estaba sin revisar o en otro estado (ej. clic accidental en Realizado o N/A):
          //    Guarda de inmediato con un único ID_Registro que el formulario reutilizará al agregar nota/foto (evita doble Pendiente en historial).
          const contr = resolveDefaultContractorFor(proy, st.selectedTorre, act, vig);
          const comp = defaultCommitmentDate(7);
          const recId = 'REV_' + Date.now() + '_0_' + Math.random().toString(36).substring(2, 6).toUpperCase();
          openActivityDrawer(act, 'Pendiente', {
            skipRender: true,
            editingRecordId: recId,
            editingBaseState: 'Pendiente'
          });
          ui.drawerDraft.fechaCompromiso = comp;
          Store.enqueueReviews([{
            id: recId,
            aptoId: st.selectedAptoId,
            actividad: act,
            estado: 'Pendiente',
            contratista: contr,
            comentario: '',
            fechaCompromiso: comp,
            fotos: []
          }]);
          showToast(`${act}: Pendiente (agrega detalle o foto si deseas)`);
          break;
        }

        case 'open-drawer':
          if (ui.openDrawerAct === btn.dataset.act) {
            ui.openDrawerAct = '';
            renderMain();
          } else {
            openActivityDrawer(btn.dataset.act, btn.dataset.estado);
          }
          break;

        case 'close-drawer':
          ui.openDrawerAct = '';
          renderMain();
          break;

        case 'trigger-camera':
        case 'trigger-gallery': {
          if (ui.drawerDraft.uploadingPhoto) break;
          // Preservar texto o fecha escritos hasta el momento
          const comEl = document.getElementById('drawer-comentario');
          if (comEl) ui.drawerDraft.comentario = comEl.value;
          const fcEl = document.getElementById('drawer-compromiso');
          if (fcEl) ui.drawerDraft.fechaCompromiso = fcEl.value;

          const inp = getPersistentPhotoInput(action === 'trigger-camera' ? 'camera' : 'gallery');
          inp.value = '';
          inp.click();
          break;
        }

        case 'remove-drawer-photo': {
          e.stopPropagation();
          const idx = Number(btn.dataset.idx);
          const removed = ui.drawerDraft.fotos.splice(idx, 1)[0];
          if (removed && String(removed.id || '').startsWith('OFFLINE_IMG_')) {
            Api.deleteOfflinePhotoRecord(removed.id);
          }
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

          const cleanFotos = ui.drawerDraft.fotos.map(f => {
            const copy = Object.assign({}, f);
            delete copy._localDataUrl;
            delete copy._originalDataUrl;
            return copy;
          });

          const reuseId = (ui.drawerDraft.editingRecordId && ui.drawerTargetState === ui.drawerDraft.editingBaseState)
            ? ui.drawerDraft.editingRecordId
            : '';

          Store.enqueueReviews([{
            id: reuseId || undefined,
            aptoId: st.selectedAptoId,
            actividad: act,
            estado: ui.drawerTargetState,
            contratista: contratistaFinal,
            fechaCompromiso: ui.drawerTargetState === 'Pendiente' && fcEl ? fcEl.value : '',
            comentario: comEl ? comEl.value.trim() : '',
            fotos: cleanFotos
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
          getVisibleActivities(proy).forEach(a => {
            if (!vigentes[st.selectedAptoId + '|' + a]) ui.selectedActs.add(a);
          });
          renderMain();
          break;
        }

        case 'select-all-acts': {
          const proy = Store.getProyecto(Store.state.selectedProyectoId);
          getVisibleActivities(proy).forEach(a => ui.selectedActs.add(a));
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

        case 'batch-clear-state': {
          const st = Store.state;
          const list = [...ui.selectedActs];
          if (!list.length) break;
          Store.clearActivityReviews(st.selectedAptoId, list);
          ui.selectedActs.clear();
          showToast(`${list.length} actividad(es) desmarcada(s).`);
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

        case 'open-matrix-cell':
          openMatrixCellModal(btn.dataset.apto, btn.dataset.act);
          break;

        case 'jump-from-modal-to-apto':
          closeModal();
          Store.setSelection({
            activeTab: 'recorrido',
            torre: btn.dataset.torre,
            piso: btn.dataset.piso,
            aptoId: btn.dataset.apto
          });
          window.scrollTo({ top: 0, behavior: 'smooth' });
          break;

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
          ui.prevMainTab = Store.state.activeTab !== 'config' ? Store.state.activeTab : ui.prevMainTab;
          ui.configSubTab = 'torres';
          switchTabWithAnim('config', 1);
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
          const master = (document.getElementById('pwd-master') || {}).value || '';
          const nw = (document.getElementById('pwd-new') || {}).value || '';
          const conf = (document.getElementById('pwd-confirm') || {}).value || '';
          if (!master) {
            alert('Ingresa la Contraseña Maestra de Administrador para autorizar el cambio.');
            return;
          }
          if (nw.length < 4) {
            alert('La nueva contraseña de edición debe tener mínimo 4 caracteres.');
            return;
          }
          if (nw !== conf) {
            alert('La confirmación de la nueva contraseña no coincide.');
            return;
          }
          btn.disabled = true;
          const res = await Api.changePassword(master, nw, Store.state.inspector);
          if (res.token) Api.saveAuth(res.token, Store.state.inspector);
          document.getElementById('pwd-master').value = '';
          document.getElementById('pwd-new').value = '';
          document.getElementById('pwd-confirm').value = '';
          btn.disabled = false;
          showToast('Contraseña de edición actualizada con éxito.');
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
        t.id === 'rep-proyecto' || t.id === 'at-proyecto' || t.id === 'asig-proyecto' || t.id === 'uni-proyecto') {
      ui.openDrawerAct = '';
      ui.addTowerDraft.nombre = '';
      if (t.id === 'rep-proyecto') {
        ui.report.proyectoId = t.value;
        ui.report.torresSel = null;
        ui.report.pisosSel = [];
        ui.report.actsSel = [];
        ui.report.error = '';
      }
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

    if ((t.id === 'ro-persistent-camera' || t.id === 'ro-persistent-gallery' ||
         t.id === 'drawer-camera-input' || t.id === 'drawer-gallery-input') && t.files && t.files.length) {
      if (!ui.openDrawerAct) {
        t.value = '';
        return;
      }
      const files = [...t.files];
      t.value = '';
      const maxAllowed = (window.APP_CONFIG && window.APP_CONFIG.MAX_PHOTOS_PER_REVIEW) || 20;
      const availableSlots = maxAllowed - ui.drawerDraft.fotos.length;
      if (availableSlots <= 0) {
        alert('Alcanzaste el límite de ' + maxAllowed + ' fotos en este registro.');
        return;
      }
      const toUpload = files.slice(0, availableSlots);

      // Conservar textos actuales antes de re-renderizar
      ui.drawerDraft.comentario = (document.getElementById('drawer-comentario') || {}).value || '';
      const fcEl = document.getElementById('drawer-compromiso');
      if (fcEl) ui.drawerDraft.fechaCompromiso = fcEl.value;

      ui.drawerDraft.uploadingPhoto = true;
      renderMain();

      try {
        const st = Store.state;
        const proy = Store.getProyecto(st.selectedProyectoId);
        const aptoObj = st.unidades.find(u => u.id === st.selectedAptoId);

        for (let i = 0; i < toUpload.length; i++) {
          ui.drawerDraft.uploadProgressText = `Procesando ${i + 1}/${toUpload.length}...`;
          renderMain();
          const compressed = await Api.compressImageFile(toUpload[i]);
          const up = await Api.uploadOrQueuePhoto({
            base64Data: compressed.base64Data,
            mimeType: compressed.mimeType,
            proyecto: proy ? proy.nombre : '',
            torre: st.selectedTorre,
            piso: aptoObj ? aptoObj.piso : st.selectedPiso,
            apto: aptoObj ? aptoObj.apto : '',
            actividad: ui.openDrawerAct
          });
          ui.drawerDraft.fotos.push(Object.assign({}, up.photo, {
            _localDataUrl: compressed.dataUrl,
            _originalDataUrl: compressed.dataUrl
          }));
          if (up.queuedOffline) {
            showToast('Sin señal: foto guardada en el celular para subir después.');
          }
        }
      } catch (err) {
        alert('No se pudo subir la foto: ' + (err.message || err));
      } finally {
        ui.drawerDraft.uploadingPhoto = false;
        ui.drawerDraft.uploadProgressText = '';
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
    if (t.id === 'stats-actividad') {
      ui.statsActividad = t.value;
      renderMain();
      return;
    }
    if (t.id === 'stats-mostrar-vacios') {
      ui.statsMostrarVacios = t.checked;
      renderMain();
      return;
    }

    // Controles en Pestaña 4: Informe PDF
    if (t.classList.contains('rep-torre-chk')) {
      ui.report.proyectoId = Store.state.selectedProyectoId;
      ui.report.torresSel = [...document.querySelectorAll('.rep-torre-chk:checked')].map(c => c.value);
      ui.report.error = '';
      renderMain();
      return;
    }
    if (t.classList.contains('rep-piso-chk')) {
      ui.report.pisosSel = [...document.querySelectorAll('.rep-piso-chk:checked')].map(c => c.value);
      renderMain();
      return;
    }
    if (t.id === 'rep-por-act') {
      ui.report.porActividad = t.checked;
      renderMain();
      return;
    }
    if (t.classList.contains('rep-act-chk')) {
      ui.report.actsSel = [...document.querySelectorAll('.rep-act-chk:checked')].map(c => c.value);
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

  // Respaldo automático si Google Drive bloquea miniaturas directas en algún navegador móvil
  document.addEventListener('error', async e => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG') return;
    const fileId = img.dataset.fileId;
    if (!fileId || fileId.startsWith('LOC_IMG_') || img.dataset.fallbackTried) return;
    img.dataset.fallbackTried = '1';
    if (photoDataCache[fileId]) {
      img.src = photoDataCache[fileId];
      return;
    }
    try {
      const res = await Api.getPhoto(fileId);
      if (res && res.dataUrl) {
        photoDataCache[fileId] = res.dataUrl;
        img.src = res.dataUrl;
      }
    } catch (err) {}
  }, true);

  // Cerrar menús desplegables Glass al redimensionar o desplazar fuera del menú
  window.addEventListener('resize', () => {
    if (activeGlassSelect) closeGlassDropdown();
  });
  window.addEventListener('scroll', ev => {
    if (!activeGlassSelect) return;
    if (ev.target && ev.target.closest && ev.target.closest('.g-portal-menu')) return;
    closeGlassDropdown();
  }, true);

  // Teclado para el visor de fotos y menús desplegables
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && activeGlassSelect) {
      closeGlassDropdown();
      return;
    }
    if (!ui.lightbox) return;
    if (e.key === 'Escape') {
      ui.lightbox = null;
      renderLightbox();
    } else if (e.key === 'ArrowLeft' && ui.lightbox.index > 0) {
      ui.lightbox.index--;
      renderLightbox();
    } else if (e.key === 'ArrowRight' && ui.lightbox.index < ui.lightbox.list.length - 1) {
      ui.lightbox.index++;
      renderLightbox();
    }
  });

  // Gesto Swipe horizontal tipo Instagram en móvil (Cambia fotos en Lightbox o cambia Pestañas)
  let touchStartX = 0;
  let touchStartY = 0;
  let touchIgnore = false;

  document.addEventListener('touchstart', e => {
    if (!e.touches || e.touches.length !== 1) {
      touchIgnore = true;
      return;
    }
    const target = e.target;
    const inScrollableTable = Boolean(target && target.closest('.table-scroll'));
    const inEditable = Boolean(target && target.closest('input, textarea, select'));
    const modalOpen = Boolean(document.getElementById('modal-root').innerHTML.trim());
    touchIgnore = Boolean(ui.annotator) || (!ui.lightbox && (Boolean(activeGlassSelect) || inScrollableTable || inEditable || modalOpen));
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
  }, { passive: true });

  document.addEventListener('touchend', e => {
    if (touchIgnore || !e.changedTouches || !e.changedTouches.length) return;
    const dx = e.changedTouches[0].clientX - touchStartX;
    const dy = e.changedTouches[0].clientY - touchStartY;

    // Exigir desplazamiento claramente horizontal
    if (Math.abs(dx) < 65 || Math.abs(dx) < Math.abs(dy) * 1.6) return;

    // Si el visor de fotos está abierto, cambiar de foto
    if (ui.lightbox) {
      if (dx < 0 && ui.lightbox.index < ui.lightbox.list.length - 1) {
        ui.lightbox.index++;
        renderLightbox();
      } else if (dx > 0 && ui.lightbox.index > 0) {
        ui.lightbox.index--;
        renderLightbox();
      }
      return;
    }

    // Cambiar de pestaña principal deslizando de costado a costado
    const curIdx = TAB_ORDER.indexOf(Store.state.activeTab);
    if (curIdx < 0) return;
    if (dx < 0 && curIdx < TAB_ORDER.length - 1) {
      switchTabWithAnim(TAB_ORDER[curIdx + 1], 1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (dx > 0 && curIdx > 0) {
      switchTabWithAnim(TAB_ORDER[curIdx - 1], -1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, { passive: true });

  // Capturar evento nativo de instalación PWA (Android / Chrome / Edge)
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredInstallPrompt = e;
    renderTopbar();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    renderTopbar();
    showToast('App instalada en la pantalla de inicio.');
  });

  // Suscribir vista al Store e iniciar
  Store.subscribe(render);
  Store.init();

  // Registrar Service Worker para soporte PWA en GitHub Pages
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
