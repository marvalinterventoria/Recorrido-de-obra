# Control de Recorridos de Obra (Google Sheets + Apps Script + GitHub Pages)

Aplicación web ligera y rápida para llevar el control de avance, pendientes, vencimientos y estadísticas de recorridos de obra, usando **Google Sheets** como base de datos (4 hojas autogeneradas), **Google Drive** para evidencia fotográfica y **GitHub Pages** como interfaz pública/instalable.

---

## 1. Probar la lógica de inmediato (sin configurar nada aún)

1. Abre el archivo `index.html` directamente en tu navegador (o con Live Server).
2. Verás arriba la etiqueta azul **`Modo Local (Sin Sheet conectado)`**.
3. Haz clic en **`Cargar proyecto de ejemplo`** (o entra con la clave inicial `admin123`) para probar al instante:
   - Calificación de **1 toque** (`Realizado`, `Pendiente`, `N/A`).
   - **Calificación múltiple** de varias actividades a la vez.
   - Creación de proyectos, adición de torres, exclusión total o parcial del **Piso 1**, y asignación de uno o múltiples contratistas por actividad.
   - Bandeja de **Pendientes y Vencidos** con cierre rápido e historial cronológico.
   - **Estadísticas y Matriz interactiva** por piso, actividad, torre y contratista.

---

## 2. Configurar el Google Sheet desde cero (3 minutos)

1. Crea una hoja de cálculo nueva en blanco en Google Sheets (en la carpeta de Drive donde quieras que también se cree automáticamente la carpeta de fotos `Recorrido_Obra_Fotos`).
2. En el menú superior entra a **Extensiones → Apps Script**.
3. Borra el contenido que venga en `Código.gs` y pega todo el código del archivo `gas/Code.gs` de este proyecto. Guarda (`Ctrl + S`).
4. Recarga la pestaña de tu Google Sheet: aparecerá un menú nuevo arriba llamado **`Recorrido de Obra`**.
   - Haz clic en **`1. Inicializar / Verificar hojas`** (acepta los permisos de Google Sheets y Google Drive). Se crearán solas las 4 hojas: `Proyectos_Config`, `Unidades`, `Revisiones_Log` y `Config_Sistema`.
   - Haz clic en **`2. Cambiar contraseña de edición`** para definir tu contraseña única (si no la cambias, la inicial es `admin123`).
5. Vuelve a la pestaña de **Apps Script** y haz clic arriba a la derecha en **Implementar → Nueva implementación**:
   - Tipo: **Aplicación web**.
   - Ejecutar como: **Yo** (tu cuenta de Google).
   - Quién tiene acceso: **Cualquier persona** *(esto permite que cualquiera vea el modo lectura sin iniciar sesión en Google, mientras que editar exige tu contraseña validada en el servidor)*.
6. Haz clic en **Implementar** y copia la **URL de la aplicación web** (termina en `/exec`).

---

## 3. Conectar y publicar en GitHub Pages

1. Abre el archivo `js/config.js` y pega tu URL `/exec` en `API_URL`:
   ```js
   API_URL: 'https://script.google.com/macros/s/TU_ID_AQUI/exec',
   ```
2. Sube esta carpeta a un repositorio en GitHub:
   ```bash
   git init
   git add .
   git commit -m "Versión funcional de Control de Recorridos de Obra"
   git branch -M main
   git remote add origin https://github.com/TU_USUARIO/TU_REPO.git
   git push -u origin main
   ```
3. En tu repositorio de GitHub entra a **Settings → Pages**:
   - En *Source* selecciona **Deploy from a branch**, rama **`main`** y carpeta **`/ (root)`**, y guarda.
4. En ~1 minuto tendrás el enlace público para compartir en modo lectura y usar desde tu celular en obra.
